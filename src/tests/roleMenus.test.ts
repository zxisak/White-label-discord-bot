// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PermissionFlagsBits } from "discord.js";
import { exampleGuild } from "./fakeGuild.ts";

// guild.ts throws on import, so each config runs in its own node
function start(guild: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "bot-menu-"));
  writeFileSync(join(dir, "guild.json"), JSON.stringify(guild));
  const url = new URL("../guild.ts", import.meta.url).href;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(url)})`], {
    env: { ...process.env, BOT_GUILD_FILE: join(dir, "guild.json") },
    encoding: "utf8",
  });
  return run.status === 0 ? "" : run.stderr;
}

test("roles with staff powers, bot roles and roles above the bot are never given", async () => {
  const { roleRefusal } = await import("../features/roleMenus.ts");
  const ok = { belowBot: true, belowStaff: true };
  assert.equal(roleRefusal({ managed: false, permissions: 0n }, ok), null);
  assert.equal(roleRefusal({ managed: false, permissions: PermissionFlagsBits.SendMessages | PermissionFlagsBits.AddReactions }, ok), null);
  assert.match(roleRefusal({ managed: false, permissions: PermissionFlagsBits.Administrator }, ok) ?? "", /moderator or admin/u);
  assert.match(roleRefusal({ managed: false, permissions: PermissionFlagsBits.ManageRoles }, ok) ?? "", /moderator or admin/u);
  assert.match(roleRefusal({ managed: false, permissions: PermissionFlagsBits.MentionEveryone }, ok) ?? "", /moderator or admin/u);
  assert.match(roleRefusal({ managed: false, permissions: PermissionFlagsBits.MoveMembers }, ok) ?? "", /moderator or admin/u);
  assert.match(roleRefusal({ managed: true, permissions: 0n }, ok) ?? "", /bot or to server boosting/u);
  assert.match(roleRefusal({ managed: false, permissions: 0n }, { ...ok, belowBot: false }) ?? "", /below the bot/u);
  assert.match(roleRefusal(undefined, ok) ?? "", /doesn't exist/u);
  assert.match(roleRefusal({ managed: false, permissions: 0n }, { ...ok, belowStaff: false }) ?? "", /below every staff rank/u);
});

test("a role below every real staff rank is fine, an unused rank parked under Member doesn't count", async () => {
  const { belowStaff } = await import("../permissions.ts");
  const { roles } = await import("../guild.ts");
  // positions: unused placeholder 1, member 2, menu role 3, real ranks 10 and up
  const at = new Map<string, { position: number }>([[roles.member, { position: 2 }]]);
  let next = 10;
  for (const [key, id] of Object.entries(roles)) {
    if (key === "member") continue;
    at.set(id, { position: ["headMod", "srMod", "developer", "trialBuilder"].includes(key) ? 1 : next++ });
  }
  const guild = { roles: { cache: at } } as never;
  assert.equal(belowStaff(guild, { position: 3 }), true);
  assert.equal(belowStaff(guild, { position: 12 }), false);
});

test("a press changes one role per call, never a whole role list", async () => {
  const { applyRoleChange } = await import("../features/roleMenus.ts");
  const calls: unknown[] = [];
  const memberRoles = {
    add: async (id: unknown) => calls.push(["add", id]),
    remove: async (id: unknown) => calls.push(["remove", id]),
  };
  await applyRoleChange(memberRoles, { add: ["2"], remove: ["1", "3"] });
  assert.deepEqual(calls, [["remove", "1"], ["remove", "3"], ["add", "2"]]);
});

test("a press takes or drops the role, and pick-one menus drop the other picks", async () => {
  const { roleChange } = await import("../features/roleMenus.ts");
  const menu = { pickOne: false, roles: [{ id: "1" }, { id: "2" }, { id: "3" }] };
  const holds = (ids: string[]) => (id: string) => ids.includes(id);
  assert.deepEqual(roleChange(menu, "2", holds(["1"])), { add: ["2"], remove: [] });
  assert.deepEqual(roleChange(menu, "1", holds(["1"])), { add: [], remove: ["1"] });
  assert.deepEqual(roleChange({ ...menu, pickOne: true }, "2", holds(["1", "3"])), { add: ["2"], remove: ["1", "3"] });
});

test("menus with a staff, jail or level role, a bad emoji or no channel stop the start", () => {
  const guild = exampleGuild();
  assert.equal(start(guild), "", "the example with empty menus starts");
  const role = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: "Pick me", ...extra });
  guild.roleMenus = {
    channel: "",
    menus: [
      { title: "Pings", roles: [role(guild.roles.moderator), role(guild.roles.jail), role(guild.levelRoles["5"]), role(guild.roles.eventPing)] },
      { title: "Games", roles: [role("199999999999999991", { emoji: "not an emoji" }), role("199999999999999992", { emoji: "🎮" })] },
    ],
  };
  const error = start(guild);
  for (const spot of ["menus.0.roles.0 (same role as roles.moderator", "menus.0.roles.1 (same role as roles.jail", "menus.0.roles.2 (same role as levelRoles.5", "menus.1.roles.0.emoji", "roleMenus.channel"]) {
    assert.ok(error.includes(spot), `${spot} not named in: ${error}`);
  }
  assert.ok(!error.includes("menus.0.roles.3") && !error.includes("menus.1.roles.1"), "ping roles and real emoji are fine");
  guild.roleMenus = { channel: "199999999999999990", menus: [{ title: "Pings", pickOne: true, roles: [role(guild.roles.eventPing, { emoji: "🎉" }), role("199999999999999993")] }] };
  assert.equal(start(guild), "");
  guild.xpBoosters.roles = { "199999999999999994": 2 };
  guild.roleMenus = { channel: "199999999999999990", menus: [{ title: "XP", roles: [role("199999999999999994")] }] };
  assert.match(start(guild), /same role as xpBoosters\.roles/u);
  guild.xpBoosters.roles = {};
  guild.roleMenus = { channel: guild.channels.modLog, menus: [{ title: "Pings", roles: [role("199999999999999993")] }] };
  assert.match(start(guild), /roleMenus\.channel \(same channel as a staff channel/u);
});
