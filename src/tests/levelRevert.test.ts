// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// its own file: guild.ts is read once per process
test("a map reverted after a try that never finished keeps going and remembers the roles that try gave out", async () => {
  const guildFile = exampleGuild();
  const [a, b, t] = ["130000000000000001", "130000000000000002", "130000000000000003"];
  guildFile.levelRoles = { "5": a, "10": b };
  useGuild(guildFile);
  const { Events } = await import("discord.js");
  const { getValue, run, setValue } = await import("../db.ts");
  const { roles } = await import("../guild.ts");
  const { joinFeature } = await import("../features/join.ts");
  const { droppedRoles, levelsFeature } = await import("../features/levels.ts");
  // map A finished, then B (swapped, plus t) never did, then the owner went back to A while t is above the bot
  const A = JSON.stringify([[5, a], [10, b]]);
  setValue("levels.roles", A);
  setValue("levels.tried", JSON.stringify([[5, b], [10, a], [20, t]]));
  const id = "140000000000000001";
  run("INSERT INTO levels (user_id, text_xp) VALUES (?, ?)", id, 50000);
  const member = {
    id,
    user: { bot: false },
    roles: { cache: new Map<string, unknown>([[a, {}], [t, {}], [roles.member, {}]]), remove: async () => undefined, add: async () => undefined },
  };
  const roleCache = new Map([[a, { editable: true }], [b, { editable: true }], [t, { editable: false }]]);
  const guild = { id: "x", members: { cache: new Map([[id, member]]), fetch: async () => new Map([[id, member]]) }, roles: { cache: roleCache }, voiceStates: { cache: new Map() } };
  const client = Object.assign(new EventEmitter(), { guilds: { fetch: async () => guild, cache: { get: () => guild } }, channels: { fetch: async () => null } });
  joinFeature.register?.(client as never);
  client.emit(Events.ClientReady, client);
  await new Promise((resolve) => setTimeout(resolve, 50));
  levelsFeature.register?.(client as never);
  client.emit(Events.ClientReady, client);
  await new Promise((resolve) => setTimeout(resolve, 300));
  // t blocked the try, so it isn't done and t is still known
  assert.match(getValue("levels.tried") ?? "", new RegExp(t, "u"));
  roleCache.set(t, { editable: true });
  assert.deepEqual(droppedRoles(guild as never), [t]);
});
