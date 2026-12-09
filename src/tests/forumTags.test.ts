// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { groupTagIds } from "../forumTags.ts";

test("forum tags: a missing group tag is skipped, not an error", () => {
  const available = [{ id: "1", name: "Fixed" }, { id: "2", name: "Help" }];
  assert.deepEqual(groupTagIds(available, ["Open", "Fixed"]), ["1"]);
});
