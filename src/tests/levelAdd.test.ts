// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("a new level role after a lost database: roles members held from before stay", async () => {
  const guildFile = exampleGuild();
  const [a, b, c] = ["130000000000000001", "130000000000000002", "130000000000000003"];
  guildFile.levelRoles = { "5": a, "10": b, "20": c };
  useGuild(guildFile);
  const { Events } = await import("discord.js");
  const { run, setValue } = await import("../db.ts");
  const { roles } = await import("../guild.ts");
  const { joinFeature } = await import("../features/join.ts");
  const { levelsFeature, movedLevelRoles } = await import("../features/levels.ts");
  // the first resync after the loss stored the old map, now c is added: nothing moved
  const stored = JSON.stringify([[5, a], [10, b]]);
  assert.deepEqual([...movedLevelRoles(stored, new Map([[5, a], [10, b], [20, c]]))], []);
  assert.deepEqual([...movedLevelRoles(stored, new Map([[5, b], [10, a]]))], [b, a]);
  setValue("levels.roles", stored);
  const id = "140000000000000001";
  run("INSERT INTO levels (user_id, text_xp) VALUES (?, ?)", id, 50);
  const removed: string[] = [];
  const member = {
    id,
    user: { bot: false },
    roles: { cache: new Map<string, unknown>([[b, {}], [roles.member, {}]]), remove: async (role: string) => void removed.push(role), add: async () => undefined },
  };
  const guild = {
    id: "x",
    members: { cache: new Map([[id, member]]), fetch: async () => new Map([[id, member]]) },
    roles: { cache: new Map([[a, { editable: true }], [b, { editable: true }], [c, { editable: true }]]) },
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
});

test("a broken stored level map moves nothing", async () => {
  const { movedLevelRoles } = await import("../features/levels.ts");
  for (const stored of ["not json", "null", "[[null, null]]", undefined]) {
    assert.deepEqual([...movedLevelRoles(stored, new Map([[5, "130000000000000001"]]))], [], String(stored));
  }
});
