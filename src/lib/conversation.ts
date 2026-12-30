import type { FileChange, Message, Part, ProviderEvent, TextPart, ToolPart } from "./types.ts";

const upsert = <T>(items: T[], index: number, item: T) =>
  index < 0 ? [...items, item] : items.map((old, i) => (i === index ? item : old));

/** Adds one event to the assistant message being written. */
export function applyEvent(message: Message, event: ProviderEvent): Message {
  const { parts } = message;
  const append = (type: TextPart["type"], text: string, parentId: string | null): Message => {
    // Helpers write at the same time as the main reply, so continue the right one's last part.
    const index = parts.findLastIndex((p) => (p.parentId ?? null) === parentId);
    const last = parts[index];
    if (last?.type === type) {
      return { ...message, parts: upsert<Part>(parts, index, { ...last, text: last.text + text }) };
    }
    const start = text.trimStart();
    if (!start) return message;
    return { ...message, parts: [...parts, parentId ? { type, text: start, parentId } : { type, text: start }] };
  };
  const patchTool = (id: string, patch: (part: ToolPart) => ToolPart): Message => ({
    ...message,
    parts: parts.map((p) => (p.type === "tool" && p.id === id ? patch(p) : p)),
  });
  switch (event.type) {
    case "textDelta":
      return append("text", event.text, event.parentId);
    case "thinkingDelta":
      return append("thinking", event.text, event.parentId);
    case "toolCall": {
      const index = parts.findIndex((p) => p.type === "tool" && p.id === event.id);
      const old = parts[index];
      const { id, name, parentId } = event;
      const input = event.input ?? (old?.type === "tool" ? old.input : null);
      return { ...message, parts: upsert<Part>(parts, index, { ...old, type: "tool", id, name, parentId, input }) };
    }
    case "toolResult": {
      const { output, isError, change, media, files } = event;
      // While a helper works, its tool call only says that it was sent off.
      return patchTool(event.id, (p) => (p.helper && !p.helper.endedAt ? p : { ...p, output, isError, change, ...(media && { media }), ...(files && { files }) }));
    }
    case "helperStarted": {
      const { name, kind, at } = event;
      const helper = { name, kind, startedAt: at, endedAt: null, outcome: null };
      return patchTool(event.id, ({ output: _, ...p }) => ({ ...p, helper }));
    }
    case "helperFinished": {
      const { outcome, report, at } = event;
      return patchTool(event.id, (p) => ({
        ...p,
        output: report,
        isError: outcome === "failed",
        helper: p.helper && { ...p.helper, endedAt: at, outcome },
      }));
    }
    case "done":
      return { ...message, summary: event.summary };
    case "failed":
      return { ...message, error: event.message };
    default:
      return message;
  }
}

/** How far back a step can be that is still at work. */
const REACH = 20;

/**
 * Adds events to the messages of a chat. A step can end after a message that was sent in between,
 * so what belongs to a step goes to the reply that has it, and all else to the last one.
 * The same as `apply_to` in src-tauri/src/conversation.rs.
 */
export function applyEvents(messages: Message[], events: ProviderEvent[]): Message[] {
  const next = [...messages];
  for (const event of events) {
    const step = /^(tool|helper)/.test(event.type) && "id" in event ? event.id : null;
    const parent = "parentId" in event ? event.parentId : null;
    const has = (m: Message) => m.parts.some((p) => p.type === "tool" && (p.id === step || p.id === parent));
    const owner = step || parent ? next.slice(-REACH).findLast(has) : undefined;
    const at = owner ? next.lastIndexOf(owner) : next.length - 1;
    if (at >= 0) next[at] = applyEvent(next[at], event);
  }
  return next.every((message, i) => message === messages[i]) ? messages : next;
}

export const messageText = (message: Message) =>
  message.parts
    .filter((p) => p.type === "text" && !p.parentId)
    .map((p) => (p as TextPart).text)
    .join("\n\n");

export const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The folder that holds all the owner's styles, if this path is one of them. */
export const stylesFolder = (path: string | null) => /^.*\\com\.clankergui\.[^\\]+\\styles(?=\\)/i.exec(path ?? "")?.[0];

/** The folder a chat was given. The Claude app makes a throwaway one for each chat that has none. */
export const projectFolder = (cwd: string | null) => (cwd && !/\\Claude\\scratch-workspaces\\/i.test(cwd) ? cwd : null);

export const folderName = (cwd: string | null) => (projectFolder(cwd) ? fileName(cwd!) : "No folder");

/** Where the latest chats worked, newest first. */
export const recentFolders = (chats: { cwd: string | null }[]) =>
  [...new Set(chats.flatMap((c) => (stylesFolder(c.cwd) ? [] : (projectFolder(c.cwd) ?? []))))].slice(0, 8);

export const isImage = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path);

/** What the app can show or play itself. src-tauri/src/media.rs has the same list. */
export function mediaKind(path: string) {
  const extension = /\.(\w+)$/.exec(path)?.[1].toLowerCase() ?? "";
  if (/^(png|jpe?g|gif|webp|avif|bmp|svg)$/.test(extension)) return "image";
  if (/^(mp4|m4v|mov|webm)$/.test(extension)) return "video";
  return /^(mp3|wav|ogg|opus|m4a|flac)$/.test(extension) ? "audio" : null;
}

export const canPreview = (language: string) => language === "html" || language === "svg";

export interface Artifact {
  id: string;
  title: string;
  language: string;
  /** Null for files, which are read from disk so later edits show. */
  code: string | null;
  path?: string;
}

/** Everything in a chat worth opening in the side panel, oldest first. */
export function findArtifacts(messages: Message[]): Artifact[] {
  const found = new Map<string, Artifact>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    message.parts.forEach((part, index) => {
      if (part.type === "text") {
        const fences = part.text.matchAll(/^(`{3,}|~{3,})([\w+#-]*)[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm);
        for (const [, , language, code] of fences) {
          const id = `${message.id}:${index}:${found.size}`;
          found.set(id, { id, title: `${language || "text"} ${found.size + 1}`, language, code });
        }
      } else if (part.type === "tool" && part.change) {
        const { path } = part.change;
        const extension = path.split(".").pop()!.toLowerCase();
        const language = extension === "htm" ? "html" : extension;
        if (!canPreview(language)) return;
        found.delete(path);
        found.set(path, { id: path, title: fileName(path), language, code: null, path });
      }
    });
  }
  return [...found.values()];
}

export const findChanges = (messages: Message[]): FileChange[] =>
  messages.flatMap((m) => m.parts.flatMap((p) => (p.type === "tool" && p.change ? [p.change] : [])));

export function countLines({ hunks }: FileChange) {
  const count = (sign: string) => hunks.reduce((n, h) => n + h.lines.filter((l) => l[0] === sign).length, 0);
  return { added: count("+"), removed: count("-") };
}
