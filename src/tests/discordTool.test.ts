// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatLayout, readAllowed, refusePrivateThread, withSafeMentions } from "../../tools/discord.ts";

test("layout shows types, readable permissions, forum tags and roles the bot can't manage", () => {
  const roles = [
    { id: "1", name: "@everyone", position: 0, managed: false },
    { id: "2", name: "Member", position: 1, managed: false },
    { id: "3", name: "Bot", position: 2, managed: true },
    { id: "4", name: "Owner", position: 3, managed: false },
  ];
  const channels = [
    { id: "10", name: "Chat", type: 4, position: 0, parent_id: null },
    { id: "11", name: "general", type: 0, position: 0, parent_id: "10", permission_overwrites: [{ id: "1", type: 0, allow: "0", deny: "2048" }, { id: "99", type: 1, allow: "1024", deny: "0" }] },
    { id: "12", name: "help", type: 15, position: 1, parent_id: "10", available_tags: [{ name: "Solved" }] },
  ];
  const text = formatLayout(roles, channels, 2);
  assert.match(text, /4 {2}Owner \(at or above the bot/u);
  assert.doesNotMatch(text, /2 {2}Member \(/u);
  assert.match(text, /11 {2}text {2}general/u);
  assert.match(text, /@everyone: deny SendMessages/u);
  assert.match(text, /one member: allow ViewChannel/u);
  assert.doesNotMatch(text, /99/u);
  assert.match(text, /12 {2}forum {2}help {2}tags: Solved/u);
});

test("the setup helper only reads the layout, never members' data, whatever the path looks like", () => {
  for (const path of [
    "/channels/123/messages?limit=100", "/channels/123/messages/456", "/guilds/1/members?limit=1000", "/guilds/1/members/search?query=a",
    "/guilds/1/members/", "/channels/1/messages#x", "/guilds/1/bans", "/guilds/1/audit-logs", "/channels/1/polls/2/answers/1",
    "/guilds/1/scheduled-events/2/users", "/channels/1/threads/archived/private", "/guilds/1/messages/search", "/guilds/1/members/99",
    "/guilds/1/roles/../members", "/guilds/1/%2e%2e/members", "/channels/1/pins",
  ]) {
    assert.equal(readAllowed("GET", path, "42"), false, path);
  }
  for (const path of ["/users/@me", "/users/@me/guilds", "/guilds/1/channels", "/guilds/1/roles/", "/guilds/1", "/channels/5", "/guilds/1/members/42", "/guilds/1/auto-moderation/rules"]) {
    assert.equal(readAllowed("get", path, "42"), true, path);
  }
  // posting a card or changing a channel isn't a read
  assert.equal(readAllowed("POST", "/channels/123/messages"), true);
});

test("messages sent while setting up don't ping anyone unless the body says so", () => {
  assert.deepEqual(withSafeMentions("POST", "/channels/1/messages", { content: "@everyone hi" }), { content: "@everyone hi", allowed_mentions: { parse: [] } });
  const own = { content: "hi", allowed_mentions: { parse: ["roles"] } };
  assert.equal(withSafeMentions("POST", "/channels/1/messages", own), own);
  assert.deepEqual(withSafeMentions("PATCH", "/guilds/1/roles/2", { name: "x" }), { name: "x" });
  assert.deepEqual(withSafeMentions("POST", "/channels/1/threads", { name: "t", message: { content: "@everyone" } }), {
    name: "t",
    message: { content: "@everyone", allowed_mentions: { parse: [] } },
  });
  assert.deepEqual(withSafeMentions("POST", "/webhooks/1/abc", { content: "@here" }), { content: "@here", allowed_mentions: { parse: [] } });
});

test("a dry run shows a change and sends nothing", async () => {
  const { api } = await import("../../tools/discord.ts");
  const lines: string[] = [];
  const log = console.log;
  process.env.BOT_DRY_RUN = "1";
  console.log = (line: string) => lines.push(line);
  try {
    assert.equal(await api("DELETE", "/channels/1", undefined, "test"), null);
  } finally {
    console.log = log;
    delete process.env.BOT_DRY_RUN;
  }
  assert.match(lines.join("\n"), /DRY RUN, not sent: DELETE \/channels\/1/u);
});

test("a private thread read by its id is refused, a channel isn't", () => {
  assert.throws(() => refusePrivateThread("/channels/1", { type: 12, name: "ticket" }));
  assert.deepEqual(refusePrivateThread("/channels/1", { type: 0 }), { type: 0 });
});
