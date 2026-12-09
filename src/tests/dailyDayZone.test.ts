// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleGuild, useGuild } from "./fakeGuild.ts";

// its own file: the zone is read once per process. chile turns the clocks back at midnight on 3 apr 2027
test("the day still changes at 18:00 when the clocks change that night", async () => {
  const guild = exampleGuild();
  guild.timeZone = "America/Santiago";
  useGuild(guild);
  const { dayKey } = await import("../dailyDay.ts");
  assert.equal(dayKey(Date.parse("2027-04-03T20:59:00Z")), "2027-04-03"); // 17:59 local
  assert.equal(dayKey(Date.parse("2027-04-03T21:00:00Z")), "2027-04-04"); // 18:00 local
});
