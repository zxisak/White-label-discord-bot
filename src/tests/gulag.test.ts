// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import "./fakeGuild.ts";
import { test } from "node:test";
import { Collection, Events } from "discord.js";

test("jail reconcile: a record of someone gone costs no rest call once members are loaded", async () => {
  const { joinFeature, membersLoaded } = await import("../features/join.ts");
  const { reconcile } = await import("../features/gulag.ts");
  const { gulagRecord, saveGulagRecord } = await import("../gulagStore.ts");
  let fetches = 0;
  const guild = {
    members: { cache: new Collection(), fetch: async (id?: string) => (id === undefined ? new Collection() : (fetches++, Promise.reject(new Error("unknown member")))) },
    roles: { cache: new Collection() },
  };
  const client = Object.assign(new EventEmitter(), { guilds: { fetch: async () => guild } });
  joinFeature.register?.(client as never);
  client.emit(Events.ClientReady, client);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(membersLoaded(), true);

  // a banned honeypot bot: the record stays, a later unban and rejoin still lands them in jail
  const banned = "800000000000000001";
  saveGulagRecord({ user_id: banned, roles: "[]", reason: "honeypot", moderator_id: "900000000000000001", since: 1, until: null });
  await reconcile(client as never);
  assert.equal(fetches, 0);
  assert.ok(gulagRecord(banned));
});
