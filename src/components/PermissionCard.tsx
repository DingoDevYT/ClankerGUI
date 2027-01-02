import { useState } from "react";
import { folderName, projectFolder } from "../lib/conversation";
import { chatTint, currentParts, findHelpers } from "../lib/crew";
import { QUESTIONS, questionsIn } from "../lib/questions";
import { answerPermission, useApp } from "../lib/store";
import { describeTool } from "../lib/tools";
import type { Conversation, Decision, PermissionRequest } from "../lib/types";
import { Markdown } from "./Markdown";
import { Mascot } from "./Mascot";
import { QuestionCard } from "./QuestionCard";
import { Button } from "./ui";

const ASKS: Record<string, string> = {
  Bash: "Run this command?",
  PowerShell: "Run this command?",
  Write: "Write this file?",
  Edit: "Edit this file?",
  NotebookEdit: "Edit this file?",
  Read: "Read this file?",
  WebFetch: "Open this page?",
};

const text = (value: unknown) => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value, null, 2));

function detail(request: PermissionRequest, cwd: string | null) {
  const { tool, input } = request;
  const { target } = describeTool(tool, input, cwd);
  if (tool === "Write") return `${target}\n\n${text(input.content)}`;
  if (tool === "Edit") return `${target}\n\n− ${text(input.old_string)}\n+ ${text(input.new_string)}`;
  if (ASKS[tool]) return target;
  return Object.keys(input).length ? `${target}\n\n${text(input)}` : target;
}

interface Props {
  chat: Conversation;
  request: PermissionRequest;
}

/** Whatever a chat waits for you to answer. */
export function RequestCard(props: Props) {
  const questions = props.request.tool === QUESTIONS ? questionsIn(props.request.input) : [];
  return questions.length ? <QuestionCard {...props} questions={questions} /> : <PermissionCard {...props} />;
}

function PermissionCard({ chat, request }: Props) {
  const [instead, setInstead] = useState<string | null>(null);
  const answer = (decision: Decision, message?: string) => answerPermission(chat.id, request, decision, message);
  const planning = request.tool === "ExitPlanMode";
  // A plan request is empty itself; the plan is in the tool call it belongs to.
  const parts = currentParts(chat.messages, useApp((s) => s.runs[chat.id]));
  const call = parts.find((p) => p.type === "tool" && p.id === request.toolId);
  const helper = call?.parentId && findHelpers(parts, chatTint(chat)).find((h) => h.id === call.parentId);
  const plan = planning && (text(call?.type === "tool" ? call.input?.plan : "") || text(request.input.plan));
  const title = planning ? "Go ahead with this plan?" : (ASKS[request.tool] ?? "Use this tool?");
  return (
    <div role="alertdialog" aria-label={title} className="mt-9 mb-2.5 animate-[appear_180ms_ease-out] rounded-[1.75rem] bg-surface px-4 pb-3 shadow-float">
      <div className="flex justify-center">
        <Mascot form="padlock" size={80} tint={helper ? helper.tint : chatTint(chat)} className="-mt-11" />
      </div>
      <h2 className="mt-1.5 text-center text-xl font-bold tracking-[-0.015em]">{title}</h2>
      {helper && <p className="text-center font-semibold">Asked by the helper “{helper.name}”</p>}
      <p className="mb-3 text-center text-[0.8125rem] text-muted">{request.reason ?? (projectFolder(chat.cwd) ? `In ${folderName(chat.cwd)}, on your PC` : "On your PC")}</p>
      {plan ? (
        <Markdown text={plan} className="compact max-h-[40vh] overflow-y-auto rounded-2xl bg-bg px-4 py-3.5" />
      ) : (
        <pre className="selectable max-h-52 overflow-auto rounded-2xl bg-bg px-4 py-3.5 font-mono text-[0.8125rem] leading-5 wrap-anywhere whitespace-pre-wrap">
          {detail(request, chat.cwd)}
        </pre>
      )}
      {instead === null ? (
        <div className="mt-3 flex flex-col gap-2">
          <button type="button" onClick={() => answer("allow")} className="h-12 rounded-2xl bg-accent font-bold text-accent-ink transition-[filter] hover:brightness-105">
            {plan ? "Start on it" : "Allow once"}
          </button>
          {request.alwaysLabel && !plan && (
            <button type="button" onClick={() => answer("always")} title={request.alwaysLabel} className="h-11 truncate rounded-2xl bg-hover px-4 font-semibold hover:brightness-110">
              {request.alwaysLabel}
            </button>
          )}
          <div className="flex">
            <button type="button" onClick={() => answer("deny")} className="h-10 flex-1 rounded-xl font-semibold text-muted hover:text-fg">
              {plan ? "Keep planning" : "Say no"}
            </button>
            <button type="button" onClick={() => setInstead("")} className="h-10 flex-1 rounded-xl font-semibold text-muted hover:text-fg">
              Tell it what to do instead
            </button>
          </div>
        </div>
      ) : (
        <form
          className="mt-3 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (instead.trim()) answer("deny", instead.trim());
          }}
        >
          <textarea
            autoFocus
            rows={1}
            value={instead}
            onChange={(e) => setInstead(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setInstead(null);
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                e.currentTarget.form!.requestSubmit();
              }
            }}
            aria-label="What to do instead"
            placeholder="What should it do instead?"
            className="block field-sizing-content max-h-40 min-w-0 flex-1 resize-none rounded-2xl bg-bg px-4 py-3 outline-none"
          />
          <Button onClick={() => setInstead(null)} className="h-12 rounded-2xl">Back</Button>
          <button type="submit" disabled={!instead.trim()} className="h-12 rounded-2xl bg-accent px-5 font-bold text-accent-ink disabled:opacity-40">Send</button>
        </form>
      )}
    </div>
  );
}
