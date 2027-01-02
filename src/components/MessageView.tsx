import { Bot, ChevronRight, CircleAlert, Pencil } from "lucide-react";
import { memo, type ReactNode, useMemo } from "react";
import { duration, findHelpers, type Helper } from "../lib/crew";
import { shareText } from "../lib/overnight";
import { answersIn, QUESTIONS } from "../lib/questions";
import { openHelper } from "../lib/store";
import type { Media, Message, Part, ToolPart } from "../lib/types";
import { Activity } from "./Activity";
import { Attachment } from "./Attachment";
import { Files } from "./Files";
import { FromChat } from "./Lanes";
import { Markdown } from "./Markdown";
import { Gallery } from "./Media";
import { Answers } from "./QuestionCard";
import { SetupLine } from "./SetupLine";
import { Icon, IconButton } from "./ui";

function UserMessage({ message, onEdit }: Pick<Props, "message" | "onEdit">) {
  const text = message.parts[0]?.type === "text" ? message.parts[0].text : "";
  return (
    <div data-part="yours" data-message={message.id} className="flex flex-col items-end gap-1.5">
      <SetupLine message={message} />
      {!!message.attachments?.length && (
        <div className="flex max-w-[80%] flex-wrap justify-end gap-1.5">
          {message.attachments.map((path) => (
            <Attachment key={path} path={path} among={message.attachments} />
          ))}
        </div>
      )}
      {message.by && <FromChat message={message} text={text} />}
      {!message.by && (
        <div className="group flex w-full items-center justify-end gap-1">
          {onEdit && (
            <IconButton
              icon={Pencil}
              label="Edit, and go on from here"
              data-part="edit"
              onClick={() => onEdit(message)}
              className="text-faint opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
            />
          )}
          {text && <div data-part="bubble" className="selectable max-w-[80%] rounded-[1.25rem] rounded-br-md bg-[var(--bubble,var(--surface))] px-4 py-2.5 text-[0.9375rem] wrap-anywhere whitespace-pre-wrap text-[color:var(--bubble-ink,var(--fg))]">{text}</div>}
        </div>
      )}
    </div>
  );
}

function summaryText({ summary }: Message) {
  if (!summary) return "Interrupted before it finished";
  const { stopped, durationMs, outputTokens, share } = summary;
  const tokens = outputTokens && `${outputTokens.toLocaleString()} tokens`;
  return [stopped && "Stopped", durationMs && duration(durationMs), tokens, share && shareText(share)].filter(Boolean).join(" · ");
}

const SHARE_NOTE = "About how much of your plan this took: what it would cost at Claude's list prices, against what everything on this PC has used of your limit so far.";

function CrewRow({ helpers }: { helpers: Helper[] }) {
  const back = helpers.filter((h) => h.endedAt).length;
  const count = `${helpers.length} helper${helpers.length === 1 ? "" : "s"}`;
  return (
    <button
      type="button"
      onClick={() => openHelper(helpers.length === 1 ? helpers[0].id : null)}
      className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[0.8125rem] text-muted transition-colors hover:bg-hover"
    >
      <Icon of={Bot} size={14} />
      <span className="shrink-0">Sent {count}</span>
      <span className="truncate text-faint">{back === helpers.length ? "all reported back" : `${back} reported back`}</span>
      <span className="flex-1" />
      <Icon of={ChevronRight} size={14} className="text-faint" />
    </button>
  );
}

const isHelper = (part: Part) => part.type === "tool" && !!part.helper;
const isAnswered = (part: Part): part is ToolPart => part.type === "tool" && part.name === QUESTIONS && answersIn(part.input).length > 0;
/** Shown by itself, and not among the steps. */
const standsOut = (part: Part) => part.type === "text" || isHelper(part) || isAnswered(part);

function AssistantMessage({ message, live, cwd, media }: Props) {
  // The row below counts them and shows no colours.
  const helpers = useMemo(() => findHelpers(message.parts, 0), [message.parts]);
  const all = useMemo(() => media?.toSorted((a, b) => a.part - b.part), [media]);
  const nested = message.parts.filter((p): p is ToolPart => p.type === "tool" && !!p.parentId);
  const parts = message.parts.filter((p) => !p.parentId);
  const blocks: ReactNode[] = [];
  for (let i = 0; i < parts.length; ) {
    const part = parts[i];
    const first = i;
    if (part.type === "text") {
      const streaming = live && i === parts.length - 1;
      blocks.push(<Markdown key={i} text={part.text} className={streaming ? "streaming" : ""} />);
      i++;
    } else if (isAnswered(part)) {
      blocks.push(<Answers key={i} part={part} />);
      i++;
    } else if (isHelper(part)) {
      const start = i;
      while (i < parts.length && isHelper(parts[i])) i++;
      const crew = new Set(parts.slice(start, i).map((p) => p.type === "tool" && p.id));
      blocks.push(<CrewRow key={start} helpers={helpers.filter((h) => crew.has(h.id))} />);
    } else {
      const group: Part[] = [];
      const start = i;
      while (i < parts.length && !standsOut(parts[i])) group.push(parts[i++]);
      blocks.push(<Activity key={start} parts={group} nested={nested} live={live && i === parts.length} cwd={cwd} />);
    }
    const handed = parts.slice(first, i).flatMap((p) => (p.type === "tool" ? (p.files ?? []) : []));
    if (handed.length) blocks.push(<Files key={`files ${first}`} files={handed} />);
    // What these steps made, or this text names, shows right below them.
    const under = media?.filter((file) => parts.slice(first, i).includes(message.parts[file.part]));
    if (under?.length) blocks.push(<Gallery key={`media ${first}`} files={under} all={all} />);
  }
  return (
    <div data-part="reply" data-message={message.id} className="flex flex-col gap-3">
      {blocks}
      {message.error && (
        <div role="alert" className="flex items-start gap-2.5 rounded-2xl bg-surface px-4 py-3">
          <Icon of={CircleAlert} className="mt-0.5 text-danger" />
          <span className="selectable wrap-anywhere whitespace-pre-wrap">{message.error}</span>
        </div>
      )}
      {!live && !message.error && <div data-part="summary" title={message.summary?.share && SHARE_NOTE} className="text-xs text-faint tabular-nums">{summaryText(message)}</div>}
    </div>
  );
}

interface Props {
  message: Message;
  live: boolean;
  cwd: string | null;
  media?: Media[];
  /** Missing where a message cannot be changed. */
  onEdit?: (message: Message) => void;
}

export const MessageView = memo((props: Props) =>
  props.message.role === "user" ? <UserMessage {...props} /> : <AssistantMessage {...props} />,
);
