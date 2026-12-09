// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import "./fakeGuild.ts";
import { test } from "node:test";

test("AGENTS.md names every feature that can be turned off and every AGENT-ASK spot in the code", async () => {
  const agents = readFileSync(new URL("../../AGENTS.md", import.meta.url), "utf8");
  const { optionalFeatures } = await import("../guild.ts");
  const offLine = agents.split("\n").find((line) => line.startsWith("| `off` |")) ?? "";
  const named = [...offLine.matchAll(/`(\w+)`/gu)].map((match) => match[1]).filter((name) => name !== "off");
  assert.deepEqual(named.sort(), [...optionalFeatures].sort());
  const spots = new Set<string>();
  for (const file of readdirSync(new URL("../", import.meta.url), { recursive: true }) as string[]) {
    if (!file.endsWith(".ts") || file.startsWith("tests")) continue;
    for (const match of readFileSync(new URL(`../${file.replaceAll("\\", "/")}`, import.meta.url), "utf8").matchAll(/AGENT-ASK\(([\w-]+)\)/gu)) spots.add(match[1]!);
  }
  const table = new Set([...agents.matchAll(/^\| `([\w-]+)` \| `src\//gmu)].map((match) => match[1]!));
  assert.deepEqual([...spots].sort(), [...table].sort());
});

// some tools read at most 32 KiB of AGENTS.md and drop the rest without a word, so the rules at the top must fit
test("AGENTS.md fits the 32 KiB some tools read, also with windows line endings", () => {
  const text = readFileSync(new URL("../../AGENTS.md", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const bytes = Buffer.byteLength(text) + text.split("\n").length - 1;
  assert.ok(bytes <= 32_768, `AGENTS.md is ${bytes} bytes, over 32768: shorten other lines, never section 2 (the rules)`);
});
