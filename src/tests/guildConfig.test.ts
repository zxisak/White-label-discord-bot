// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { exampleGuild } from "./fakeGuild.ts";

// guild.ts throws on import, so each case runs in its own node
function start(guild: string): string {
  const dir = mkdtempSync(join(tmpdir(), "bot-guild-"));
  const file = join(dir, "guild.json");
  writeFileSync(file, guild);
  const url = new URL("../guild.ts", import.meta.url).href;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(url)})`], {
    env: { ...process.env, BOT_GUILD_FILE: file },
    encoding: "utf8",
  });
  return run.status === 0 ? "" : run.stderr;
}

const example = JSON.stringify(exampleGuild(), null, 2);

test("the filled in example starts", () => {
  assert.equal(start(example), "");
});

test("bad brand, time zone, links and account values stop the start and are named", () => {
  const guild = JSON.parse(example) as Record<string, unknown>;
  (guild.brand as Record<string, unknown>).color = "orange";
  guild.timeZone = "Mars/Base";
  guild.inviteUrl = "discord.gg/abc";
  guild.links = [{ label: "Play", url: "http://example.com" }];
  guild.accounts = { platform: "", linking: true };
  guild.allowedIps = ["not an ip"];
  const error = start(JSON.stringify(guild));
  for (const key of ["brand.color", "timeZone", "inviteUrl", "links.0", "accounts.platform", "allowedIps"]) {
    assert.match(error, new RegExp(key.replace(".", "\\.")), `${key} not named`);
  }
});

test("a lowercase time zone still moves the clock", () => {
  const guild = JSON.parse(example) as Record<string, unknown>;
  guild.timeZone = "asia/tokyo";
  const dir = mkdtempSync(join(tmpdir(), "bot-guild-"));
  const file = join(dir, "guild.json");
  writeFileSync(file, JSON.stringify(guild));
  const url = new URL("../guild.ts", import.meta.url).href;
  const code = `const g = await import(${JSON.stringify(url)}); console.log(g.timeZone, new Date(Date.UTC(2026, 0, 1, 12)).getHours())`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, BOT_GUILD_FILE: file }, encoding: "utf8" });
  assert.equal(run.stdout.trim(), "Asia/Tokyo 21");
});

test("an allowed ip reaches the personal-info guard", () => {
  const guild = JSON.parse(example) as Record<string, unknown>;
  guild.allowedIps = ["93.184.216.34"];
  const dir = mkdtempSync(join(tmpdir(), "bot-guild-"));
  const file = join(dir, "guild.json");
  writeFileSync(file, JSON.stringify(guild));
  const url = new URL("../pii.ts", import.meta.url).href;
  const code = `const p = await import(${JSON.stringify(url)}); console.log(p.findPii("ip is 93.184.216.34").length, p.findPii("ip is 93.184.216.35").length)`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, BOT_GUILD_FILE: file }, encoding: "utf8" });
  assert.equal(run.stdout.trim(), "0 1", run.stderr);
});

test("good links and a platform start, a trailing comma names guild.json", () => {
  const guild = JSON.parse(example) as Record<string, unknown>;
  guild.links = [{ label: "Play the game", url: "https://example.com/game" }];
  guild.accounts = { platform: "Minecraft", linking: false };
  guild.allowedIps = ["203.0.113.7"];
  assert.equal(start(JSON.stringify(guild)), "");
  assert.match(start(example.replace(/\n\}\s*$/u, ",\n}")), /guild\.json is not valid JSON/u);
});

test("mixed-up ids stop the start: @everyone, staff roles for members, the honeypot, staff channels", () => {
  const guild = exampleGuild();
  guild.roles.admin = guild.guildId;
  guild.roles.member = guild.roles.moderator;
  guild.roles.jail = guild.roles.member;
  guild.channels.general = guild.channels.honeypot;
  guild.channels.commands = guild.channels.modLog;
  const error = start(JSON.stringify(guild));
  for (const key of ["roles.admin (that's the @everyone", "roles.member (same role as a staff rank", "roles.member (same role as Jail)", "channels.general (same channel as the honeypot", "channels.commands (same channel as a staff"]) {
    assert.ok(error.includes(key), `${key} not named`);
  }
});

test("a lower rank on an admin's role stops the start", () => {
  const guild = exampleGuild();
  guild.roles.moderator = guild.roles.owner;
  assert.ok(start(JSON.stringify(guild)).includes("roles.moderator (same role as roles.owner"));
});

test("typos in names, offsets as time zones and bad numbers are named", () => {
  const guild = exampleGuild();
  guild.chanels = {};
  guild.moderation.doxMode = "enforce";
  guild.moderation.raidJoins = 2;
  guild.timeZone = "+02:00";
  guild.phoneRegion = "XX";
  guild.levelRoles = { "5": guild.roles.polls, "05": guild.roles.eventPing };
  guild.off = ["poll"];
  guild.dayStartHour = 24;
  guild.locale = "not a language";
  guild.forumTags = { solved: "", opne: "Offen" };
  guild.rankNames = { admin: "A".repeat(21) };
  guild.newsOnlyDm = "yes";
  const error = start(JSON.stringify(guild));
  for (const key of ["chanels (unknown name)", "moderation.doxMode (unknown name)", "moderation.raidJoins", "timeZone", "phoneRegion", "levelRoles.05", "off (names:", "dayStartHour", "locale", "forumTags.solved", "forumTags.opne (unknown name)", "rankNames.admin", "newsOnlyDm"]) {
    assert.ok(error.includes(key), `${key} not named`);
  }
  assert.match(start("null"), /one \{ \.\.\. \} block/u);
  assert.match(start(JSON.stringify({ ...exampleGuild(), forumTags: { open: "Fixed" } })), /forumTags \(each name only once\)/u);
  assert.equal(start(JSON.stringify({ ...exampleGuild(), rankNames: { developer: "", srMod: "" } })), "");
  assert.match(start(JSON.stringify({ ...exampleGuild(), rankNames: { admin: "" } })), /rankNames\.admin/u);
  assert.match(start(JSON.stringify({ ...exampleGuild(), levelRoles: [] })), /levelRoles \(must be/u);
  assert.match(start(JSON.stringify({ ...exampleGuild(), levelRoles: { "0": "199999999999999995" } })), /levelRoles\.0/u);
  assert.equal(start(JSON.stringify({ ...exampleGuild(), rankNames: { builder: "" } })), "");
});

test("a feature that's off doesn't need its own channels and roles", () => {
  const guild = exampleGuild();
  guild.off = ["polls", "giveaways"];
  guild.channels.polls = "";
  delete guild.channels.giveaways;
  guild.roles.polls = "";
  delete guild.roles.giveawayPing;
  delete guild.channels.partnerships;
  assert.equal(start(JSON.stringify(guild)), "");
  guild.off = ["polls"];
  assert.match(start(JSON.stringify(guild)), /channels\.giveaways/u);
});

test("an off feature's old channel id may share a channel", () => {
  const guild = exampleGuild();
  guild.off = ["tickets", "honeypot"];
  guild.channels.tickets = guild.channels.jail;
  guild.channels.honeypot = guild.channels.general;
  assert.equal(start(JSON.stringify(guild)), "");
});

test("with levels off the level roles aren't checked", () => {
  const guild = exampleGuild();
  guild.off = ["levels"];
  guild.levelRoles = { "5": "PASTE_ROLE_ID" };
  assert.equal(start(JSON.stringify(guild)), "");
});

test("staff welcomes may share a staff channel, appeals and the jail role may not leak", () => {
  const ok = exampleGuild();
  ok.channels.staffChangelog = ok.channels.teamChat;
  ok.levelRoles._note = "level 5 gets the regular role";
  assert.equal(start(JSON.stringify(ok)), "");
  const bad = exampleGuild();
  bad.channels.appeals = bad.channels.general;
  bad.memberDividers = [bad.roles.jail];
  const error = start(JSON.stringify(bad));
  assert.ok(error.includes("channels.general (same channel as a staff channel"), error);
  assert.ok(error.includes("memberDividers (same role as Jail)"), error);
});

test("level roles and the weekly role need roles of their own, the bot takes them away again", () => {
  const bad = exampleGuild();
  bad.levelRoles = { "1": bad.roles.member, "10": bad.memberDividers?.[0] ?? bad.roles.polls, "20": bad.roles.eventPing, "30": bad.roles.eventPing };
  bad.roles.weeklyYapper = bad.roles.member;
  const error = start(JSON.stringify(bad));
  assert.ok(error.includes("levelRoles.1 (same role as roles.member"), error);
  assert.ok(error.includes("levelRoles.20 (same role as roles.eventPing"), error);
  assert.ok(error.includes("roles.weeklyYapper (same role as roles.member"), error);
  const ok = exampleGuild();
  // only staff get the staff divider, so it may be the Staff role itself
  ok.roles.staffDivider = ok.roles.staff;
  assert.equal(start(JSON.stringify(ok)), "");
});

test("stream alerts can't ping the member, staff or jail role, a ping role is fine", () => {
  const guild = exampleGuild();
  guild.streams = { channel: guild.channels.general, pingRole: guild.roles.member, youtube: ["UC1234567890123456789012"], twitch: [] };
  assert.match(start(JSON.stringify(guild)), /streams\.pingRole \(same role as roles\.member/u);
  guild.streams.pingRole = guild.roles.moderator;
  assert.match(start(JSON.stringify(guild)), /streams\.pingRole \(same role as roles\.moderator/u);
  guild.streams.pingRole = guild.roles.eventPing;
  assert.equal(start(JSON.stringify(guild)), "");
});

test("message logs can't share the mod log or member log channel, its old posts get cleared", () => {
  const bad = exampleGuild();
  bad.channels.messageLogs = bad.channels.modLog;
  assert.match(start(JSON.stringify(bad)), /channels\.messageLogs \(same channel as channels\.modLog/u);
});

test("jail, tickets and counting each need a channel of their own", () => {
  const bad = exampleGuild();
  bad.channels.tickets = bad.channels.general;
  bad.channels.counting = bad.channels.commands;
  const error = start(JSON.stringify(bad));
  assert.ok(error.includes("channels.tickets (same channel as channels.general"), error);
  assert.ok(error.includes("channels.counting (same channel as channels.commands"), error);
});

test("tickets and media may be empty when their features are off, bad urls stop the start", () => {
  const guild = exampleGuild();
  guild.off = ["tickets", "applications"];
  guild.channels.tickets = "";
  guild.channels.media = "";
  guild.roles.media = "";
  assert.equal(start(JSON.stringify(guild)), "");
  assert.match(start(JSON.stringify({ ...exampleGuild(), websiteUrl: `https://x.example/${"a".repeat(600)}` })), /websiteUrl/u);
  assert.match(start(JSON.stringify({ ...exampleGuild(), inviteUrl: "https://[bad" })), /inviteUrl/u);
});

