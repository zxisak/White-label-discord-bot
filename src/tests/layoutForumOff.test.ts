// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("with the forum commands off the bug report channel must still be a forum", async () => {
  const guild = exampleGuild();
  guild.off = ["forum"];
  useGuild(guild);
  const { layoutProblems } = await import("../layoutCheck.ts");
  const { ChannelType } = await import("discord.js");
  const problems = layoutProblems(() => ChannelType.GuildText, () => true, () => []);
  assert.deepEqual(problems, ["channels.bugReports: must be a forum channel"]);
});
