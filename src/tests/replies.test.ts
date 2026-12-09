// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";

test("reply names: spaces become dashes, any language works, junk is refused", async () => {
  const { replyName } = await import("../features/replies.ts");
  assert.equal(replyName("  How to Join "), "how-to-join");
  assert.equal(replyName("règles"), "règles");
  assert.equal(replyName("ルール"), "ルール");
  assert.equal(replyName("नियम"), "नियम"); // vowel signs are marks, not letters
  assert.equal(replyName("évent"), "évent");
  assert.equal(replyName("a/b"), null);
  assert.equal(replyName(""), null);
  assert.equal(replyName("-"), null);
  assert.equal(replyName("\u0301"), null);
  assert.equal(replyName("join\ufe0f"), "join");
  assert.equal(replyName("x".repeat(33)), null);
});

test("saved replies stop at 100, but an old one can still be changed", async () => {
  const { saveReply } = await import("../features/replies.ts");
  for (let index = 0; index < 100; index += 1) assert.ok(saveReply(`r${index}`, "text"));
  assert.equal(saveReply("one-too-many", "text"), false);
  assert.ok(saveReply("r5", "new text"));
});
