// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import "./fakeGuild.ts";
import { test } from "node:test";
import { Events } from "discord.js";

test("daily count: a wrong number goes quietly, chat removed there still reaches message-logs", async () => {
  const { channels } = await import("../guild.ts");
  const { dailyCountFeature } = await import("../features/dailyCount.ts");
  const { isQuietDelete } = await import("../quietDelete.ts");
  const client = new EventEmitter();
  dailyCountFeature.register?.(client as never);
  client.removeAllListeners(Events.ClientReady);
  const post = (id: string, content: string) => {
    let deleted = false;
    const message = {
      id, content, channelId: channels.counting, author: { id: "800000000000000001", bot: false }, system: false, member: null,
      createdTimestamp: Date.now(), attachments: { size: 0 }, stickers: { size: 0 }, channel: { isSendable: () => false },
      inGuild: () => true, delete: async () => { deleted = true; },
    };
    client.emit(Events.MessageCreate, message);
    return () => deleted;
  };
  const wrong = post("700000000000000001", "42");
  const chat = post("700000000000000002", "look at this");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(wrong(), true);
  assert.equal(chat(), true);
  assert.equal(isQuietDelete("700000000000000001"), true);
  assert.equal(isQuietDelete("700000000000000002"), false);
});
