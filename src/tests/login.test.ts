// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loginRetryable, loginWait } from "../login.ts";

test("a login is tried again after a network drop or a discord outage, never after a wrong token", () => {
  assert.equal(loginRetryable(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })), true);
  assert.equal(loginRetryable(Object.assign(new Error("x"), { code: "ECONNRESET" })), true);
  assert.equal(loginRetryable({ status: 503 }), true);
  assert.equal(loginRetryable({ status: 401 }), false);
  assert.equal(loginRetryable(Object.assign(new Error("An invalid token was provided."), { code: "TokenInvalid" })), false);
  assert.equal(loginRetryable(null), false);
});
import { readToken } from "../login.ts";

const good = `abc.${"x".repeat(60)}`;
function folder(file?: string, name = "discord.token"): string {
  const root = mkdtempSync(join(tmpdir(), "bot-login-"));
  mkdirSync(join(root, "private"));
  if (file !== undefined) writeFileSync(join(root, "private", name), file);
  return root;
}

test("the token file wins over an empty variable, a Bot prefix and a newline are fine", () => {
  const saved = process.env.DISCORD_TOKEN;
  try {
    process.env.DISCORD_TOKEN = "";
    assert.equal(readToken(folder(`Bot ${good}\r\n`)), good);
  } finally {
    if (saved === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = saved;
  }
});

test("a broken token is refused without being shown, a .txt file gets a hint", () => {
  const saved = process.env.DISCORD_TOKEN;
  try {
    delete process.env.DISCORD_TOKEN;
    const secret = `${good}\nsecond line`;
    assert.throws(() => readToken(folder(secret)), (error: Error) => !error.message.includes("x".repeat(20)) && /one line/u.test(error.message));
    assert.throws(() => readToken(folder(good, "discord.token.txt")), /rename it to discord\.token/u);
  } finally {
    if (saved === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = saved;
  }
});

test("a test copy without its own token is refused, the live token file is never read for it", () => {
  const saved = [process.env.DISCORD_TOKEN, process.env.BOT_GUILD_FILE];
  try {
    delete process.env.DISCORD_TOKEN;
    process.env.BOT_GUILD_FILE = "guild.test.json";
    assert.throws(() => readToken(folder(good)), /needs its own bot's token/u);
  } finally {
    if (saved[0] === undefined) delete process.env.DISCORD_TOKEN;
    else process.env.DISCORD_TOKEN = saved[0];
    if (saved[1] === undefined) delete process.env.BOT_GUILD_FILE;
    else process.env.BOT_GUILD_FILE = saved[1];
  }
});

test("with only a few logins left the start waits until they reset", () => {
  assert.equal(loginWait({ session_start_limit: { remaining: 5, reset_after: 60_000 } }), 60_000);
  assert.equal(loginWait({ session_start_limit: { remaining: 900, reset_after: 60_000 } }), 0);
  assert.equal(loginWait(undefined), 0);
});
