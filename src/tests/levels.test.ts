// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import "./fakeGuild.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const { levelsFeature } = await import("../features/levels.ts");
const { levelRoles } = await import("../guild.ts");
const { one, run } = await import("../db.ts");

test("a level role taken out of guild.json is found from the last map, unless it's now another role", async () => {
  const { droppedLevelRoles } = await import("../features/levels.ts");
  const stored = JSON.stringify([[5, "100000000000000001"], [10, "100000000000000002"]]);
  assert.deepEqual(droppedLevelRoles(stored, new Set(["100000000000000002"])), ["100000000000000001"]);
  assert.deepEqual(droppedLevelRoles(undefined, new Set()), []);
  assert.deepEqual(droppedLevelRoles("not json", new Set()), []);
});

test("roles dropped in an earlier resync still come off members let out of jail later", async () => {
  const { droppedRoles } = await import("../features/levels.ts");
  const { setValue } = await import("../db.ts");
  setValue("levels.roles", JSON.stringify([[5, "100000000000000001"]]));
  setValue("levels.dropped", JSON.stringify([[0, "100000000000000002"], [0, "100000000000000003"]]));
  const cache = new Map([
    ["100000000000000001", { editable: true }],
    ["100000000000000002", { editable: true }],
    ["100000000000000003", { editable: false }],
  ]);
  assert.deepEqual(droppedRoles({ roles: { cache } }), ["100000000000000001", "100000000000000002"]);
  setValue("levels.dropped", "not json");
  assert.deepEqual(droppedRoles({ roles: { cache } }), ["100000000000000001"]);
});

