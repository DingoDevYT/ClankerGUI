import assert from "node:assert/strict";
import { test } from "node:test";
import { cronAfter, nextRun } from "./cron.ts";

/** A Wednesday. */
const at = (day: number, hour: number, minute = 0, month = 12, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();
const now = at(30, 14, 30);

test("the next time of a cron line is found", () => {
  const cases: [string, number | null][] = [
    ["7 9 * * *", at(31, 9, 7)],
    ["45 14 * * *", at(30, 14, 45)],
    ["30 14 * * *", at(31, 14, 30)],
    ["*/20 * * * *", at(30, 14, 40)],
    ["0,50 8-18/5 * * *", at(30, 18, 0)],
    ["0 9 * * 1-5", at(31, 9)],
    ["0 9 * * 7", at(3, 9, 0, 1, 2027)],
    ["0 9 1 * *", at(1, 9, 0, 1, 2027)],
    // A date and a weekday: whichever comes first.
    ["0 9 15 * 6", at(2, 9, 0, 1, 2027)],
    ["0 9 31 2 *", null],
  ];
  for (const [cron, expected] of cases) assert.equal(cronAfter(cron, now), expected, cron);
  for (const wrong of ["", "* * * *", "60 * * * *", "a * * * *", "*/0 * * * *", "1,, * * * *"]) assert.equal(cronAfter(wrong, now), null, wrong);
});

test("a schedule that has run is due again as long after the minute as before", () => {
  const daily = { cron: "7 9 * * *", recurring: true, nextAt: at(29, 9, 37) };
  assert.equal(nextRun(daily, at(29, 9)), at(29, 9, 37));
  assert.equal(nextRun(daily, now), at(31, 9, 37));
  // Between the minute it names and the one it runs at, it is still to come.
  assert.equal(nextRun(daily, at(30, 9, 20)), at(30, 9, 37));
  assert.equal(nextRun({ cron: "* * * * *", recurring: true, nextAt: at(30, 14, 29) }, now), at(30, 14, 31));
  assert.equal(nextRun({ ...daily, recurring: false }, now), at(29, 9, 37));
  assert.equal(nextRun({ ...daily, nextAt: null }, now), null);
});
