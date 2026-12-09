// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";

test("the bot leaves every server but its own", async () => {
  const { config } = await import("../config.ts");
  const { leaveIfStray } = await import("../homeOnly.ts");
  const left: string[] = [];
  const server = (id: string) => ({ id, leave: async () => void left.push(id) }) as never;
  await leaveIfStray(server(config.guildId));
  await leaveIfStray(server("900000000000000009"));
  assert.deepEqual(left, ["900000000000000009"]);
});
