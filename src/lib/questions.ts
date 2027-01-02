import type { ToolInput } from "./types";

/** The tool Claude asks you something with, and gives answers to choose from. */
export const QUESTIONS = "AskUserQuestion";

export interface Question {
  question: string;
  /** One or two words about what it concerns. */
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}

/** An answer being given: what was chosen, and what was written besides. */
export interface Choice {
  labels: string[];
  own: string;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);

/** Only what can be shown and answered. The words stay as they are, because answers are found by them. */
export function questionsIn(input: ToolInput | null): Question[] {
  return list(input?.questions)
    .filter((q) => text(q.question))
    .map((q) => ({
      question: q.question,
      header: text(q.header),
      options: list(q.options).filter((o) => text(o.label)).map((o) => ({ label: o.label, description: text(o.description) })),
      multiSelect: q.multiSelect === true,
    }));
}

/** In the order of the options, whatever order they were chosen in. */
export const answerText = ({ options }: Question, { labels, own }: Choice) =>
  [...options.map((o) => o.label).filter((label) => labels.includes(label)), own.trim()].filter(Boolean).join(", ");

/** What was answered to each question, once it has been. */
export function answersIn(input: ToolInput | null): { question: string; answer: string }[] {
  const answers = input?.answers as Record<string, unknown> | undefined;
  return questionsIn(input).flatMap(({ question }) => {
    const given = answers?.[question];
    const answer = Array.isArray(given) ? given.join(", ") : text(given);
    return answer ? [{ question, answer }] : [];
  });
}

/** What a chat that waits for you needs, by the tool it asks with. */
export const needs = (tool: string) => (tool === QUESTIONS ? "Has a question for you" : "Needs your permission");
