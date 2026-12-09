// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import "./fakeGuild.ts";
import { dayKey, dayKeyAt, decide, hourLabel, keyTime, nextDayStart, previousWeekKey, weekKey } from "../dailyDay.ts";

test("daily count rules: first right number wins, the rest of the day is refused, an empty day waits", () => {
  assert.deepEqual(decide(undefined, "2026-11-26", "1"), { result: "claim", next: 1 });
  assert.deepEqual(decide(undefined, "2026-11-26", " 1 "), { result: "claim", next: 1 });
  assert.deepEqual(decide(undefined, "2026-11-26", "2"), { result: "wrong", next: 1 });
  assert.deepEqual(decide(undefined, "2026-11-26", "01"), { result: "wrong", next: 1 });
  const won = { day: 1, day_key: "2026-11-26" };
  assert.deepEqual(decide(won, "2026-11-26", "2"), { result: "taken", next: 2 }); // same day: nothing counts
  assert.deepEqual(decide(won, "2026-11-26", "1"), { result: "taken", next: 2 });
  // a later day start can put the last claim a day ahead: still taken, the count doesn't clash
  assert.deepEqual(decide(won, "2026-11-25", "2"), { result: "taken", next: 2 });
  assert.ok(keyTime("2026-1-10") > keyTime("2026-1-9"));
  assert.deepEqual(decide(won, "2026-11-29", "2"), { result: "claim", next: 2 }); // days nobody counted don't skip
  assert.deepEqual(decide(won, "2026-11-29", "4"), { result: "wrong", next: 2 });
});

test("a counting day changes at 18:00 Berlin time (the test zone), winter and summer", () => {
  assert.equal(dayKey(Date.parse("2026-11-25T16:59:59Z")), "2026-11-25"); // 17:59:59 CET
  assert.equal(dayKey(Date.parse("2026-11-25T17:00:00Z")), "2026-11-26"); // 18:00 CET
  assert.equal(dayKey(Date.parse("2026-07-01T15:59:59Z")), "2026-07-01"); // 17:59:59 CEST
  assert.equal(dayKey(Date.parse("2026-07-01T16:00:00Z")), "2026-07-02"); // 18:00 CEST
});

test("the next day starts at the coming 18:00 Berlin time (the test zone)", () => {
  assert.equal(nextDayStart(Date.parse("2026-11-25T12:00:00Z")), Date.parse("2026-11-25T17:00:00Z"));
  assert.equal(nextDayStart(Date.parse("2026-11-25T17:00:00Z")), Date.parse("2026-11-26T17:00:00Z"));
  assert.equal(nextDayStart(Date.parse("2026-03-28T20:00:00Z")), Date.parse("2026-03-29T16:00:00Z")); // over the switch to summer time
});

test("a week ends sunday 18:00 Berlin time (the test zone)", () => {
  assert.equal(weekKey(Date.parse("2026-12-13T16:59:00Z")), "2026-12-7"); // sunday 17:59 CET
  assert.equal(weekKey(Date.parse("2026-12-13T17:00:00Z")), "2026-12-14"); // sunday 18:00 CET
  assert.equal(weekKey(Date.parse("2026-12-09T12:00:00Z")), "2026-12-7");
  assert.equal(weekKey(Date.parse("2026-07-05T15:59:00Z")), "2026-6-29"); // sunday 17:59 CEST
  assert.equal(weekKey(Date.parse("2026-07-05T16:00:00Z")), "2026-7-6");
});

test("the week that just ended is right on the sunday the clocks go back", () => {
  // 25 oct 2026, 17:30 CET (16:30 utc) is still inside the week of 19 oct; the week before that is 12 oct
  assert.equal(previousWeekKey(Date.parse("2026-10-25T16:30:00Z")), "2026-10-12");
  // at 18:00 CET the week of 19 oct has ended
  assert.equal(previousWeekKey(Date.parse("2026-10-25T17:00:00Z")), "2026-10-19");
});

test("a number in another script counts the same", () => {
  for (const content of ["١٢", "１２", "१२", "১২", "๑๒"]) {
    assert.deepEqual(decide({ day: 11, day_key: "2026-11-25" }, "2026-11-26", content), { result: "claim", next: 12 }, content);
  }
});

test("dayStartHour moves the day change, 0 keeps midnight", () => {
  assert.equal(dayKeyAt(Date.parse("2026-11-25T22:59:59Z"), 0), "2026-11-25"); // 23:59:59 CET
  assert.equal(dayKeyAt(Date.parse("2026-11-25T23:00:00Z"), 0), "2026-11-26"); // midnight CET
  // a morning start counts the night to the day before, so sunday stays sunday for the weekly top chatters
  assert.equal(dayKeyAt(Date.parse("2026-11-25T04:59:59Z"), 6), "2026-11-24"); // 05:59:59 CET
  assert.equal(dayKeyAt(Date.parse("2026-11-25T05:00:00Z"), 6), "2026-11-25");
  assert.equal(dayKeyAt(Date.parse("2026-12-13T04:00:00Z"), 4), "2026-12-13"); // sunday 05:00 CET
  assert.equal(dayKeyAt(Date.parse("2026-12-13T22:00:00Z"), 23), "2026-12-14"); // sunday 23:00 CET
  assert.equal(hourLabel(6), "06:00");
});
