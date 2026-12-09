// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const networkCodes = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

/** a login that failed on the network or a discord outage, worth another try. a token or intent problem isn't */
export function loginRetryable(error: unknown): boolean {
  const err = error as { code?: unknown; status?: unknown; name?: unknown; cause?: { code?: unknown } } | null;
  if (!err) return false;
  if (typeof err.status === "number") return err.status >= 500;
  return networkCodes.has(String(err.code)) || networkCodes.has(String(err.cause?.code)) || err.name === "TimeoutError" || err.name === "AbortError";
}

/** the bot token from private/discord.token or DISCORD_TOKEN. errors never show the value */
export function readToken(root: string): string {
  const file = resolve(root, "private", "discord.token");
  // a test copy on the live token would leave the live server for the test one
  if (process.env.BOT_GUILD_FILE && !process.env.DISCORD_TOKEN) {
    throw new Error("A test copy (BOT_GUILD_FILE) needs its own bot's token in DISCORD_TOKEN: private/discord.token is the live bot's.");
  }
  // || and not ??: a host panel often sets the variable to "" when the field is left empty
  const raw = process.env.DISCORD_TOKEN || (existsSync(file) ? readFileSync(file, "utf8") : "");
  const token = raw.trim().replace(/^Bot\s+/iu, "");
  if (!token) {
    // notepad likes to save it as discord.token.txt
    const hint = existsSync(`${file}.txt`) ? " There is a private/discord.token.txt: rename it to discord.token (no .txt)." : "";
    throw new Error(`No bot token: put it in private/discord.token (or the DISCORD_TOKEN variable). See SETUP.md.${hint}`);
  }
  // a second line or a stray space would end up in the login header, and node's error for that prints the header
  if (!/^[\w.-]{50,200}$/u.test(token)) {
    throw new Error("The bot token doesn't look right: it must be only the token, on one line. Copy it again from the Developer Portal (Bot tab, Reset Token).");
  }
  return token;
}

export interface GatewayInfo {
  session_start_limit?: { remaining: number; reset_after: number };
}

/** how long to wait before logging in: discord resets the token once the day's logins (about 1000) run out */
export function loginWait(gateway: GatewayInfo | undefined): number {
  const limit = gateway?.session_start_limit;
  return limit && limit.remaining < 20 ? limit.reset_after : 0;
}