test("members see the time zone as the owner wrote it, left-out settings keep their defaults", () => {
  const url = new URL("../guild.ts", import.meta.url).href;
  const dir = mkdtempSync(join(tmpdir(), "bot-guild-"));
  const file = join(dir, "guild.json");
  writeFileSync(file, JSON.stringify({ ...exampleGuild(), timeZone: "Europe/Kyiv", newsOnlyDm: undefined }));
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `const g = await import(${JSON.stringify(url)}); console.log(g.timeZone, new Date(0).getTimezoneOffset(), g.newsOnlyDm, g.dayStartHour, g.locale, g.rankNames.admin)`], {
    env: { ...process.env, BOT_GUILD_FILE: file },
    encoding: "utf8",
  });
  assert.equal(run.stdout.trim(), "Europe/Kyiv -180 false 18 en-GB Admin", run.stderr);
});

test("ranks a server doesn't have may be empty: their job and rank name drop out, the core ranks stay required", () => {
  const guild = exampleGuild();
  for (const key of ["developer", "headAdmin", "headMod", "srMod", "trialMod", "helper", "trialHelper", "builder", "trialBuilder"]) guild.roles[key] = "";
  const dir = mkdtempSync(join(tmpdir(), "bot-guild-"));
  writeFileSync(join(dir, "guild.json"), JSON.stringify(guild));
  const apps = new URL("../features/applications.ts", import.meta.url).href;
  const guildUrl = new URL("../guild.ts", import.meta.url).href;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e",
    `const g = await import(${JSON.stringify(guildUrl)}); const a = await import(${JSON.stringify(apps)});` +
    "console.log(JSON.stringify({ names: g.rankNames, jobs: Object.keys(a.positions) }))"], {
    env: { ...process.env, BOT_GUILD_FILE: join(dir, "guild.json"), BOT_STATE_DIR: dir, DISCORD_TOKEN: `test.${"x".repeat(60)}` },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout) as { names: Record<string, string>; jobs: string[] };
  assert.deepEqual(out.jobs, ["media"]);
  assert.deepEqual([out.names.developer, out.names.headMod, out.names.srMod, out.names.builder], ["", "", "", ""]);
  assert.equal(out.names.moderator, "Moderator");
  guild.roles.moderator = "";
  assert.match(start(JSON.stringify(guild)), /roles\.moderator/u);
});
