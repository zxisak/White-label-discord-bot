// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("the weekly crown is checked like every role the bot hands out", async () => {
  const guild = exampleGuild();
  const crown = "100000000000000099";
  guild.roles.weeklyYapper = crown;
  useGuild(guild);
  const { layoutProblems } = await import("../layoutCheck.ts");
  const { ChannelType } = await import("discord.js");
  const problems = layoutProblems(() => ChannelType.GuildText, () => true, () => ["Solved", "Open", "Fixed", "Planned", "Done", "Declined"], (id) => ({
    aboveStaff: id === crown,
    powers: id === crown,
    aboveBot: false,
  }));
  assert.deepEqual(problems.filter((line) => line.startsWith("roles.weeklyYapper")), [
    `roles.weeklyYapper: role ${crown} must sit below every staff rank role`,
    `roles.weeklyYapper: role ${crown} has moderator or admin permissions, take them off`,
  ]);
});
