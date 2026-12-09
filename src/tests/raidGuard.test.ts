// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import "./fakeGuild.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const raid = await import("../raidGuard.ts");
const { roles } = await import("../guild.ts");
const { UserError } = await import("../types.ts");
const { joinFeature } = await import("../features/join.ts");

const minute = 60_000;
// one more than the limit, each a different person
const flood = (start: number, at: number, arm: boolean) =>
  Array.from({ length: raid.raidLimits.maxJoins + 1 }, (_, i) => raid.trackRaidJoin(String(start + i), at, arm));

test("observe: one alert per flood, raid mode never starts", () => {
  const t = 1_000_000_000_000;
  const results = flood(1000, t, false);
  assert.ok(results.slice(0, -1).every((result) => result === null));
  assert.ok(results.at(-1)?.userIds.length === raid.raidLimits.maxJoins + 1);
  assert.equal(raid.raidActive(t), false);
  assert.equal(raid.floodActive(t), true); // invite lookups wait
  assert.ok(flood(2000, t + 1000, false).every((result) => result === null)); // same flood, no second alert
});

test("enforce starts raid mode, and /raid end sticks", () => {
  const t = 1_000_000_000_000 + 31 * minute; // the observe window above ran out
  assert.ok(flood(3000, t, true).at(-1));
  assert.equal(raid.raidActive(t), true);
  // the wave goes on during raid mode
  assert.ok(flood(4000, t + 1000, true).every((result) => result === null));
  raid.endRaid();
  assert.equal(raid.raidActive(t + 2000), false);
  // the next join after staff let everyone in must not start it again
  assert.equal(raid.trackRaidJoin("5000", t + 2000, true), null);
  assert.equal(raid.raidActive(t + 2000), false);
});

test("join: an old news-only dm can't give the Member role back", async () => {
  const handler = joinFeature.components?.find((entry) => entry.prefix === "news-full");
  assert.ok(handler);
  const added: string[] = [];
  const press = (userId: string, sentAgo: number) => {
    const member = { id: userId, roles: { cache: new Map(), add: async (id: string) => void added.push(id) } };
    return {
      isButton: () => true,
      user: { id: userId },
      message: { createdTimestamp: Date.now() - sentAgo },
      client: { guilds: { fetch: async () => ({ members: { fetch: async () => member } }) } },
      update: async () => undefined,
    } as never;
  };
  await assert.rejects(handler.execute(press("600000000000000001", 8 * 24 * 60 * minute), []), UserError);
  assert.deepEqual(added, []);
  await handler.execute(press("600000000000000002", minute), []);
  assert.deepEqual(added, [roles.member]);
  // once only
  await assert.rejects(handler.execute(press("600000000000000002", minute), []), UserError);
  assert.deepEqual(added, [roles.member]);
});

test("a raid hold runs out after its timeout, newer holds stay", () => {
  const now = Date.now();
  raid.addRaidMember("700000000000000001", now - raid.raidLimits.holdTimeoutMs - 1);
  raid.addRaidMember("700000000000000002", now - 60_000);
  const expired = raid.expiredRaidMembers(now);
  assert.ok(expired.includes("700000000000000001") && !expired.includes("700000000000000002"));
});