test("/xp remove: a failed role step still takes the xp once, logs it and says so", async () => {
  const owner = "111111111111111111";
  const target = "222222222222222222";
  const reward = [...levelRoles.values()][0]!;
  run("INSERT INTO levels (user_id, text_xp) VALUES (?, ?)", target, 500);
  // the reward role sits above the bot: every role call fails
  const punished = { id: target, roles: { cache: new Map([[reward, {}]]), remove: async () => Promise.reject(new Error("Missing Permissions")), add: async () => undefined } };
  const logs: string[] = [];
  const client = {
    channels: { fetch: async () => ({ isSendable: () => true, send: async (payload: { components: { toJSON(): unknown }[] }) => (logs.push(JSON.stringify(payload.components.map((c) => c.toJSON()))), { id: "1" }) }) },
  };
  let reply = "";
  const interaction = {
    inCachedGuild: () => true,
    member: { id: owner, user: { tag: "owner" }, guild: { ownerId: owner, roles: { cache: new Map() }, members: { fetch: async () => punished } }, permissions: { has: () => false }, roles: { cache: new Map() } },
    client,
    options: { getUser: () => ({ id: target, tag: "target" }), getSubcommand: () => "remove", getInteger: () => 100, getString: () => null },
    deferReply: async () => undefined,
    editReply: async (content: string) => void (reply = content),
  } as never;
  const xp = levelsFeature.chatCommands?.find((command) => command.data.name === "xp");
  await xp!.execute(interaction);
  assert.equal(one<{ text_xp: number }>("SELECT text_xp FROM levels WHERE user_id = ?", target)?.text_xp, 400);
  assert.match(reply, /level role couldn't be updated/u);
  assert.match(logs.join(""), /Level role not updated/u);
});

test("/xp remove on a jailed member takes every level role it no longer earns out of the jail record", async () => {
  const { saveGulagRecord, gulagRecord } = await import("../gulagStore.ts");
  const owner = "111111111111111111";
  const target = "555555555555555555";
  const sorted = [...levelRoles].sort((a, b) => b[0] - a[0]);
  const [highest, lowest] = [sorted[0]![1], sorted.at(-1)![1]];
  run("INSERT INTO levels (user_id, text_xp) VALUES (?, ?)", target, 10_000_000);
  saveGulagRecord({ user_id: target, roles: JSON.stringify([highest, lowest, "100000000000000009"]), reason: "test", moderator_id: owner, since: 0, until: null });
  const interaction = {
    inCachedGuild: () => true,
    member: { id: owner, user: { tag: "owner" }, guild: { ownerId: owner, roles: { cache: new Map() }, members: { fetch: async () => Promise.reject(new Error("Unknown Member")) } }, permissions: { has: () => false }, roles: { cache: new Map() } },
    client: { channels: { fetch: async () => null } },
    options: { getUser: () => ({ id: target, tag: "target" }), getSubcommand: () => "remove", getInteger: () => 10_000_000, getString: () => null },
    deferReply: async () => undefined,
    editReply: async () => undefined,
  } as never;
  await levelsFeature.chatCommands?.find((command) => command.data.name === "xp")!.execute(interaction);
  assert.deepEqual(JSON.parse(gulagRecord(target)!.roles), ["100000000000000009"]);
});

test("/xp add on a jailed member keeps a higher level role in the jail record, like on a free member", async () => {
  const { saveGulagRecord, gulagRecord } = await import("../gulagStore.ts");
  const { roles } = await import("../guild.ts");
  const owner = "111111111111111111";
  const target = "555555555555555556";
  const highest = [...levelRoles].sort((a, b) => b[0] - a[0])[0]![1];
  saveGulagRecord({ user_id: target, roles: JSON.stringify([highest]), reason: "test", moderator_id: owner, since: 0, until: null });
  const cache = new Map<string, unknown>([[roles.jail, {}]]);
  const member = {
    id: target,
    user: { bot: false, tag: "target" },
    guild: { id: "x" },
    roles: { cache, remove: async () => undefined, add: async (role: string) => void cache.set(role, {}) },
    client: { channels: { fetch: async () => null } },
    displayAvatarURL: () => "http://127.0.0.1:1/x.png",
  };
  const interaction = {
    inCachedGuild: () => true,
    member: { id: owner, user: { tag: "owner" }, guild: { ownerId: owner, roles: { cache: new Map() }, members: { fetch: async () => member } }, permissions: { has: () => false }, roles: { cache: new Map() } },
    client: { channels: { fetch: async () => null } },
    options: { getUser: () => ({ id: target, tag: "target" }), getSubcommand: () => "add", getInteger: () => 1, getString: () => null },
    deferReply: async () => undefined,
    editReply: async () => undefined,
  } as never;
  await levelsFeature.chatCommands?.find((command) => command.data.name === "xp")!.execute(interaction);
  // a few xp reach no level: the role earned before stays for the release
  assert.deepEqual(JSON.parse(gulagRecord(target)!.roles), [highest]);
});

test("getting the Member role back gives a level role, never takes one held from before", async () => {
  const { EventEmitter } = await import("node:events");
  const { Events } = await import("discord.js");
  const { config } = await import("../config.ts");
  const { roles } = await import("../guild.ts");
  const id = "444444444444444444";
  // a lost database: a few messages of xp, still holding the highest level role from before
  run("INSERT INTO levels (user_id, text_xp) VALUES (?, ?)", id, 200);
  const highest = [...levelRoles].sort((a, b) => b[0] - a[0])[0]![1];
  const removed: string[] = [];
  const member = (withMember: boolean) => ({
    id,
    partial: false,
    user: { bot: false },
    guild: { id: config.guildId, roles: { cache: new Map() } },
    roles: {
      cache: new Map<string, unknown>([[highest, {}], ...(withMember ? [[roles.member, {}] as [string, unknown]] : [])]),
      remove: async (role: string) => void removed.push(role),
      add: async () => undefined,
    },
  });
  const client = new EventEmitter();
  levelsFeature.register?.(client as never);
  client.removeAllListeners(Events.ClientReady);
  client.emit(Events.GuildMemberUpdate, member(false), member(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(removed, []);
});

test("/xp add after a discord hiccup says so and adds nothing", async () => {
  const owner = "111111111111111111";
  const target = "555555555555555557";
  let reply = "";
  const interaction = {
    inCachedGuild: () => true,
    member: { id: owner, user: { tag: "owner" }, guild: { ownerId: owner, roles: { cache: new Map() }, members: { fetch: async () => Promise.reject(Object.assign(new Error("timeout"), { code: 0 })) } }, permissions: { has: () => false }, roles: { cache: new Map() } },
    client: { channels: { fetch: async () => null } },
    options: { getUser: () => ({ id: target, tag: "target" }), getSubcommand: () => "add", getInteger: () => 50, getString: () => null },
    deferReply: async () => undefined,
    editReply: async (text: string) => void (reply = text),
  } as never;
  await assert.rejects(levelsFeature.chatCommands!.find((command) => command.data.name === "xp")!.execute(interaction), /Couldn't reach Discord/u);
  assert.equal(reply, "");
  assert.equal(one("SELECT 1 FROM levels WHERE user_id = ?", target), undefined);
});
