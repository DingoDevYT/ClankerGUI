import { useId, useState } from "react";
import { chatTint } from "../lib/crew";
import { answersIn, answerText, type Choice, type Question } from "../lib/questions";
import { answerPermission } from "../lib/store";
import type { Conversation, PermissionRequest, ToolPart } from "../lib/types";
import { Mascot } from "./Mascot";

interface Given {
  /** Which question is shown. */
  at: number;
  choices: Choice[];
}

/** Answers begun, by request, so that looking at another chat in between loses none. */
const begun = new Map<string, Given>();

interface Props {
  chat: Conversation;
  request: PermissionRequest;
  questions: Question[];
}

/** Claude's questions, one at a time, with answers to choose from and room for your own. */
export function QuestionCard({ chat, request, questions }: Props) {
  const name = useId();
  const [{ at, choices }, setGiven] = useState(() => begun.get(request.id) ?? { at: 0, choices: questions.map(() => ({ labels: [], own: "" })) });
  const keep = (given: Given) => {
    begun.set(request.id, given);
    setGiven(given);
  };
  const { question, header, options, multiSelect } = questions[at];
  const choice = choices[at];
  const answered = answerText(questions[at], choice) !== "";
  const last = at === questions.length - 1;
  const withChoice = (change: Partial<Choice>) => choices.with(at, { ...choice, ...change });
  const change = (to: Partial<Choice>) => keep({ at, choices: withChoice(to) });
  const pick = (label: string, on: boolean) =>
    change({ labels: multiSelect ? [...choice.labels.filter((l) => l !== label), ...(on ? [label] : [])] : [label] });
  const goOn = (given: Choice[]) => {
    if (!last) return keep({ at: at + 1, choices: given });
    begun.delete(request.id);
    answerPermission(chat.id, request, "allow", null, Object.fromEntries(questions.map((q, i) => [q.question, answerText(q, given[i])])));
  };
  const about = [header, questions.length > 1 && `${at + 1} of ${questions.length}`, multiSelect && "choose any"].filter(Boolean).join(" · ");
  return (
    <form
      aria-label="Claude has a question"
      onSubmit={(e) => {
        e.preventDefault();
        if (answered) goOn(choices);
      }}
      className="mt-9 mb-2.5 animate-[appear_180ms_ease-out] rounded-[1.75rem] bg-surface px-4 pb-3 shadow-float"
    >
      <div className="flex justify-center">
        <Mascot form="bell" size={80} tint={chatTint(chat)} className="-mt-11" />
      </div>
      <div aria-live="polite" className="mt-1.5 mb-3 text-center">
        {about && <p className="text-[0.8125rem] text-muted">{about}</p>}
        <h2 id={name} className="selectable text-lg leading-snug font-bold tracking-[-0.01em] text-balance wrap-anywhere">{question}</h2>
      </div>
      <div role={multiSelect ? "group" : "radiogroup"} aria-labelledby={name} className="flex max-h-[38dvh] flex-col gap-1.5 overflow-y-auto">
        {options.map(({ label, description }) => (
          <label key={label} className="flex shrink-0 cursor-pointer items-start gap-3 rounded-2xl bg-bg px-4 py-2.5 hover:bg-hover has-checked:bg-hover has-focus-visible:outline-2 has-focus-visible:outline-accent-text">
            <input
              type={multiSelect ? "checkbox" : "radio"}
              // Each question its own group, or the arrow keys would reach into the one before.
              name={`${name} ${at}`}
              checked={choice.labels.includes(label)}
              onChange={(e) => pick(label, e.target.checked)}
              className="mt-1 size-4 shrink-0 accent-accent outline-none"
            />
            <span className="min-w-0 wrap-anywhere">
              <span className="block font-semibold">{label}</span>
              {description && description !== label && <span className="block text-[0.8125rem] text-muted">{description}</span>}
            </span>
          </label>
        ))}
        <textarea
          rows={1}
          value={choice.own}
          onChange={(e) => change({ own: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.currentTarget.form!.requestSubmit();
          }}
          aria-label="Your own answer"
          placeholder={options.length ? "Something else, or more about it" : "Your answer"}
          className="block field-sizing-content max-h-40 shrink-0 resize-none rounded-2xl bg-bg px-4 py-3 outline-none placeholder:text-faint"
        />
      </div>
      <button type="submit" disabled={!answered} className="mt-3 h-12 w-full rounded-2xl bg-accent font-bold text-accent-ink transition-[filter] hover:brightness-105 disabled:opacity-40">
        {last ? "Send" : "Next"}
      </button>
      <div className="mt-2 flex">
        {at > 0 && (
          <button type="button" onClick={() => keep({ at: at - 1, choices })} className="h-10 flex-1 rounded-xl font-semibold text-muted hover:text-fg">
            Back
          </button>
        )}
        <button type="button" onClick={() => goOn(withChoice({ labels: [], own: "You decide" }))} className="h-10 flex-1 rounded-xl font-semibold text-muted hover:text-fg">
          You decide
        </button>
      </div>
    </form>
  );
}

/** What you answered, where Claude asked it. */
export function Answers({ part }: { part: ToolPart }) {
  return (
    <dl data-part="answers" className="selectable ml-auto flex max-w-[80%] flex-col gap-2 rounded-[1.25rem] rounded-br-md bg-[var(--bubble,var(--surface))] px-4 py-2.5 wrap-anywhere text-[color:var(--bubble-ink,var(--fg))]">
      {answersIn(part.input).map(({ question, answer }) => (
        <div key={question}>
          <dt className="text-[0.8125rem] opacity-75">{question}</dt>
          <dd className="text-[0.9375rem] font-semibold whitespace-pre-wrap">{answer}</dd>
        </div>
      ))}
    </dl>
  );
}
