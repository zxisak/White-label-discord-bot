// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import { DiscordAPIError } from "discord.js";

test("show my reminder: five at a time, says when more wait, only the member's own", async () => {
  const { remindersFeature } = await import("../features/reminders.ts");
  const { run, all } = await import("../db.ts");
  const me = "723456789012345678";
  const other = "823456789012345678";
  for (let i = 0; i < 7; i += 1) run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at, posted_at) VALUES (?, '1', ?, ?, 0, ?)", me, `t${i}`, i, Date.now());
  run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at, posted_at) VALUES (?, '1', 'theirs', 0, 0, ?)", other, Date.now());
  const show = remindersFeature.components![0]!;
  const press = async (user: string) => {
    let shown = 0;
    await show.execute({ isButton: () => true, user: { id: user }, reply: async (reply: { components: unknown[] }) => void (shown = reply.components.length) } as never, ["999999"]);
    return shown;
  };
  // 5 cards and the "more are waiting" line, then the last 2
  assert.equal(await press(me), 6);
  assert.equal(await press(me), 2);
  assert.equal(all("SELECT id FROM reminders WHERE user_id = ?", me).length, 0);
  assert.equal(all("SELECT id FROM reminders WHERE user_id = ?", other).length, 1);
});

test("reminder times: the usual units, up to a year, 25 per member", async () => {
  const { reminderDue } = await import("../features/reminders.ts");
  assert.equal(reminderDue("2h", 1000, 0), 1000 + 7_200_000);
  assert.equal(reminderDue("1w2d", 0, 24), 9 * 86_400_000);
  assert.throws(() => reminderDue("tomorrow", 0, 0), /30m/u);
  assert.throws(() => reminderDue("400d", 0, 0), /a year/u);
  assert.throws(() => reminderDue("1h", 0, 25), /25 reminders/u);
});

test("closed dms: the channel gets one ping for that member only, the text stays behind the button", async () => {
  const { remindersFeature } = await import("../features/reminders.ts");
  const { one, run } = await import("../db.ts");
  const userId = "123456789012345678";
  // due right now: only discord's own "can't dm this user" may send it to the channel, not the age of the row
  for (let i = 0; i < 2; i++) {
    run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at) VALUES (?, ?, ?, ?, ?)", userId, "223456789012345678", "call +1 202 555 0143", Date.now(), 0);
  }
  // a ping from yesterday may be gone by now, so a new reminder gets its own
  const other = "523456789012345678";
  run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at, posted_at) VALUES (?, ?, 'old', 0, 0, ?)", other, "223456789012345678", Date.now() - 86_400_000);
  run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at) VALUES (?, ?, 'new', ?, 0)", other, "223456789012345678", Date.now());
  // one that joins a recent ping takes the ping's time, so the next ones can't keep the window open for good
  const joiner = "623456789012345678";
  const pingAt = Date.now() - 9 * 60_000;
  run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at, posted_at) VALUES (?, ?, 'pinged', 0, 0, ?)", joiner, "223456789012345678", pingAt);
  run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at) VALUES (?, ?, 'joins', ?, 0)", joiner, "223456789012345678", Date.now());
  let sends = 0;
  let sent: { components: { toJSON(): unknown }[]; allowedMentions: unknown } | undefined;
  const closed = new DiscordAPIError({ code: 50007, message: "Cannot send messages to this user" }, 50007, 403, "POST", "/channels/1/messages", {});
  const client = {
    users: { fetch: async () => ({ send: async () => Promise.reject(closed) }) },
    channels: { fetch: async () => ({ isSendable: () => true, send: async (payload: typeof sent) => void ((sent = JSON.stringify(payload?.components.map((component) => component.toJSON())).includes(other) ? sent : payload), (sends += 1)) }) },
  };
  remindersFeature.register?.(client as never);
  const waiting = () => one<{ n: number }>("SELECT COUNT(*) AS n FROM reminders WHERE posted_at IS NULL")?.n ?? 0;
  for (let wait = 0; wait < 100 && waiting() > 0; wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(sends, 2);
  assert.ok(sent, "nothing posted");
  const posted = JSON.stringify(sent.components.map((component) => component.toJSON()));
  assert.ok(posted.includes(`<@${userId}>`) && !posted.includes("555"), posted);
  assert.deepEqual(sent.allowedMentions, { users: [userId] });
  assert.ok(one<{ posted_at: number }>("SELECT posted_at FROM reminders WHERE user_id = ?", userId)?.posted_at);
  assert.equal(one<{ posted_at: number }>("SELECT posted_at FROM reminders WHERE user_id = ? AND text = 'joins'", joiner)?.posted_at, pingAt);
});

test("a reminder already pinged in a channel still counts toward the 25", async () => {
  const { remindersFeature } = await import("../features/reminders.ts");
  const { run } = await import("../db.ts");
  const userId = "423456789012345678";
  for (let i = 0; i < 25; i += 1) {
    run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at, posted_at) VALUES (?, '1', 'x', 0, 0, ?)", userId, Date.now());
  }
  const command = remindersFeature.chatCommands?.[0];
  const interaction = {
    user: { id: userId },
    channelId: "1",
    channel: { isThread: () => false },
    memberPermissions: { has: () => true },
    options: { getSubcommand: () => "me", getString: (name: string) => (name === "in" ? "1h" : "x") },
  };
  await assert.rejects(command!.execute(interaction as never), /25 reminders/u);
});

test("a network drop keeps the reminder for the next round", async () => {
  const { remindersFeature } = await import("../features/reminders.ts");
  const { one, run } = await import("../db.ts");
  const userId = "323456789012345678";
  run("INSERT INTO reminders (user_id, channel_id, text, due_at, created_at) VALUES (?, ?, ?, ?, ?)", userId, "223456789012345678", "x", Date.now(), 0);
  const tries = { dm: 0, channel: 0 };
  const offline = (where: keyof typeof tries) => async () => {
    tries[where] += 1;
    throw new Error("getaddrinfo ENOTFOUND discord.com");
  };
  remindersFeature.register?.({ users: { fetch: offline("dm") }, channels: { fetch: offline("channel") } } as never);
  for (let wait = 0; wait < 50 && tries.dm < 1; wait += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(tries.dm, 1);
  // not "dms closed": no ping in the channel that could double a dm that got through
  assert.equal(tries.channel, 0);
  assert.ok(one("SELECT id FROM reminders WHERE user_id = ?", userId), "dropped on a network error");
});
