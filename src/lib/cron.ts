import type { Schedule } from "./types.ts";

/** Minute, hour, day, month and weekday: the lowest and highest each can be. */
const FIELDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]] as const;

/** What a field allows: "*", "5", "1-5", "*" with a step such as "/15", or several of these with commas. Null if it makes no sense. */
function values(field: string, [low, high]: readonly [number, number]) {
  const found = new Set<number>();
  for (const part of field.split(",")) {
    const [, from, to, step] = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part) ?? [];
    if (!part || (from === undefined && !part.startsWith("*"))) return null;
    const first = Number(from ?? low);
    const last = Number(to ?? (from === undefined || step ? high : from));
    if (first < low || last > high || Number(step ?? 1) < 1) return null;
    for (let value = first; value <= last; value += Number(step ?? 1)) found.add(value);
  }
  return found;
}

/** The first time after `after` that a cron line names, in this device's time. Null if there is none within a year. */
export function cronAfter(cron: string, after: number) {
  const fields = cron.trim().split(/\s+/);
  const [minutes, hours, days, months, weekdays] = fields.map((field, i) => FIELDS[i] && values(field, FIELDS[i]));
  if (fields.length !== 5 || !minutes || !hours || !days || !months || !weekdays) return null;
  if (weekdays.has(7)) weekdays.add(0);
  const byDate = fields[2] !== "*";
  const byWeekday = fields[4] !== "*";
  const start = new Date(after);
  for (let i = 0; i <= 366; i++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const [date, weekday] = [days.has(day.getDate()), weekdays.has(day.getDay())];
    // Cron takes either one when both are given.
    if (!months.has(day.getMonth() + 1) || !(byDate && byWeekday ? date || weekday : date && weekday)) continue;
    for (const hour of [...hours].sort((a, b) => a - b)) {
      for (const minute of [...minutes].sort((a, b) => a - b)) {
        const time = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute).getTime();
        if (time > after) return time;
      }
    }
  }
  return null;
}

const LONGEST_DELAY = 2 * 60 * 60_000;

/**
 * When a schedule is due next. Claude only says so when it is made. It starts recurring ones a
 * while after the minute they name, by the same amount each time, so later runs follow from the first.
 */
export function nextRun({ cron, recurring, nextAt }: Pick<Schedule, "cron" | "recurring" | "nextAt">, now: number) {
  if (!recurring || !nextAt || nextAt > now) return nextAt;
  let delay = 0;
  for (let at = cronAfter(cron, nextAt - LONGEST_DELAY); at !== null && at <= nextAt; at = cronAfter(cron, at)) delay = nextAt - at;
  const next = cronAfter(cron, now - delay);
  return next === null ? null : next + delay;
}
