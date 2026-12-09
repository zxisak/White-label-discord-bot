// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("with applications off the roles only it hands out aren't checked against the bot's role", async () => {
  const guild = exampleGuild();
  guild.off = ["applications"];
  useGuild(guild);
  const { layoutProblems } = await import("../layoutCheck.ts");
  const { ChannelType } = await import("discord.js");
  const problems = layoutProblems(() => ChannelType.GuildText, () => true, () => [], () => ({ aboveStaff: false, powers: false, aboveBot: true }));
  const above = problems.filter((line) => line.includes("below the bot")).map((line) => line.split(":")[0]);
  assert.ok(above.includes("roles.member") && above.includes("roles.jail"), above.join());
  for (const key of ["roles.media", "roles.staff", "roles.staffDivider", "roles.trialHelper", "roles.trialBuilder"]) {
    assert.ok(!above.includes(key), key);
  }
});
