// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import "./fakeGuild.ts";
import { test } from "node:test";
import { Collection, Events } from "discord.js";

test("the honeypot deletes every post, never jails staff, and goes for the jail on anyone else", async () => {
  const { channels, roles } = await import("../guild.ts");
  const { honeypotFeature } = await import("../features/honeypot.ts");
  const client = Object.assign(new EventEmitter(), { channels: { fetch: async () => null }, user: { id: "900000000000000001" } });
  honeypotFeature.register?.(client as never);
  client.removeAllListeners(Events.ClientReady);

  const post = (id: string, held: string[], channelId: string = channels.honeypot) => {
    const touched: string[] = [];
    const cache = new Collection(held.map((role) => [role, { id: role, managed: false }]));
    // any role change past reading the cache is the jail starting
    const memberRoles = new Proxy({ cache }, {
      get: (target, key) => (key === "cache" ? target.cache : (touched.push(String(key)), () => Promise.reject(new Error("no discord in tests")))),
    });
    // no channels to sweep: the clean-up 5 seconds later finds nothing
    const guild = { id: "900000000000000002", ownerId: "900000000000000003", channels: { fetchActiveThreads: async () => null, cache: new Collection() }, members: { me: null } };
    const member = { id, guild, roles: memberRoles, permissions: { has: () => false }, user: { tag: "someone", bot: false } };
    let deleted = false;
    const message = {
      id: `9${id.slice(1)}`, channelId, author: { id, bot: false }, webhookId: null, system: false, member, guild,
      inGuild: () => true, delete: async () => { deleted = true; },
    };
    return { message, touched, deleted: () => deleted };
  };
  const send = async (sent: ReturnType<typeof post>) => {
    client.emit(Events.MessageCreate, sent.message);
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  const elsewhere = post("800000000000000001", [], channels.general);
  await send(elsewhere);
  assert.equal(elsewhere.deleted(), false);

  const staff = post("800000000000000002", [roles.moderator]);
  await send(staff);
  assert.equal(staff.deleted(), true);
  assert.deepEqual(staff.touched, [], "staff must never be jailed");

  const spammer = post("800000000000000003", [roles.member]);
  await send(spammer);
  assert.equal(spammer.deleted(), true);
  assert.ok(spammer.touched.length > 0, "the jail never started");
});
