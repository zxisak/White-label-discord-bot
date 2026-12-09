// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { exampleGuild, useGuild } from "./fakeGuild.ts";
import { test } from "node:test";

// discord refuses the whole command list if one name or description is too long
function checkLimits(value: unknown, where: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkLimits(item, `${where}.${index}`));
  } else if (typeof value === "object" && value !== null) {
    const entry = value as Record<string, unknown>;
    if (typeof entry.description === "string") assert.ok(entry.description.length >= 1 && entry.description.length <= 100, `${where}: description has ${entry.description.length} characters`);
    // choices (they have a value) may have names up to 100
    const nameMax = "value" in entry ? 100 : 32;
    if (typeof entry.name === "string") assert.ok(entry.name.length >= 1 && entry.name.length <= nameMax, `${where}: name has ${entry.name.length} characters`);
    for (const [key, inner] of Object.entries(entry)) checkLimits(inner, `${where}.${key}`);
  }
}

test("every feature loads and every command fits discord's limits with 32 character names", async () => {
  const guild = exampleGuild();
  guild.brand = { serverName: "W".repeat(32), botName: "W".repeat(32), color: "#123456" };
  const longest = (keys: string[], letter: string) => Object.fromEntries(keys.map((key, index) => [key, `${letter}${index}`.padEnd(20, letter)]));
  guild.rankNames = longest(["owner", "developer", "admin", "headMod", "srMod", "moderator", "builder"], "R");
  guild.forumTags = longest(["solved", "open", "fixed", "planned", "done", "declined"], "T");
  useGuild(guild);
  const { features } = await import("../features/index.ts");
  const names = new Set<string>();
  for (const feature of features) {
    for (const command of [...(feature.chatCommands ?? []), ...(feature.userCommands ?? [])]) {
      assert.ok(!names.has(command.data.name), `two commands named ${command.data.name}`);
      names.add(command.data.name);
      checkLimits(command.data, command.data.name);
    }
  }
  assert.ok(names.size > 10);
});
