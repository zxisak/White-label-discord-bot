// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("a reward role above the bot: members keep the lower one they hold, jailed ones in their record too", async () => {
  const guildFile = exampleGuild();
  const [a, b] = ["130000000000000001", "130000000000000002"];
  guildFile.levelRoles = { "5": a, "10": b };
  useGuild(guildFile);
  const { Events } = await import("discord.js");
  const { run } = await import("../db.ts");
  const { roles } = await import("../guild.ts");
  const { gulagRecord, saveGulagRecord } = await import("../gulagStore.ts");
  const { joinFeature } = await import("../features/join.ts");
  const { levelsFeature } = await import("../features/levels.ts");
  const id = "140000000000000001";
  const jailed = "140000000000000002";
  for (const user of [id, jailed]) run("INSERT INTO levels (user_id, text_xp) VALUES (?, ?)", user, 50000);
  saveGulagRecord({ user_id: jailed, roles: JSON.stringify([a, roles.member]), reason: "x", moderator_id: null, since: 1, until: null });
  const removed: string[] = [];
  const member = {
    id,
    user: { bot: false },
    roles: { cache: new Map<string, unknown>([[a, {}], [roles.member, {}]]), remove: async (role: string) => void removed.push(role), add: async () => undefined },
  };
  const guild = {
    id: "x",
    members: { cache: new Map([[id, member]]), fetch: async () => new Map([[id, member]]) },
    roles: { cache: new Map([[a, { editable: true }], [b, { editable: false }]]) },
    voiceStates: { cache: new Map() },
  };
  const client = Object.assign(new EventEmitter(), { guilds: { fetch: async () => guild, cache: { get: () => guild } }, channels: { fetch: async () => null } });
  joinFeature.register?.(client as never);
  client.emit(Events.ClientReady, client);
  await new Promise((resolve) => setTimeout(resolve, 50));
  levelsFeature.register?.(client as never);
  client.emit(Events.ClientReady, client);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(removed, []);
  assert.deepEqual(JSON.parse(gulagRecord(jailed)?.roles ?? "[]"), [a, roles.member]);
});
