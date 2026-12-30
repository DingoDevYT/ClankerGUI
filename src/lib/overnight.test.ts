import assert from "node:assert/strict";
import { test } from "node:test";
import { chatsInWords, clock, countStates, limitsText, nextTime, nightOf, reasonText, shareText, span, suggestLimit } from "./overnight.ts";
import type { MorningReport, OvernightPlan } from "./types.ts";

const at = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes).getTime();
const plan = (patch: Partial<OvernightPlan>) => ({ stopAt: null, usageLimit: null, ...patch }) as OvernightPlan;
const usageLimit = { window: "seven_day", percent: 60 } as const;

test("a share of the plan has as many digits as it needs", () => {
  const text = (percent: number) => shareText({ percent, window: "seven_day" });
  assert.deepEqual([0.004, 0.3249, 1.26, 41.6].map(text), ["under 0.01% of your week", "about 0.32% of your week", "about 1.3% of your week", "about 42% of your week"]);
});

test("a stop time is the next one on the clock", () => {
  assert.equal(nextTime("07:30", at(29, 23)), at(30, 7, 30));
  assert.equal(nextTime("07:30", at(30, 1)), at(30, 7, 30));
  assert.equal(nextTime("07:30", at(30, 7, 30)), at(31, 7, 30));
  assert.equal(span(at(30, 7, 30) - at(29, 23)), "8 h 30 min");
  assert.equal(span(2 * 3_600_000), "2 h");
  assert.equal(span(0), "1 min");
});

test("the suggested limit always leaves something to work with", () => {
  assert.equal(suggestLimit(22, null), 50);
  assert.equal(suggestLimit(22, 60), 60);
  assert.equal(suggestLimit(58, 60), 85);
  assert.equal(suggestLimit(93, null), 95);
  assert.equal(suggestLimit(97.4, null), 98);
  assert.equal(suggestLimit(99.6, 60), 100);
});

test("limits and reasons read as plain sentences", () => {
  assert.equal(limitsText(plan({ usageLimit })), "60% weekly usage");
  assert.equal(limitsText(plan({ usageLimit, stopAt: at(30, 7, 30) })), `${clock(at(30, 7, 30))} or 60% weekly usage`);
  const stopped = (percent: number, limit: typeof usageLimit | null) =>
    reasonText({ reason: "usage", usage: [{ id: "seven_day", percent, resetsAt: null }], plan: plan({ usageLimit: limit }) });
  assert.equal(stopped(60.2, usageLimit), "weekly usage reached 60%");
  assert.equal(stopped(41, usageLimit), "your usage could not be read");
  assert.equal(stopped(41, null), "your plan's usage ran out");
  assert.equal(chatsInWords(1) + chatsInWords(3) + chatsInWords(12), "One chatThree chats12 chats");
  assert.equal(countStates({ a: "finished", b: "working", c: "working" }), "2 working, 1 finished");
});

test("a night that begins after midnight still belongs to the evening before", () => {
  const night = (startedAt: number) => nightOf({ startedAt } as MorningReport);
  assert.equal(night(at(30, 1)), night(at(29, 23)));
  assert.notEqual(night(at(30, 23)), night(at(29, 23)));
});
