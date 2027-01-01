import { CornerLeftUp, Split } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { chatLook, chatTint, currentParts, tintOf } from "../lib/crew";
import { activeChat, openChat, readChat, useApp } from "../lib/store";
import type { ConversationMeta, Message, TextPart, ToolPart } from "../lib/types";
import { tintColor } from "../mascot/engine";
import { Elapsed } from "./Elapsed";
import { Markdown } from "./Markdown";
import { Mascot } from "./Mascot";
import { StepLine } from "./StepLine";
import { Icon } from "./ui";

/** Each main chat's lanes, for the list of chats. */
export const Lanes = createContext(new Map<string, ConversationMeta[]>());

/** How many lanes of a chat the list shows at first. Those with something going on always show. */
const SHOWN = 3;
const RECENT = 4;

/** The lanes of a chat, below it in the list. */
export function LaneRows({ chat, row }: { chat: ConversationMeta; row: (lane: ConversationMeta) => ReactNode }) {
  const lanes = useContext(Lanes).get(chat.id) ?? [];
  const [all, setAll] = useState(false);
  const lively = useApp(useShallow((s) => lanes.filter(({ id }) => s.activeId === id || s.runs[id] || chatLook(s, id).text).map(({ id }) => id)));
  if (!lanes.length) return null;
  const shown = lanes.filter(({ id }, i) => all || i < SHOWN || lively.includes(id));
  const hidden = lanes.length - shown.length;
  return (
    <div role="group" aria-label={`Lanes of ${chat.title}`} data-part="lanes" className="mb-1 ml-5 border-l-2 border-fg/12 pl-1">
      {shown.map(row)}
      {(hidden > 0 || (all && lanes.length > SHOWN)) && (
        <button type="button" onClick={() => setAll(!all)} className="h-7 rounded-lg px-2.5 text-xs text-faint hover:text-fg">
          {all ? "Show fewer" : `${hidden} more ${hidden === 1 ? "lane" : "lanes"}`}
        </button>
      )}
    </div>
  );
}

const useLanes = (id: string) => useApp(useShallow((s) => s.chats.filter((chat) => chat.parent === id && !chat.archivedAt)));
const isAtWork = (s: ReturnType<typeof useApp.getState>, id: string) => !!s.runs[id] || s.cloud[id]?.status === "working";

/** The way from the lane that is open to its main chat, before its title. */
export function MainChat() {
  const main = useApp((s) => s.chats.find(({ id }) => id === activeChat(s)?.parent));
  if (!main) return null;
  return (
    <button
      type="button"
      data-part="main-chat"
      aria-label={`Lane of ${main.title}`}
      title={`This is a lane of ${main.title}. Click to go there.`}
      onClick={() => openChat(main.id)}
      className="flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-lg px-2 text-muted hover:bg-hover hover:text-fg"
    >
      <Icon of={CornerLeftUp} size={15} />
      <span className="max-w-48 truncate max-md:max-w-20">{main.title}</span>
    </button>
  );
}

/** In the row above the message box: how many lanes the chat has, which opens them in the side panel. */
export function LanesButton({ chat }: { chat: ConversationMeta }) {
  const lanes = useLanes(chat.id);
  const working = useApp((s) => lanes.filter(({ id }) => isAtWork(s, id)).length);
  const asking = useApp((s) => lanes.filter(({ id }) => chatLook(s, id).form === "padlock").length);
  if (!lanes.length) return null;
  const count = `${lanes.length} ${lanes.length === 1 ? "lane" : "lanes"}`;
  return (
    <button
      type="button"
      data-part="lanes-button"
      title="Chats that work beside this one"
      onClick={() => useApp.setState({ panel: "helpers", helperId: null })}
      className={`touch-small relative mb-1.5 flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] hover:bg-hover hover:text-fg ${asking ? "font-semibold text-accent-text" : "text-muted"}`}
    >
      <Icon of={Split} size={14} />
      {asking ? `${count}, ${asking} ${asking === 1 ? "needs" : "need"} you` : working ? `${count}, ${working} working` : count}
    </button>
  );
}

function LaneCard({ lane }: { lane: ConversationMeta }) {
  const look = useApp(useShallow((s) => chatLook(s, lane.id)));
  const run = useApp((s) => s.runs[lane.id]);
  const messages = useApp((s) => s.open[lane.id]?.messages);
  useEffect(() => readChat(lane.id), [lane.id]);
  const parts = currentParts(messages, run).filter((part) => !part.parentId);
  const words = parts.findLast((part): part is TextPart => part.type === "text")?.text;
  const steps = parts.filter((part): part is ToolPart => part.type === "tool").slice(-RECENT);
  const error = messages?.at(-1)?.error;
  const open = () => {
    useApp.setState({ panel: null });
    openChat(lane.id);
  };
  return (
    <button type="button" onClick={open} style={{ "--c": tintColor(chatTint(lane)) } as object} className="project w-full shrink-0 rounded-[1.375rem] py-3 pr-4 pl-2.5 text-left transition-[filter] hover:brightness-110">
      <span className="flex items-center gap-3">
        <Mascot form={look.form} size={54} tint={chatTint(lane)} still={!run} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[0.9375rem] font-bold">{lane.title}</span>
          <span className="line-clamp-2 text-[0.8125rem] wrap-anywhere text-muted">{run ? look.text : error || words || look.text}</span>
        </span>
        {run && <span className="self-start pt-0.5 text-xs text-faint"><Elapsed from={run.startedAt} /></span>}
      </span>
      {run && steps.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5 pl-2 text-[0.8125rem]">
          {steps.map((step) => <StepLine key={step.id} step={step} cwd={lane.cwd} />)}
        </ul>
      )}
    </button>
  );
}

/** What each lane of a chat is doing, at the top of the side panel's helpers. */
export function LaneCards({ chat }: { chat: ConversationMeta }) {
  const lanes = useLanes(chat.id);
  if (!lanes.length) return null;
  return (
    <section aria-labelledby="lanes-heading" className="flex shrink-0 flex-col gap-2.5">
      <h2 id="lanes-heading" className="px-1 font-semibold text-muted">Lanes</h2>
      {lanes.map((lane) => <LaneCard key={lane.id} lane={lane} />)}
    </section>
  );
}

/** About as much as shows before the rest is folded away. */
const isLong = (text: string) => text.length > 400 || text.split("\n").length > 7;

/** A message another chat wrote: what a lane was told to do, or how it ended. */
export function FromChat({ message, text }: { message: Message; text: string }) {
  const { chat: id } = message.by!;
  const title = useApp((s) => s.chats.find((chat) => chat.id === id)?.title);
  const tint = useApp((s) => tintOf(s, id));
  const [whole, setWhole] = useState(!isLong(text));
  return (
    <div data-part="from-chat" style={{ "--c": tintColor(tint) } as object} className="project w-full max-w-[80%] rounded-[1.25rem] rounded-br-md px-4 py-3">
      <button type="button" disabled={!title} onClick={() => openChat(id)} title={title && "Open that chat"} className="flex max-w-full items-center gap-2 rounded-lg text-left enabled:hover:underline">
        <Mascot form="robot" size={28} tint={tint} still />
        <span className="truncate font-bold">{title ?? "A chat that is gone"}</span>
      </button>
      <Markdown text={text} className={`compact mt-1.5 ${whole ? "" : "max-h-36 overflow-hidden mask-b-from-70%"}`} />
      {isLong(text) && <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className="mt-1 h-7 text-[0.8125rem] font-semibold text-muted hover:text-fg">{whole ? "Show less" : "Show all"}</button>}
    </div>
  );
}
