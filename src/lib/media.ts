import { fileName } from "./conversation.ts";
import type { Media, Message, Part } from "./types.ts";

export interface Found extends Media {
  name: string;
  /** The message it is in. */
  message: string;
  /** When that was, in milliseconds since 1970, if it is known. */
  at: number | null;
  /** What was asked for and said around it, in lower case. */
  words: string;
}

/** Pasted files carry a long number in front, which keeps them apart on disk. */
export const plainName = (path: string) => fileName(path).replace(/^\d{16,}-/, "");

const textOf = (part?: Part) => (part?.type === "text" ? part.text : part?.type === "tool" ? Object.values(part.input ?? {}).join(" ") : "");

/** The step or text it belongs to, with the texts on either side of it. */
function around(parts: Part[], at: number) {
  const isText = (p: Part) => p.type === "text" && !p.parentId;
  return [parts[at], parts.slice(0, at).findLast(isText), parts.slice(at + 1).find(isText)].map(textOf).join(" ");
}

/** Every picture, video and sound in a chat, newest first. One that comes up more than once is listed where it was last. */
export function listMedia(messages: Message[], media: Record<string, Media[]>): Found[] {
  const found = new Map<string, Found>();
  let asked = "";
  messages.forEach((message, i) => {
    if (message.role === "user") asked = message.parts.map(textOf).join(" ");
    const at = message.startedAt ?? messages[i + 1]?.startedAt ?? null;
    for (const file of media[message.id] ?? []) {
      const words = `${file.path} ${asked} ${message.role === "user" ? "" : around(message.parts, file.part)}`.toLowerCase();
      found.delete(file.path);
      found.set(file.path, { ...file, name: plainName(file.path), message: message.id, at, words });
    }
  });
  return [...found.values()].reverse();
}

/** What matches every word of a search. Files with those words in their name come first. */
export function searchMedia(files: Found[], query: string, kind: Media["kind"] | "all" = "all") {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = files.filter((file) => (kind === "all" || file.kind === kind) && words.every((word) => file.words.includes(word)));
  const named = (file: Found) => words.every((word) => file.name.toLowerCase().includes(word));
  return [...matches.filter(named), ...matches.filter((file) => !named(file))];
}
