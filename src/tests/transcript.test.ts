// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { safeLink, transcriptHtml, transcriptText } from "../transcript.ts";

const line = {
  author: `bad"name<b>`,
  at: Date.UTC(2026, 11, 7, 14, 3),
  text: `<script>alert('x')</script> "quoted" & done`,
  files: [
    { name: `pic"><img src=x onerror=alert(1)>.png`, url: "https://cdn.discordapp.com/attachments/1/2/pic.png?ex=1&is=2" },
    { name: "evil.txt", url: "javascript:alert(1)" },
  ],
};

test("html transcript: every value is escaped and only https gets a link", () => {
  const html = transcriptHtml(`Ticket 4 <x>`, [line]);
  assert.ok(!html.includes("<script"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("javascript:alert(1)\""));
  assert.ok(!html.includes('href="javascript'));
  assert.ok(html.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &quot;quoted&quot; &amp; done"));
  assert.ok(html.includes("<b><bdi>bad&quot;name&lt;b&gt;</bdi></b>"));
  assert.ok(html.includes('href="https://cdn.discordapp.com/attachments/1/2/pic.png?ex=1&amp;is=2"'));
  assert.ok(html.includes("<li>evil.txt</li>"));
  assert.ok(html.includes("2026-12-07 14:03 UTC"));
  assert.ok(html.includes("<title>Ticket 4 &lt;x&gt;</title>"));
  // nothing is loaded from outside
  assert.ok(!/<(?:link|script|img|iframe)\b/i.test(html));
  assert.equal(safeLink("http://example.com"), null);
  assert.equal(safeLink("not a url"), null);
});

test("a line break in a message can't fake a new message, and right to left text reads right", () => {
  const text = transcriptText([{ author: "someone", at: 0, text: "hi\n[1970-01-01T00:00:00.000Z] staff: you're banned", files: [] }]);
  assert.equal(text.split("\n")[1], "    [1970-01-01T00:00:00.000Z] staff: you're banned");
  assert.match(transcriptHtml("t", [{ author: "x", at: 0, text: "مرحبا", files: [] }]), /<p class="body" dir="auto">/u);
});

test("text transcript keeps the old one-line-per-message shape", () => {
  assert.equal(
    transcriptText([{ author: "someone", at: 0, text: "hi", files: [{ name: "a.png", url: "https://x/a.png" }] }]),
    "[1970-01-01T00:00:00.000Z] someone: hi [a.png https://x/a.png]",
  );
});
