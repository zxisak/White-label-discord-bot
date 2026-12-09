// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("swapped level roles: the resync takes off the one that now means a higher level and gives the right one", async () => {
  const guildFile = exampleGuild();
  const [a, b] = ["130000000000000001", "130000000000000002"];
  guildFile.levelRoles = { "5": a, "10": b };
  useGuild(guildFile);
  const { Events } = await import("discord.js");
  const { run, setValue, getValue } = await import("../db.ts");
  const { roles } = await import("../guild.ts");
  const { joinFeature } = await import("../features/join.ts");
  const { levelsFeature } = await import("../features/levels.ts");
  // the old map had them the other way round
  setValue("levels.roles", JSON.stringify([[5, b], [10, a]]));
  const id = "140000000000000001";
  run("INSERT INTO levels (user_id, text_xp) VALUES (?, ?)", id, 3000);
  const removed: string[] = [];
  const added: string[] = [];
  const member = {
    id,
    user: { bot: false },
    roles: { cache: new Map<string, unknown>([[b, {}], [roles.member, {}]]), remove: async (role: string) => void removed.push(role), add: async (role: string) => void added.push(role) },
  };
  const guild = {
    id: "x",
    members: { cache: new Map([[id, member]]), fetch: async () => new Map([[id, member]]) },
    roles: { cache: new Map([[a, { editable: true }], [b, { editable: true }]]) },
    voiceStates: { cache: new Map() },
  };
  const client = Object.assign(new EventEmitter(), { guilds: { fetch: async () => guild, cache: { get: () => guild } }, channels: { fetch: async () => null } });
  // join marks the members as loaded, the resync waits for that
  joinFeature.register?.(client as never);
  client.emit(Events.ClientReady, client);
  await new Promise((resolve) => setTimeout(resolve, 50));
  levelsFeature.register?.(client as never);
  client.emit(Events.ClientReady, client);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual([removed, added], [[b], [a]]);
  assert.equal(getValue("levels.roles"), JSON.stringify([[5, a], [10, b]]));
});
