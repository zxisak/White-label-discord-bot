// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { entryMinLength, entrySize, matchEntry, normalizeName } from "../nameMatch.ts";

test("a capital I or 1 written for l is the same name, not a close spelling", () => {
  for (const [entry, name] of [["Adolf Hitler", "Adolf HitIer"], ["Hitler", "Hit1er"], ["Hitler", "Hit|er"]] as const) {
    const hit = matchEntry(entry, name);
    assert.ok(hit && hit.logOnly === undefined, `${name}: ${JSON.stringify(hit)}`);
  }
});

test("turning l into i doesn't make a real name an exact hit", () => {
  const hit = matchEntry("Stalin", "Stain");
  assert.ok(!hit || hit.logOnly, JSON.stringify(hit));
});

test("one letter off a short entry only logs", () => {
  for (const [entry, name] of [["Hitler", "Whitley"], ["Stalin", "Starling"], ["Stalin", "Stealing"]] as const) {
    assert.equal(matchEntry(entry, name)?.logOnly, true, `${entry} vs ${name}`);
  }
});

test("the full name inside a longer one still acts", () => {
  const hit = matchEntry("Heinrich Himmler", "Heinrich Himler_x");
  assert.ok(hit && hit.rule === "exact" && hit.logOnly === undefined, JSON.stringify(hit));
});

test("a close spelling of a long entry only logs, real people have names like that", () => {
  for (const [entry, name] of [["Adolf Hitler", "rudolf_hitzler"], ["Heinrich Himmler", "heinrich hiller"]] as const) {
    const hit = matchEntry(entry, name);
    assert.ok(hit && hit.rule === "edit" && hit.logOnly === true, `${entry} vs ${name}: ${JSON.stringify(hit)}`);
  }
});

test("small caps and regional indicator letters normalize to plain letters", () => {
  // l reads as i (a capital I looks the same)
  assert.equal(normalizeName("ᴀᴅᴏʟꜰ"), "adoif");
  assert.equal(normalizeName(String.fromCodePoint(0x1f1ed, 0x1f1ee, 0x1f1f9, 0x1f1f1, 0x1f1ea, 0x1f1f7)), "hitier");
});

test("a short entry inside a longer name only logs, it can be an innocent word", () => {
  for (const [entry, name] of [["Stalin", "Kristalina"], ["rapist", "Gaming Therapist"]] as const) {
    const hit = matchEntry(entry, name);
    assert.ok(hit && hit.logOnly === true, `${entry} vs ${name}: ${JSON.stringify(hit)}`);
  }
  assert.equal(matchEntry("Stalin", "stalin")?.logOnly, undefined); // the whole name still acts
  for (const name of ["Adolf Hitler", "hitler_fan", "H1tler 88", "HitlerFan", "xx.hitler.xx"]) {
    assert.equal(matchEntry("Hitler", name)?.logOnly, undefined, name); // a word of its own still acts
  }
  assert.equal(matchEntry("Pol Pot", "pol_pot_fan")?.logOnly, undefined); // words in a row too
  assert.equal(matchEntry("Pol Pot", "Napolpotter")?.logOnly, true);
});

test("entries in other scripts still match", () => {
  assert.equal(matchEntry("東條英機", "東條英機")?.rule, "exact");
  assert.equal(matchEntry("Гитлер", "гитлер_fan")?.logOnly, undefined);
  // a letter from another script inside a latin name doesn't hide it
  assert.equal(matchEntry("Hitler", "hit中ler")?.logOnly, undefined);
  assert.equal(matchEntry("Hitler", "hit中ler")?.rule, "exact");
});

test("greek eta and cyrillic shha are read as h", () => {
  for (const name of ["\u0397itler", "\u04bbitler"]) {
    assert.equal(matchEntry("Hitler", name)?.rule, "exact", name);
  }
});

test("short chinese and japanese entries match inside a name", () => {
  const hit = matchEntry("毛泽东", "毛泽东粉丝");
  assert.ok(hit && hit.rule === "exact" && hit.logOnly === undefined, JSON.stringify(hit));
  assert.ok(matchEntry("東條英機", "東條英機ファン") && !matchEntry("東條英機", "東條英機ファン")?.logOnly);
  assert.equal(matchEntry("毛泽", "毛泽东粉丝")?.logOnly, true);
  assert.equal(entryMinLength(normalizeName("毛泽", true)), 2);
  assert.equal(entryMinLength(normalizeName("abc", true)), 4);
});

test("korean entries count syllables: one is too short, two inside a longer name only log", () => {
  assert.equal(entrySize(normalizeName("김", true)), 1);
  assert.equal(matchEntry("김", "김민수"), null);
  assert.equal(matchEntry("민수", "김민수")?.logOnly, true);
});
