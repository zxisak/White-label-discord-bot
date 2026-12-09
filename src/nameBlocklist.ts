// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { all, getValue, one, run, setValue } from "./db.ts";
import { entryMinLength, entrySize, matchEntry, normalizeName, type NameMatch } from "./nameMatch.ts";

const seedEntries = ["Osama bin Laden", "Adolf Hitler", "Heinrich Himmler", "Anders Breivik"];
const seededKey = "name_blocklist_seeded";
const scatteredKey = "name_blocklist_scattered_enforce";

interface BlocklistHit extends NameMatch {
  entry: string;
  name: string;
}

export function seedBlocklist(): void {
  if (getValue(seededKey) !== undefined) {
    return;
  }
  for (const entry of seedEntries) {
    addEntry(entry, "seed");
  }
  setValue(seededKey, "1");
}

export function blocklistEntries(): string[] {
  return all<{ entry: string }>("SELECT entry FROM name_blocklist ORDER BY entry COLLATE NOCASE").map((row) => row.entry);
}

export function addEntry(entry: string, by: string): boolean {
  const clean = entry.trim();
  const normalized = normalizeName(clean, true);
  if (entrySize(normalized) < entryMinLength(normalized)) {
    return false;
  }
  const exists = one("SELECT entry FROM name_blocklist WHERE entry = ? COLLATE NOCASE", clean) !== undefined;
  if (!exists) {
    run("INSERT INTO name_blocklist (entry, added_by, added_at) VALUES (?, ?, ?)", clean, by, Date.now());
  }
  return !exists;
}

export function removeEntry(entry: string): boolean {
  const before = blocklistEntries().length;
  run("DELETE FROM name_blocklist WHERE entry = ? COLLATE NOCASE", entry.trim());
  return blocklistEntries().length < before;
}

export function isAllowed(userId: string): boolean {
  return one("SELECT user_id FROM name_blocklist_allow WHERE user_id = ?", userId) !== undefined;
}

export function allowMember(userId: string, by: string): void {
  run("INSERT OR REPLACE INTO name_blocklist_allow (user_id, added_by, added_at) VALUES (?, ?, ?)", userId, by, Date.now());
}

export function scatteredEnforced(): boolean {
  return getValue(scatteredKey) === "1";
}

export function setScatteredEnforced(on: boolean): void {
  setValue(scatteredKey, on ? "1" : "0");
}

/** scattered hits only log until /namelist scattered turns them on, close spelling (edit) hits always only log */
export function logsOnly(hit: NameMatch): boolean {
  return hit.rule === "scattered" ? !scatteredEnforced() : hit.rule === "edit" || hit.logOnly === true;
}

export function findHit(names: string[]): BlocklistHit | null {
  const entries = blocklistEntries();
  let best: BlocklistHit | null = null;
  // a hit that only logs ranks below every one that acts, so it cant hide it
  const rank = (match: NameMatch): number => ({ exact: 0, edit: 1, scattered: 2 })[match.rule] + (logsOnly(match) ? 10 : 0);
  for (const name of names) {
    for (const entry of entries) {
      const match = matchEntry(entry, name);
      if (match && (best === null || rank(match) < rank(best))) {
        best = { ...match, entry, name };
      }
    }
  }
  return best;
}
