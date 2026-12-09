// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDuration } from "../duration.ts";

test("full-width times from a japanese or chinese keyboard read the same", () => {
  assert.equal(parseDuration("３０ｍ"), 30 * 60_000);
  assert.equal(parseDuration("２ｈ"), 2 * 3_600_000);
});

test("durations people type", () => {
  assert.equal(parseDuration("30m"), 30 * 60_000);
  assert.equal(parseDuration("2h"), 2 * 3_600_000);
  assert.equal(parseDuration("1d 12h"), 36 * 3_600_000);
  assert.equal(parseDuration("1W"), 7 * 86_400_000);
  assert.equal(parseDuration("0m"), null);
  assert.equal(parseDuration("soon"), null);
  assert.equal(parseDuration("2"), null);
  assert.equal(parseDuration("-1h"), null);
});

test("a huge number is no duration", () => {
  assert.equal(parseDuration(`${"9".repeat(400)}m`), null);
});

test("capital M is refused, it looks like months", () => {
  assert.throws(() => parseDuration("1M"), /m for minutes or d for days/u);
  assert.throws(() => parseDuration("1d 2M"), /m for minutes/u);
  assert.equal(parseDuration("1m"), 60_000);
});
