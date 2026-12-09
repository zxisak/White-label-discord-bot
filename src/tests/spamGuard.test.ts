// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { spamKey, trackMessage } from "../spamGuard.ts";

test("a spam hit carries every message of the last 60 seconds", () => {
  const start = 1_000_000;
  const earlier = [0, 20_000, 40_000].map((offset, index) =>
    trackMessage("window-user", { messageId: `early-${index}`, channelId: "a", key: `text ${index}`, at: start + offset }),
  );
  assert.deepEqual(earlier, [null, null, null]);
  let hit = null;
  for (let index = 0; index < 4 && hit === null; index += 1) {
    hit = trackMessage("window-user", { messageId: `burst-${index}`, channelId: "b", key: `burst ${index}`, at: start + 50_000 + index * 100 });
  }
  assert.equal(hit?.rule, "rapid");
  assert.equal(hit?.messages.length, 4);
  assert.deepEqual(hit?.window.map((entry) => entry.messageId), ["early-0", "early-1", "early-2", "burst-0", "burst-1", "burst-2", "burst-3"]);
});

test("messages older than 60 seconds stay out of the window", () => {
  const start = 5_000_000;
  trackMessage("old-user", { messageId: "old", channelId: "a", key: "old", at: start });
  let hit = null;
  for (let index = 0; index < 4 && hit === null; index += 1) {
    hit = trackMessage("old-user", { messageId: `new-${index}`, channelId: "a", key: `new ${index}`, at: start + 70_000 + index * 100 });
  }
  assert.deepEqual(hit?.window.map((entry) => entry.messageId), ["new-0", "new-1", "new-2", "new-3"]);
});

test("four short messages in a minute are not repeat spam, longer ones are", () => {
  const start = 9_000_000;
  const hits = [0, 5_000, 10_000, 15_000].map((offset, index) =>
    trackMessage("gg-user", { messageId: `gg-${index}`, channelId: "a", key: spamKey("gg", []), at: start + offset }),
  );
  assert.deepEqual(hits, [null, null, null, null]);
  let hit = null;
  for (let index = 0; index < 4; index += 1) {
    hit = trackMessage("long-user", { messageId: `long-${index}`, channelId: "a", key: spamKey("buy my stuff", []), at: start + index * 5_000 });
  }
  assert.equal(hit?.rule, "repeat");
});

test("short words in three channels are not cross-channel spam, longer ones are", () => {
  const start = 13_000_000;
  const short = ["a", "b", "c"].map((channelId, index) =>
    trackMessage("lol-user", { messageId: `lol-${index}`, channelId, key: spamKey("lol", []), at: start + index * 10_000 }),
  );
  assert.deepEqual(short, [null, null, null]);
  let hit = null;
  for (const [index, channelId] of ["a", "b", "c"].entries()) {
    hit = trackMessage("ad-user", { messageId: `ad-${index}`, channelId, key: spamKey("join my server", []), at: start + index * 10_000 });
  }
  assert.equal(hit?.rule, "crossChannel");
});

test("format characters like the soft hyphen do not change the key", () => {
  assert.equal(spamKey(`buy${String.fromCharCode(0xad)} my${String.fromCharCode(0x2062)} stuff`, []), "buy my stuff");
});

test("invisible fillers and marks don't make a copy look new", () => {
  const plain = spamKey("free nitro here", []);
  for (const pad of ["\u034f", "\u3164", "\u2800", "\uffa0", "\u0301"]) {
    assert.equal(spamKey(`free nitro here${pad}`, []), plain, pad.codePointAt(0)?.toString(16));
  }
});

test("hindi words that differ in a vowel sign stay different", () => {
  assert.notEqual(spamKey("क्या हाल है", []), spamKey("क्या हाल हो", []));
});

test("short korean and japanese chat keeps its length, accents still go", () => {
  assert.equal(spamKey("하하하", []), "하하하");
  assert.equal(spamKey("ありがとう", []), "ありがとう");
  assert.equal(spamKey("café", []), spamKey("cafe", []));
});
