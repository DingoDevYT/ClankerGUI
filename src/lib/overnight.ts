import { create } from "zustand";
import type { FormName } from "../mascot/forms.ts";
import type { MorningReport, OvernightChatState, OvernightPlan, OvernightState, TurnSummary, UsageWindow } from "./types.ts";

interface NightView {
  open: boolean;
  /** Whether it is asking about a report. */
  asking: boolean;
  /** When the night began whose report is on screen. */
  report: number | null;
}

const CLOSED: NightView = { open: false, asking: false, report: null };

/** The full-window screen that shows the night, and then the morning. */
export const useNight = create<NightView>()(() => CLOSED);

export const openNight = (asking = false) => useNight.setState({ open: true, asking, report: null });
export const openReport = (report: number) => useNight.setState({ open: true, asking: false, report });
export const closeNight = () => useNight.setState(CLOSED);

/** What is remembered from one night to the next, on this device. */
export interface Habits extends Pick<OvernightPlan, "whenAsked" | "pace"> {
  time: string;
  timeOn: boolean;
  limit: number | null;
  limitOn: boolean;
}

const KEY = "overnight";
const HABITS: Habits = { time: "07:30", timeOn: true, limit: null, limitOn: true, whenAsked: "skip", pace: "balanced" };

export function readHabits(): Habits {
  try {
    return { ...HABITS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return HABITS;
  }
}

export const saveHabits = (habits: Habits) => localStorage.setItem(KEY, JSON.stringify(habits));

const MINUTE = 60_000;

/** The next time the clock shows `time`, such as "07:30". */
export function nextTime(time: string, now: number) {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date(now);
  date.setHours(hours, minutes, 0, 0);
  if (date.getTime() <= now) date.setDate(date.getDate() + 1);
  return date.getTime();
}

export function span(ms: number) {
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return [h && `${h} h`, m && `${m} min`].filter(Boolean).join(" ");
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** A night belongs to the day it began, or the day before if that was after midnight. */
export const nightOf = ({ startedAt }: MorningReport) =>
  new Date(startedAt - 6 * 60 * MINUTE).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

export const chatCount = (n: number) => `${n} chat${n === 1 ? "" : "s"}`;

/** The same for the start of a sentence: "Three chats". */
export const chatsInWords = (n: number) => chatCount(n).replace(/^\d+/, NUMBERS[n] ?? n);

export const windowName = (id: UsageWindow["id"]) => (id === "seven_day" ? "weekly" : "5-hour");

/** "about 0.32% of your week", with as many digits as say something. */
export function shareText({ percent, window }: NonNullable<TurnSummary["share"]>) {
  const digits = percent >= 10 ? 0 : percent >= 1 ? 1 : 2;
  const amount = percent < 0.01 ? "under 0.01" : `about ${percent.toFixed(digits)}`;
  return `${amount}% of your ${window === "seven_day" ? "week" : "five hours"}`;
}

/** The weekly limit if the plan has one. */
export const mainWindow = (usage: UsageWindow[]) => usage.find((w) => w.id === "seven_day") ?? usage[0];

/** The limit that is closest to stopping you. */
export const fuller = (usage: UsageWindow[]) => usage.reduce<UsageWindow | undefined>((most, w) => (most && most.percent >= w.percent ? most : w), undefined);

/** Never at or below what is used already. */
export const lowestLimit = (used: number) => Math.min(100, Math.floor(used) + 1);

/** Last night's limit if it still leaves room to work, or else about a quarter of the plan more. */
export function suggestLimit(used: number, last: number | null) {
  if (last && last >= used + 5) return last;
  return Math.max(lowestLimit(used), Math.min(95, Math.ceil((used + 25) / 5) * 5));
}

export function limitsText({ stopAt, usageLimit }: OvernightPlan) {
  const limits = [stopAt && clock(stopAt), usageLimit && `${usageLimit.percent}% ${windowName(usageLimit.window)} usage`];
  return limits.filter(Boolean).join(" or ");
}

/** Why it is stopping, to follow "because". */
export function reasonText({ reason, usage, plan: { usageLimit } }: Pick<OvernightState, "reason" | "usage" | "plan">) {
  if (reason === "time") return "it is past the time you set";
  const used = usage.find((w) => w.id === usageLimit?.window)?.percent ?? 0;
  if (usageLimit && used >= usageLimit.percent) return `${windowName(usageLimit.window)} usage reached ${usageLimit.percent}%`;
  // It also stops when neither is known, rather than risk going past the limit.
  return usage.some((w) => w.percent >= 100) || !usageLimit ? "your plan's usage ran out" : "your usage could not be read";
}

export function endText(night: OvernightState) {
  const time = clock(night.endedAt ?? Date.now());
  if (night.reason === "finished") return `Every chat was done by ${time}`;
  return `Stopped at ${time}, ${night.reason === "time" ? "as planned" : `because ${reasonText(night)}`}`;
}

export const STATES: Record<OvernightChatState, { form: FormName; text: string; count: string }> = {
  working: { form: "robot", text: "Working", count: "working" },
  finished: { form: "star", text: "Finished", count: "finished" },
  waiting: { form: "padlock", text: "Needs your OK", count: "waiting for you" },
  paused: { form: "hourglass", text: "Out of usage", count: "paused" },
  stopped: { form: "crate", text: "Stopped", count: "stopped" },
  failed: { form: "heap", text: "Kept failing", count: "failed" },
};

export function countStates(chats: OvernightState["chats"]) {
  const states = Object.values(chats);
  return (Object.keys(STATES) as OvernightChatState[])
    .map((state) => [states.filter((s) => s === state).length, STATES[state].count] as const)
    .filter(([count]) => count)
    .map(([count, text]) => `${count} ${text}`)
    .join(", ");
}
