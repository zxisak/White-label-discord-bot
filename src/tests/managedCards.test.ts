// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import { DiscordAPIError } from "discord.js";
import { registerCard, refreshCard, staleCardKeys } from "../managedCards.ts";
import { card, text } from "../cards.ts";
import { one, run } from "../db.ts";

test("a card moved to a channel the bot can't see the old one of still gets posted in the new one", async () => {
  run("INSERT OR REPLACE INTO cards (key, channel_id, message_id, hash, updated_at) VALUES ('moved', '111', '222', 'x', 0)");
  registerCard({ key: "moved", channelId: "999", render: async () => ({ components: [card(1).addTextDisplayComponents(text("hi"))], files: [] }) });
  const noAccess = new DiscordAPIError({ code: 50001, message: "Missing Access" }, 50001, 403, "DELETE", "/channels/111/messages/222", {});
  let posted = 0;
  const client = {
    channels: {
      fetch: async (id: string) =>
        id === "111"
          ? { isTextBased: () => true, messages: { delete: async () => Promise.reject(noAccess) } }
          : { isTextBased: () => true, isSendable: () => true, isDMBased: () => false, messages: { fetch: async () => null }, send: async () => (posted++, { id: "333", pin: async () => undefined }) },
    },
  };
  await refreshCard(client as never, "moved");
  assert.equal(posted, 1);
  assert.deepEqual({ ...one<object>("SELECT channel_id, message_id FROM cards WHERE key = 'moved'") }, { channel_id: "999", message_id: "333" });
});

test("a stored card whose feature is off now is stale, registered ones stay", () => {
  assert.deepEqual(staleCardKeys(["commands", "tickets", "link-account"], new Set(["commands"])), ["tickets", "link-account"]);
  assert.deepEqual(staleCardKeys(["commands"], new Set(["commands", "levels"])), []);
});

test("a turned-off card in a channel the bot can't see keeps its row, so turning it on again can't post a second one", async () => {
  const { refreshAllCards } = await import("../managedCards.ts");
  run("INSERT OR REPLACE INTO cards (key, channel_id, message_id, hash, updated_at) VALUES ('hidden-off', '444', '555', 'x', 0)");
  run("INSERT OR REPLACE INTO cards (key, channel_id, message_id, hash, updated_at) VALUES ('gone-off', '666', '777', 'x', 0)");
  const noAccess = new DiscordAPIError({ code: 50001, message: "Missing Access" }, 50001, 403, "GET", "/channels/444", {});
  const deleted: string[] = [];
  const client = {
    channels: {
      fetch: async (id: string) => (id === "444" ? Promise.reject(noAccess) : { isTextBased: () => true, messages: { delete: async (message: string) => void deleted.push(message) } }),
    },
  };
  await refreshAllCards(client as never);
  assert.ok(one("SELECT 1 FROM cards WHERE key = 'hidden-off'"));
  assert.equal(one("SELECT 1 FROM cards WHERE key = 'gone-off'"), undefined);
  assert.ok(deleted.includes("777"));
});
