// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { closeCut, truncate } from "../truncate.ts";

test("truncate never leaves half an emoji", () => {
  assert.equal(truncate("short", 10), "short");
  assert.equal(truncate("abcdefghijk", 10), "abcdefg...");
  // the cut lands between the two halves of 😀
  const cut = truncate("abcdef😀xyz", 10);
  assert.equal(cut, "abcdef...");
  assert.ok(cut.length <= 10);
  assert.equal(cut.isWellFormed(), true);
  assert.equal(truncate("abcde😀xyzw", 10), "abcde😀...");
});

test("a cut never ends on half an escape", () => {
  // "a\_b\_c" escaped, cut so the last kept character is the backslash
  assert.equal(truncate("abcd\\_efgh", 8), "abcd...");
  assert.equal(truncate("abc\\\\efgh", 8), "abc\\\\...");
});

test("a cut spoiler is closed again", () => {
  assert.equal(closeCut("||secret ending..."), "||secret ending...||");
  assert.equal(closeCut("||done|| ok"), "||done|| ok");
  // a || inside code is just text
  assert.equal(closeCut("use `a||b` for or. ||the killer is"), "use `a||b` for or. ||the killer is||");
  assert.equal(closeCut("```\na || b\n```"), "```\na || b\n```");
});

test("a cut code block is closed again", () => {
  assert.equal(closeCut("```js\nlet a"), "```js\nlet a\n```");
});
