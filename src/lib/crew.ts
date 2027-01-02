import { TINT_COUNT, tintColor } from "../mascot/engine";
import type { FormName } from "../mascot/forms";
import { needs, QUESTIONS } from "./questions";
import { restingForm } from "./setup";
import type { useApp } from "./store";
import { describeTool, statusLine, thinkingLook } from "./tools";
import type { ConversationMeta, HelperInfo, Message, Part, RunState, ToolPart } from "./types";

type AppState = ReturnType<typeof useApp.getState>;

export interface Look {
  form: FormName;
  text: string;
}

export interface Helper extends HelperInfo {
  id: string;
  tint: number;
  prompt: string;
  report: string;
  /** Everything it wrote and ran, in order. */
  parts: Part[];
  steps: ToolPart[];
}

/** The colour that goes with a name: always the same one. */
export const tintFor = (id: string) => [...id].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % TINT_COUNT;

/** A chat's colour: the one picked for it, or else the one that goes with its id. */
export const chatTint = ({ id, tint }: Pick<ConversationMeta, "id" | "tint">) => tint ?? tintFor(id);
export const tintOf = (s: AppState, id: string) => chatTint(s.chats.find((c) => c.id === id) ?? { id, tint: null });

/** The helpers in a reply. `own` is the chat's colour. */
export function findHelpers(parts: Part[], own: number): Helper[] {
  return parts
    .filter((p): p is ToolPart & { helper: HelperInfo } => p.type === "tool" && !!p.helper)
    .map(({ id, helper, input, output }, i) => {
      const mine = parts.filter((p) => p.parentId === id);
      return {
        ...helper,
        id,
        // Skips the chat's own colour, so Clank is never mistaken for one of them.
        tint: (own + 1 + (i % (TINT_COUNT - 1))) % TINT_COUNT,
        prompt: typeof input?.prompt === "string" ? input.prompt : "",
        report: helper.endedAt ? (output ?? "") : "",
        parts: mine,
        steps: mine.filter((p) => p.type === "tool"),
      };
    });
}

export function helperLook(helper: Helper, cwd: string | null): Look {
  if (helper.outcome === "failed") return { form: "heap", text: "Hit a problem" };
  if (helper.outcome === "stopped") return { form: "crate", text: "Stopped" };
  if (helper.endedAt) return { form: "mug", text: "Done" };
  const busy = helper.steps.findLast((s) => s.output === undefined && !s.helper);
  if (busy) {
    const look = describeTool(busy.name, busy.input, cwd);
    return { form: look.form, text: statusLine(look) };
  }
  const writing = helper.parts.at(-1)?.type === "text";
  return writing ? { form: "pencil", text: "Writing" } : { form: thinkingLook.form, text: thinkingLook.doing };
}

/**
 * Everything a chat is doing. A message sent in between starts another reply, while helpers sent
 * out before it are still at work, so all replies since the run began belong to it.
 */
export function currentParts(messages: Message[] = [], run?: RunState): Part[] {
  const replies = run ? messages.filter((m) => m.role === "assistant" && (m.startedAt ?? 0) >= run.startedAt) : [];
  return replies.length > 1 ? replies.flatMap((m) => m.parts) : (messages.at(-1)?.parts ?? []);
}

/** Helpers still at work. */
export const countHelpers = (parts: Part[]) => parts.filter((p) => p.type === "tool" && p.helper && !p.helper.endedAt).length;

/** Null for chats without a folder, which stay grey. */
export const projectColor = (cwd: string | null) => (cwd ? tintColor(tintFor(cwd.toLowerCase())) : null);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function replyLook(parts: Part[], status: string | null, cwd: string | null): Look {
  const own = parts.filter((p) => !p.parentId);
  const busy = own.findLast((p) => p.type === "tool" && p.output === undefined && !p.helper);
  if (busy?.type === "tool") {
    const look = describeTool(busy.name, busy.input, cwd);
    return { form: look.form, text: statusLine(look) };
  }
  const working = countHelpers(parts);
  if (working) return { form: "robot", text: `${plural(working, "helper")} working` };
  if (status) return { form: "gear", text: status };
  return own.at(-1)?.type === "text" ? { form: "pencil", text: "Writing" } : { form: "gear", text: "Thinking" };
}

/** What a chat's Clank is doing right now, wherever he is drawn. */
export function chatLook(s: AppState, id: string): Look {
  const chat = s.open[id];
  const run = s.runs[id];
  const cloud = s.cloud[id]?.status;
  const last = chat?.messages.at(-1);
  if (cloud === "asking" && !run) return { form: "padlock", text: "Needs your answer on claude.ai" };
  if (cloud === "working" && !run) return { form: "gear", text: "Working in the cloud" };
  const asks = run?.permissions[0]?.tool;
  if (asks) return { form: asks === QUESTIONS ? "bell" : "padlock", text: needs(asks) };
  if (run && last) return replyLook(currentParts(chat.messages, run), run.status, chat.cwd);
  if (run) return { form: "gear", text: "Working" };
  if (last?.error) return { form: "heap", text: s.unread[id] ? "Something went wrong" : "" };
  return s.unread[id] ? { form: "star", text: "Finished" } : { form: restingForm(chat ?? s.chats.find((c) => c.id === id)), text: "" };
}

export function duration(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const [minutes, hours] = [Math.floor(seconds / 60), Math.floor(seconds / 3600)];
  if (!minutes) return `${seconds} s`;
  if (!hours) return `${minutes} min ${seconds % 60} s`;
  return hours < 24 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}
