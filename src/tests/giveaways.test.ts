// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import "./fakeGuild.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GuildMember } from "discord.js";

const { blocked, draw } = await import("../features/giveaways.ts");
const { roles } = await import("../guild.ts");
const { addRaidMember } = await import("../raidGuard.ts");

const host = "111111111111111111";
const giveaway = { id: 1, message_id: null, prize: "x", note: "", winners: 1, host_id: host, ends_at: 0, status: "running" as const, must_link: 0, min_level: 0, no_staff: 0, winner_ids: "" };
const member = (id: string, roleIds: string[]) =>
  ({ id, guild: { ownerId: "999999999999999999" }, permissions: { has: () => false }, roles: { cache: new Map(roleIds.map((role) => [role, {}])) } }) as unknown as GuildMember;

test("draw: never the same person twice, never more than there are", () => {
  const picked = draw(["a", "b", "c"], 2);
  assert.equal(new Set(picked).size, 2);
  assert.ok(picked.every((id) => ["a", "b", "c"].includes(id)));
  assert.deepEqual(draw(["a"], 3), ["a"]);
  assert.deepEqual(draw([], 1), []);
});

test("blocked: Member role, host, raid hold, staff and level rules", () => {
  assert.equal(blocked(giveaway, member("222222222222222222", [roles.member])), null);
  assert.match(blocked(giveaway, member("222222222222222222", [])) ?? "", /Member/u);
  assert.match(blocked(giveaway, member(host, [roles.member])) ?? "", /hosting/u);
  assert.match(blocked({ ...giveaway, no_staff: 1 }, member("333333333333333333", [roles.member, roles.moderator])) ?? "", /Staff/u);
  assert.match(blocked({ ...giveaway, min_level: 3 }, member("222222222222222222", [roles.member])) ?? "", /level 3/u);
  addRaidMember("444444444444444444", Date.now());
  assert.match(blocked(giveaway, member("444444444444444444", [roles.member])) ?? "", /can't enter/u);
});
