// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";

const discordTextLimit = 4000;

test("the commands card stays below Discord's text limit", async () => {
  const { commandsCardTexts } = await import("../features/commandsCard.ts");
  const length = commandsCardTexts().reduce((sum, part) => sum + part.length, 0);
  assert.ok(length < discordTextLimit, `commands card has ${length} characters`);
});
