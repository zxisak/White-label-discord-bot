// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import { ChannelType, Collection } from "discord.js";

test("a clean-up sweep deletes only the given members' messages, message-logs still copies them", async () => {
  const { deleteMessagesOf } = await import("../messageCleanup.ts");
  const { isQuietDelete } = await import("../quietDelete.ts");
  const message = (id: string, author: string) => ({ id, author: { id: author }, createdTimestamp: Date.now(), delete: async () => undefined });
  const spam = message("700000000000000001", "800000000000000001");
  const other = message("700000000000000002", "800000000000000002");
  const quietAtDelete: boolean[] = [];
  const channel = {
    type: ChannelType.GuildText,
    permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async () => new Collection([[spam.id, spam], [other.id, other]]) },
    // one message makes discord.js send a single delete, which fires MessageDelete right away
    bulkDelete: async (doomed: Collection<string, unknown>) => {
      quietAtDelete.push(...[...doomed.keys()].map(isQuietDelete));
      return doomed;
    },
  };
  const guild = {
    channels: { fetchActiveThreads: async () => ({ threads: new Collection() }), cache: new Collection([["1", channel]]) },
    members: { me: {} },
  };
  assert.equal(await deleteMessagesOf(guild as never, [other.author.id]), 1);
  assert.equal(await deleteMessagesOf(guild as never, [spam.author.id]), 1);
  assert.deepEqual(quietAtDelete, [false, false]);
});

test("one clean-up log for a batch, counts first, and a log cut inside its code block still closes it", async (t) => {
  const { cleanupBatch } = await import("../messageCleanup.ts");
  const { codeBlock } = await import("../cards.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logs: string[] = [];
  const logChannel = {
    isSendable: () => true,
    send: async (payload: { components: { toJSON(): { components: { content: string }[] } }[] }) => {
      logs.push(payload.components[0]!.toJSON().components[0]!.content);
      return { id: "1", createdTimestamp: 0 };
    },
  };
  const client = { channels: { fetch: async () => logChannel } };
  const guild = { channels: { fetchActiveThreads: async () => ({ threads: new Collection() }), cache: new Collection() }, members: { me: {} } };
  // what members wrote, long enough that the whole log gets cut inside the block
  const schedule = cleanupBatch("Test clean-up", () => `\n${"x".repeat(3000)}\n${codeBlock("[claim](https://evil.example) ".repeat(60), 1500)}`);
  for (const id of ["800000000000000001", "800000000000000002", "800000000000000003"]) schedule(client as never, guild as never, id);
  t.mock.timers.tick(5000);
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(logs.length, 1);
  // the counts come first, a cut only takes the member list
  assert.ok(logs[0]!.startsWith("### Test clean-up\nMessages from the last hour deleted: 0\n"), logs[0]!.slice(0, 80));
  assert.equal(logs[0]!.split("```").length % 2, 1, "every code block is closed");
});

test("someone caught while a sweep runs gets the next sweep", async (t) => {
  const { cleanupBatch } = await import("../messageCleanup.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logs: string[] = [];
  const client = {
    channels: { fetch: async () => ({ isSendable: () => true, send: async (payload: { components: { toJSON(): { components: { content: string }[] } }[] }) => (logs.push(payload.components[0]!.toJSON().components[0]!.content), { id: "1", createdTimestamp: 0 }) }) },
  };
  // the first sweep waits on this until the second member is caught
  let finish: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => (finish = resolve));
  let scans = 0;
  const guild = {
    channels: { fetchActiveThreads: async () => (scans++ === 0 ? await slow : undefined, { threads: new Collection() }), cache: new Collection() },
    members: { me: {} },
  };
  const settle = async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  const schedule = cleanupBatch("Hand-off clean-up");
  schedule(client as never, guild as never, "800000000000000011");
  t.mock.timers.tick(5000);
  await settle();
  schedule(client as never, guild as never, "800000000000000012");
  finish();
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(logs.length, 2);
  assert.match(logs[0]!, /800000000000000011/u);
  assert.match(logs[1]!, /800000000000000012/u);
  assert.doesNotMatch(logs[1]!, /800000000000000011/u);
});
