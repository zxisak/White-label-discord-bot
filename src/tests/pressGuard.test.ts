// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { firstPress } from "../pressGuard.ts";

test("a second press within the window is ignored, later ones count again", () => {
  const seen = new Map<string, number>();
  assert.equal(firstPress(seen, "1:a", 1000, 2000), true);
  assert.equal(firstPress(seen, "1:a", 1500, 2000), false); // double click
  assert.equal(firstPress(seen, "1:b", 1500, 2000), true); // someone else
  assert.equal(firstPress(seen, "1:a", 3000, 2000), true);
  assert.equal(firstPress(seen, "1:b", 9000, 2000), true);
  assert.equal(seen.has("1:a"), false); // old keys get cleaned up
});
