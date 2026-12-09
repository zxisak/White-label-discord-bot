// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// import this first: guild.ts reads its file on load, so tests get the example ids and never the real guild.json
const template = readFileSync(new URL("../../guild.example.json", import.meta.url), "utf8");

/** the example with a different fake id in every spot (guild.ts refuses one id used for everything) */
export function exampleGuild(): Record<string, any> {
  let next = 100_000_000_000_000_000n;
  const guild = JSON.parse(template.replaceAll(/PASTE_[A-Z]+_ID/gu, () => String((next += 1n))));
  // the pii tests use german and north american numbers
  guild.timeZone = "Europe/Berlin";
  guild.phoneRegion = "DE";
  // the join test presses the news-only button, which is off by default
  guild.newsOnlyDm = true;
  return guild;
}

/** writes a test guild.json and a temp state folder. call it before anything imports guild.ts */
export function useGuild(guild: Record<string, unknown> = exampleGuild()): string {
  const dir = mkdtempSync(join(tmpdir(), "bot-test-"));
  writeFileSync(join(dir, "guild.json"), JSON.stringify(guild));
  mkdirSync(join(dir, "state"));
  process.env.BOT_GUILD_FILE = join(dir, "guild.json");
  process.env.BOT_STATE_DIR = join(dir, "state");
  return dir;
}

useGuild();
// a fake token in the right shape so config.ts loads; tests never log in
process.env.DISCORD_TOKEN = `test.${"x".repeat(60)}`;
