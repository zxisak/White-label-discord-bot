// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { root } from "./config.ts";
import { changes, getValue, setValue } from "./db.ts";

/**
 * everything an add-on in addons/ may use, next to discord.js. ADDONS.md has the rules.
 * add to this file instead of letting add-ons import the rest of src/: then a bot update can't break them
 */
export type { Feature } from "./types.ts";
export { UserError } from "./types.ts";
export { accents, card, cardFlags, cardText, divider, text, timestamp, truncate } from "./cards.ts";
export { theme } from "./theme.ts";
export { channels, isOn, roles } from "./guild.ts";
export { actingMember, isAdmin, isOwner, isStaff, onTeam, requireAdmin } from "./permissions.ts";
export { brief, every, listen } from "./events.ts";
export { parseDuration } from "./duration.ts";

const nameOk = (name: string): boolean => /^[a-z\d-]{1,32}$/u.test(name);

/**
 * saved data for one add-on, kept across restarts and backups. put a member's id last in the key, after a colon ("wins:<id>"),
 * then /forget deletes it with the rest of their data
 */
export function store(addon: string) {
  if (!nameOk(addon)) throw new Error(`store("${addon}"): use a-z, 0-9 and -, up to 32`);
  const prefix = `addon:${addon}:`;
  return {
    get<T>(key: string): T | undefined {
      const value = getValue(prefix + key);
      return value === undefined ? undefined : (JSON.parse(value) as T);
    },
    set(key: string, value: unknown): void {
      setValue(prefix + key, JSON.stringify(value));
    },
    delete(key: string): void {
      changes("DELETE FROM kv WHERE key = ?", prefix + key);
    },
  };
}

/** an api key for an add-on, from private/addons/<name>.txt (never in the code). "" when the file isn't there */
export function secret(name: string): string {
  if (!nameOk(name)) throw new Error(`secret("${name}"): use a-z, 0-9 and -, up to 32`);
  const file = resolve(root, "private", "addons", `${name}.txt`);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}
