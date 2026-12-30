import { useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import { chatTint, duration, findHelpers, type Helper, helperLook } from "../lib/crew";
import { openHelper, useApp } from "../lib/store";
import { describeTool } from "../lib/tools";
import type { Conversation, Part, ToolPart } from "../lib/types";
import { tintColor } from "../mascot/engine";
import { Activity } from "./Activity";
import { Counts } from "./Diff";
import { Elapsed } from "./Elapsed";
import { Mascot } from "./Mascot";
import { Markdown } from "./Markdown";
import { Icon } from "./ui";

/** Keeps a log at its newest line unless the reader has scrolled up. */
function useFollow(content: unknown) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [content]);
  const onScroll = () => {
    const { scrollHeight, scrollTop, clientHeight } = box.current!;
    following.current = scrollHeight - scrollTop - clientHeight < 48;
  };
  return { ref: box, onScroll };
}

const RECENT = 4;

function StepLine({ step, cwd }: { step: ToolPart; cwd: string | null }) {
  const look = describeTool(step.name, step.input, cwd);
  const busy = step.output === undefined;
  return (
    <li className={`flex items-center gap-2 ${busy ? "text-fg" : "text-muted"}`}>
      <Icon of={step.isError ? CircleAlert : look.icon} size={14} className={step.isError ? "text-danger" : busy ? "project-name" : ""} />
      <span className="shrink-0">{busy ? look.doing : look.did}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg">{look.target.split("\n")[0]}</span>
      {step.change && <Counts change={step.change} />}
    </li>
  );
}

/** Every helper at a glance, each with its latest steps. */
function Everyone({ helpers, cwd }: { helpers: Helper[]; cwd: string | null }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 pb-3">
      {helpers.map((h) => {
        const look = helperLook(h, cwd);
        const said = h.report || h.parts.findLast((p) => p.type === "text");
        return (
          <button
            key={h.id}
            type="button"
            onClick={() => openHelper(h.id)}
            style={{ "--c": tintColor(h.tint) } as object}
            className="project shrink-0 rounded-[1.375rem] py-3 pr-4 pl-2.5 text-left transition-[filter] hover:brightness-110"
          >
            <span className="flex items-center gap-3">
              <Mascot form={look.form} size={54} tint={h.tint} still={!!h.endedAt} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.9375rem] font-bold">{h.name}</span>
                <span className="line-clamp-2 text-[0.8125rem] text-muted">{h.endedAt && typeof said === "string" ? said : look.text}</span>
              </span>
              <span className="self-start pt-0.5 text-xs text-faint">
                <Elapsed from={h.startedAt} to={h.endedAt} />
              </span>
            </span>
            {!h.endedAt && h.steps.length > 0 && (
              <ul className="mt-2 flex flex-col gap-1.5 pl-2 text-[0.8125rem]">
                {h.steps.slice(-RECENT).map((step) => (
                  <StepLine key={step.id} step={step} cwd={cwd} />
                ))}
              </ul>
            )}
          </button>
        );
      })}
    </div>
  );
}

function OneHelper({ helper, live, cwd }: { helper: Helper; live: boolean; cwd: string | null }) {
  const [wholePrompt, setWholePrompt] = useState(false);
  const follow = useFollow(helper);
  const look = helperLook(helper, cwd);
  const blocks: Part[][] = [];
  for (const part of helper.parts) {
    const last = blocks.at(-1);
    if (part.type !== "text" && last && last[0].type !== "text") last.push(part);
    else blocks.push([part]);
  }
  const reported = helper.report && helper.parts.findLast((p) => p.type === "text");
  const repeats = reported && reported.type === "text" && reported.text.trim() === helper.report.trim();
  return (
    <div {...follow} className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
      <div className="flex items-center gap-3 py-2">
        <Mascot form={look.form} size={56} tint={helper.tint} still={!!helper.endedAt} />
        <div className="min-w-0">
          <div className="font-medium">{helper.name}</div>
          <div className="flex gap-1.5 text-xs text-muted">
            <span className="truncate">{look.text}</span>
            <span className="text-faint">
              <Elapsed from={helper.startedAt} to={helper.endedAt} />
            </span>
            {helper.kind && <span className="text-faint">{helper.kind}</span>}
          </div>
        </div>
      </div>
      {helper.prompt && (
        <button type="button" onClick={() => setWholePrompt(!wholePrompt)} className="mb-3 w-full rounded-2xl bg-surface px-4 py-3 text-left">
          <span className="block text-xs text-faint">What it was asked to do</span>
          <span className={`block whitespace-pre-wrap wrap-anywhere ${wholePrompt ? "" : "line-clamp-3"}`}>{helper.prompt}</span>
        </button>
      )}
      <div className="flex flex-col gap-2.5">
        {blocks.map((block, i) =>
          block[0].type === "text" ? (
            <Markdown key={i} text={block[0].text} className="compact" />
          ) : (
            <Activity key={i} parts={block} nested={[]} live={live && !helper.endedAt} cwd={cwd} expanded />
          ),
        )}
        {helper.report && !repeats && <Markdown text={helper.report} className="compact" />}
      </div>
      {helper.endedAt && (
        <div className="mt-3 text-xs text-faint">
          {helper.steps.length} steps in {duration(helper.endedAt - helper.startedAt)}
        </div>
      )}
    </div>
  );
}

export function HelpersPanel({ chat }: { chat: Conversation }) {
  const wanted = useApp((s) => s.helperId);
  const run = useApp((s) => s.runs[chat.id]);
  // Shows the reply that holds the chosen helper, or else the latest one that sent any out.
  const reply = useMemo(() => {
    const crews = chat.messages.filter((m) => m.parts.some((p) => p.type === "tool" && p.helper));
    return crews.find((m) => m.parts.some((p) => p.type === "tool" && p.id === wanted)) ?? crews.at(-1);
  }, [chat.messages, wanted]);
  const tint = chatTint(chat);
  const helpers = useMemo(() => (reply ? findHelpers(reply.parts, tint) : []), [reply, tint]);
  if (!reply) {
    return (
      <div className="m-auto flex max-w-64 flex-col items-center gap-3 px-4 pb-16 text-center text-muted">
        <Mascot form="crate" size={84} />
        When Claude sends helpers out, everything they read, run and say shows up here as it happens.
      </div>
    );
  }
  const helper = helpers.find((h) => h.id === wanted);
  const tab = (active: boolean) =>
    `flex h-8 max-w-44 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] transition-colors ${active ? "bg-hover font-medium" : "text-muted hover:text-fg"}`;
  const running = !!run && (reply === chat.messages.at(-1) || (reply.startedAt ?? 0) >= run.startedAt);
  return (
    <>
      <div className="flex shrink-0 flex-wrap gap-1 px-3 pb-1">
        <button type="button" aria-pressed={!helper} onClick={() => openHelper(null)} className={tab(!helper)}>
          Everyone
        </button>
        {helpers.map((h) => (
          <button key={h.id} type="button" title={h.name} aria-pressed={h === helper} onClick={() => openHelper(h.id)} className={tab(h === helper)}>
            <Mascot form={helperLook(h, chat.cwd).form} size={22} tint={h.tint} still={!!h.endedAt} />
            <span className="truncate">{h.name}</span>
          </button>
        ))}
      </div>
      {helper ? (
        <OneHelper key={helper.id} helper={helper} live={running} cwd={chat.cwd} />
      ) : (
        <Everyone helpers={helpers} cwd={chat.cwd} />
      )}
    </>
  );
}
