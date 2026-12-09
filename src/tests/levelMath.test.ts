// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { levelOf, progressBar, rewardLevel, voiceFactor, wordXp, xpForNext, xpToReach } from "../levelMath.ts";

test("linear curve: 100 x level + 75", () => {
  assert.equal(xpForNext(0), 75);
  assert.equal(xpForNext(1), 175);
  assert.equal(xpForNext(10), 1075);
  assert.deepEqual(levelOf(0), { level: 0, into: 0, need: 75 });
  assert.deepEqual(levelOf(74), { level: 0, into: 74, need: 75 });
  assert.deepEqual(levelOf(75), { level: 1, into: 0, need: 175 });
  assert.equal(xpToReach(2), 250);
  assert.equal(levelOf(xpToReach(100)).level, 100);
  assert.equal(levelOf(xpToReach(100) - 1).level, 99);
});

test("per-word chat xp", () => {
  assert.equal(wordXp("hey whats up everyone", 3, 60), 9); // "up" is too short
  assert.equal(wordXp("gg", 3, 60), 0);
  assert.equal(wordXp("ok lol", 3, 60), 3);
  assert.equal(wordXp("!!! ??? ... ### a", 3, 60), 0);
  // no spaces in chinese/japanese/thai: every 2 characters are a word, so they aren't stuck at 3 xp
  assert.equal(wordXp("我今天去学校了", 3, 60), 9);
  assert.equal(wordXp("哈哈哈哈哈哈", 3, 60), 3);
  assert.equal(wordXp("コーヒー", 3, 60), 6); // the long vowel mark doesn't split the word
  assert.equal(wordXp("ｺｰﾋｰ", 3, 60), 6);
  assert.equal(wordXp("word ".repeat(100), 3, 60), 3); // the same word over and over counts once
  assert.equal(wordXp("spam SPAM Spam eggs", 3, 60), 6);
  assert.equal(wordXp(Array.from({ length: 30 }, (_, i) => `word${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${i}`).join(" "), 3, 60), 60);
  assert.ok(wordXp("haha 😂😂", 3, 60) > 0);
  assert.ok(wordXp("lol ❤️❤️ 👍🏽", 3, 60) > 0);
  assert.equal(wordXp("नमस्ते आप कैसे हैं", 3, 60), 9); // vowel signs stay part of the word
  assert.equal(wordXp("привет как дела", 3, 60), 9);
  assert.equal(wordXp("", 3, 60), 0);
  assert.equal(wordXp("<:pepe:123456789012345678> ".repeat(10), 3, 60), 0);
  assert.equal(wordXp("111 222 333 444", 3, 60), 0);
  assert.equal(wordXp("look <@123456789012345678> https://example.com/abc", 3, 60), 3);
});

test("voice xp slows down after 2 hours and stops at 6", () => {
  const h = 3_600_000;
  assert.equal(voiceFactor(0), 1);
  assert.equal(voiceFactor(1.9 * h), 1);
  assert.equal(voiceFactor(4 * h), 0.5);
  assert.equal(voiceFactor(6 * h), 0);
  assert.equal(voiceFactor(9 * h), 0);
});

test("progress bar and rewards", () => {
  assert.equal(progressBar(0, 100, 4), "░░░░");
  assert.equal(progressBar(50, 100, 4), "██░░");
  assert.equal(progressBar(200, 100, 4), "████");
  assert.equal(rewardLevel(4, [5, 10]), undefined);
  assert.equal(rewardLevel(12, [10, 5, 20]), 10);
});

test("korean two-syllable words count, also when sent as loose jamo", () => {
  assert.equal(wordXp("안녕 친구 반가워", 3, 60), 9);
  assert.equal(wordXp("안녕 친구 반가워".normalize("NFD"), 3, 60), 9);
  assert.equal(wordXp("ok go hi", 3, 60), 0);
});
