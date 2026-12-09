// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import { PermissionFlagsBits } from "discord.js";

// discord hides a command from roles without its default permission, and the docs tell owners to give ranks only
// Timeout Members (mod commands) and Manage Server (admin commands)
test("every command is shown to everyone, Timeout Members, Manage Server or Administrator", async () => {
  const { allFeatures } = await import("../features/index.ts");
  const allowed = [undefined, null, PermissionFlagsBits.ModerateMembers, PermissionFlagsBits.ManageGuild, PermissionFlagsBits.Administrator].map(String);
  const commands = Object.values(allFeatures).flatMap((feature) => [...(feature.chatCommands ?? []), ...(feature.userCommands ?? [])]);
  assert.ok(commands.length >= 20);
  assert.deepEqual(commands.filter((command) => !allowed.includes(String(command.data.default_member_permissions))).map((command) => command.data.name), []);
});
