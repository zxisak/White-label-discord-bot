// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";
import { Collection, Events } from "discord.js";

// the kick only happens in enforce mode, so this file gets its own guild.json
const enforcing = exampleGuild();
enforcing.moderation.mode = "enforce";
useGuild(enforcing);

test("name guard: a failed kick deletes nothing and doesn't say kicked", async () => {
  const { config } = await import("../config.ts");
  const { addEntry } = await import("../nameBlocklist.ts");
  const { nameGuardFeature } = await import("../features/nameGuard.ts");
  const logs: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    user: { id: "900000000000000001" },
    channels: {
      fetch: async () => ({ isSendable: () => true, send: async (payload: { components: { toJSON(): unknown }[] }) => (logs.push(JSON.stringify(payload.components.map((c) => c.toJSON()))), { id: "1" }) }),
    },
  });
  nameGuardFeature.register?.(client as never);
  addEntry("Hitler", "900000000000000001");
  const member = {
    id: "800000000000000001", guild: { id: config.guildId, ownerId: "800000000000000009" }, nickname: null, displayName: "Hitler", kickable: true,
    user: { username: "Hitler", globalName: null, bot: false, tag: "Hitler" },
    roles: { cache: new Collection() }, permissions: { has: () => false },
    send: async () => undefined,
    kick: async () => Promise.reject(new Error("Missing Permissions")),
  };
  client.emit(Events.GuildMemberAdd, member);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const log = logs.join("");
  assert.match(log, /kick failed/u);
  assert.doesNotMatch(log, /member kicked|being deleted/u);
});
