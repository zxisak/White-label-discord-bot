// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { joinFlood } from "../raidWindow.ts";

test("one account rejoining is no raid", () => {
  const rejoins = Array.from({ length: 9 }, () => ({ userId: "1" }));
  assert.equal(joinFlood(rejoins, 8), null);
});

test("nine different people is a raid, each listed once", () => {
  const joins = [...Array.from({ length: 9 }, (_, i) => ({ userId: String(i) })), { userId: "0" }];
  assert.deepEqual(joinFlood(joins, 8), ["0", "1", "2", "3", "4", "5", "6", "7", "8"]);
});
