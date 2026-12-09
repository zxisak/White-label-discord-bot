// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import "./fakeGuild.ts";
import { test } from "node:test";
import { ChannelType, Events } from "discord.js";

test("a starboard post comes off when its stars go to zero or staff clear them", async () => {
  const { config } = await import("../config.ts");
  const { channels } = await import("../guild.ts");
  const { one, run } = await import("../db.ts");
  const { funFeature } = await import("../features/fun.ts");
  const deleted: string[] = [];
  const board = {
    isTextBased: () => true,
    isSendable: () => true,
    messages: {
      fetch: async (id: string) => ({ id, attachments: { find: () => undefined }, edit: async () => undefined }),
      delete: async (id: string) => void deleted.push(id),
    },
  };
  const client = Object.assign(new EventEmitter(), { channels: { fetch: async () => board } });
  funFeature.register?.(client as never);
  client.removeAllListeners(Events.ClientReady);
  const channel = { isDMBased: () => false, isThread: () => false, type: ChannelType.GuildText, nsfw: false, permissionsFor: () => ({ has: () => true }) };
  const message = (id: string) => ({
    id, partial: false, guildId: config.guildId, channelId: channels.general, channel, client, content: "hi",
    author: { id: "800000000000000001", bot: false }, attachments: { find: () => undefined }, url: "https://discord.com/x",
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  run("INSERT INTO starboard (message_id, star_message_id) VALUES ('700000000000000001', '600000000000000001')");
  client.emit(Events.MessageReactionRemove, { emoji: { name: "⭐" }, partial: false, count: 0, message: message("700000000000000001") });
  await settle();
  assert.deepEqual(deleted, ["600000000000000001"], "a post with no stars left stayed up");
  assert.equal(one("SELECT 1 FROM starboard WHERE message_id = '700000000000000001'"), undefined);

  run("INSERT INTO starboard (message_id, star_message_id) VALUES ('700000000000000002', '600000000000000002')");
  client.emit(Events.MessageReactionRemoveEmoji, { emoji: { name: "⭐" }, message: message("700000000000000002") });
  run("INSERT INTO starboard (message_id, star_message_id) VALUES ('700000000000000003', '600000000000000003')");
  client.emit(Events.MessageReactionRemoveAll, message("700000000000000003"));
  await settle();
  assert.deepEqual(deleted, ["600000000000000001", "600000000000000002", "600000000000000003"]);
});

test("a ban while a star post is still going out takes that post down too", async () => {
  const { config } = await import("../config.ts");
  const { channels } = await import("../guild.ts");
  const { one } = await import("../db.ts");
  const { funFeature, unstarAuthor } = await import("../features/fun.ts");
  const { Collection } = await import("discord.js");
  const author = "800000000000000002";
  const deleted: string[] = [];
  const board = {
    isTextBased: () => true,
    isSendable: () => true,
    // a slow send, like an image copy and the post
    send: async () => (await new Promise((resolve) => setTimeout(resolve, 200)), { id: "600000000000000019" }),
    messages: { fetch: async () => null, delete: async (id: string) => void deleted.push(id) },
  };
  const client = Object.assign(new EventEmitter(), { channels: { fetch: async () => board } });
  funFeature.register?.(client as never);
  client.removeAllListeners(Events.ClientReady);
  const channel = { isDMBased: () => false, isThread: () => false, type: ChannelType.GuildText, nsfw: false, permissionsFor: () => ({ has: () => true }) };
  const users = new Collection(["1", "2", "3", "4", "5"].map((id) => [`91000000000000000${id}`, { id: `91000000000000000${id}`, bot: false }]));
  const message = {
    id: "700000000000000019", partial: false, guildId: config.guildId, channelId: channels.general, channel, client, content: "hi",
    author: { id: author, bot: false }, attachments: { find: () => undefined }, url: "https://discord.com/x",
    guild: { members: { cache: new Map([[author, {}]]) } },
  };
  client.emit(Events.MessageReactionAdd, { emoji: { name: "⭐" }, partial: false, count: 5, users: { fetch: async () => users }, message });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await unstarAuthor(client as never, author);
  assert.deepEqual(deleted, ["600000000000000019"]);
  assert.equal(one("SELECT 1 FROM starboard WHERE author_id = ?", author), undefined);
});
