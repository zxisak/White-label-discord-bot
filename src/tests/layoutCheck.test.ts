// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

test("missing ids and wrong channel kinds are named at start", async () => {
  const guild = exampleGuild();
  useGuild(guild);
  const { layoutProblems } = await import("../layoutCheck.ts");
  const { ChannelType } = await import("discord.js");
  const channels = guild.channels as Record<string, string>;
  const type = (id: string): number | undefined => {
    if (id === channels.welcome) return undefined;
    if (id === channels.tickets) return ChannelType.GuildAnnouncement;
    if ([channels.help, channels.bugReports].includes(id)) return ChannelType.GuildForum;
    return ChannelType.GuildText;
  };
  const tags = (id: string): string[] => (id === channels.help ? ["Solved"] : ["Open"]);
  const problems = layoutProblems(type, (id) => id !== guild.roles.member, tags);
  assert.deepEqual(problems.map((line) => line.split(":")[0]), ["channels.welcome", "channels.bugReports", "channels.feedback", "channels.tickets", "roles.member"]);
  assert.ok(problems[1]?.endsWith("forum tags missing: Fixed"), problems[1]);
});

test("a level role above a staff rank is named, staff roles themselves aren't", async () => {
  const guild = exampleGuild();
  useGuild(guild);
  const { layoutProblems } = await import("../layoutCheck.ts");
  const { ChannelType } = await import("discord.js");
  // media is a roles.* key the bot still gives
  const high = new Set([guild.levelRoles["5"], guild.roles.moderator, guild.roles.media]);
  const problems = layoutProblems(() => ChannelType.GuildText, () => true, () => ["Solved", "Open", "Fixed", "Planned", "Done", "Declined"], (id) => ({ aboveStaff: high.has(id), powers: false, aboveBot: false }));
  assert.deepEqual(problems.filter((line) => !line.startsWith("channels.")).sort(), [
    `levelRoles.5: role ${guild.levelRoles["5"]} must sit below every staff rank role`,
    `roles.media: role ${guild.roles.media} must sit below every staff rank role`,
  ]);
});

test("a role the bot hands out with mod powers, or one above the bot, is named", async () => {
  const guild = exampleGuild();
  useGuild(guild);
  const { layoutProblems } = await import("../layoutCheck.ts");
  const { ChannelType } = await import("discord.js");
  const level = guild.levelRoles["5"];
  const problems = layoutProblems(() => ChannelType.GuildText, () => true, () => ["Solved", "Open", "Fixed", "Planned", "Done", "Declined"], (id) => ({
    aboveStaff: false,
    powers: id === level,
    aboveBot: id === guild.roles.jail || id === guild.roles.moderator || id === guild.roles.trialHelper,
  }));
  assert.deepEqual(problems.filter((line) => !line.startsWith("channels.")), [
    `roles.jail: role ${guild.roles.jail} must sit below the bot's own role`,
    `roles.trialHelper: role ${guild.roles.trialHelper} must sit below the bot's own role`,
    `levelRoles.5: role ${level} has moderator or admin permissions, take them off`,
  ]);
});
