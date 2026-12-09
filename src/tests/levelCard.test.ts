// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { drawLevelUp, gradientColors } from "../levelCard.ts";

const png = (buffer: Buffer) => buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const width = (buffer: Buffer) => buffer.readUInt32BE(16);

test("level-up picture: a png, wider for bigger numbers, fine without an avatar", async () => {
  const small = await drawLevelUp(null, 4, 5);
  const big = await drawLevelUp(Buffer.from("not an image"), 1099, 1100);
  assert.ok(small && png(small));
  assert.ok(big && png(big));
  assert.ok(width(big) >= width(small));
});

test("level-up gradient: two dark colors, different hues, new ones each call", () => {
  const rolls = [0.5, 0];
  const [a, b] = gradientColors(() => rolls.shift()!);
  assert.equal(a, "hsl(180, 70%, 35%)");
  assert.equal(b, "hsl(220, 70%, 35%)");
  const seen = new Set(Array.from({ length: 20 }, () => gradientColors().join()));
  assert.ok(seen.size > 1);
});
