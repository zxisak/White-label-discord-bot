// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import { age, isDiscordCdn, isImage, isSnowflake, parseStoredFiles } from "../logCards.ts";

test("old and new stored file lists both parse", () => {
  const old = parseStoredFiles(JSON.stringify(["my pic.png https://cdn.discordapp.com/attachments/1/2/my_pic.png"]));
  assert.deepEqual(old, [{ name: "my pic.png", url: "https://cdn.discordapp.com/attachments/1/2/my_pic.png", type: "", size: 0 }]);
  const now = parseStoredFiles(JSON.stringify([{ name: "a.txt", url: "https://cdn.discordapp.com/x", type: "text/plain", size: 5 }]));
  assert.equal(now[0]?.type, "text/plain");
  assert.deepEqual(parseStoredFiles("not json"), []);
  assert.deepEqual(parseStoredFiles("{}"), []);
});

test("images are spotted by type or name", () => {
  assert.equal(isImage({ name: "x.bin", url: "", type: "image/webp", size: 1 }), true);
  assert.equal(isImage({ name: "photo.JPG", url: "", type: "", size: 1 }), true);
  assert.equal(isImage({ name: "notes.txt", url: "", type: "text/plain", size: 1 }), false);
  assert.equal(isImage({ name: "logo.svg", url: "", type: "image/svg+xml", size: 1 }), false);
});

test("only discord's own file hosts are fetched", () => {
  assert.equal(isDiscordCdn("https://cdn.discordapp.com/attachments/1/2/a.png?ex=1"), true);
  assert.equal(isDiscordCdn("https://media.discordapp.net/attachments/1/2/a.png"), true);
  assert.equal(isDiscordCdn("http://cdn.discordapp.com/a.png"), false);
  assert.equal(isDiscordCdn("https://cdn.discordapp.com.evil.example/a.png"), false);
  assert.equal(isDiscordCdn("https://127.0.0.1/a.png"), false);
  assert.equal(isDiscordCdn("nonsense"), false);
});

test("account age reads like a person would say it", () => {
  const day = 86_400_000;
  const start = Date.UTC(2020, 5, 10);
  assert.equal(age(start, Date.UTC(2026, 11, 7)), "6 years, 5 months, 27 days");
  assert.equal(age(start, start + 3 * day), "3 days");
  assert.equal(age(start, start), "0 days");
  assert.equal(age(start, start - day), "0 days");
  assert.equal(age(Date.UTC(2026, 0, 31), Date.UTC(2026, 2, 1)), "1 month, 1 day");
  assert.equal(age(Date.UTC(2025, 11, 7), Date.UTC(2026, 11, 7)), "1 year");
});

test("snowflakes are only digits of the right length", () => {
  assert.equal(isSnowflake("123456789012345678"), true);
  assert.equal(isSnowflake("123"), false);
  assert.equal(isSnowflake("12345678901234567a"), false);
  assert.equal(isSnowflake(undefined), false);
});

test("a deleted or edited message is quoted line by line, nothing in it renders", async () => {
  const { quoted } = await import("../features/modLog.ts");
  assert.equal(quoted(">>> x\n# h\n-# s\n[x](u)", 1800), String.raw`> >>> x
> \# h
> \-# s
> \[x](u)`);
  assert.equal(quoted("  ", 1800), "*(no text)*");
  // a cut never leaves a lone backslash that would eat the dots
  assert.doesNotMatch(quoted("[".repeat(3000), 1800), /[^\\]\\\.\.\.$/u);
});
