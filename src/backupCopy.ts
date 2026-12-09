// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { renameSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { workerData } from "node:worker_threads";

// runs in a worker thread (features/backup.ts): on a big database the two vacuums take seconds,
// and on the main thread every button and command would time out meanwhile
const { source, file } = workerData as { source: string; file: string };
const tmp = `${file}.tmp`;
// a kill mid-copy leaves a half file (and maybe its journal, which sqlite would roll onto the next try)
const clean = () => {
  for (const leftover of [tmp, `${tmp}-journal`, `${tmp}-wal`, `${tmp}-shm`]) {
    rmSync(leftover, { force: true });
  }
};
clean();
try {
  // a second connection to the live database: the bot keeps writing while this one reads
  const live = new DatabaseSync(source);
  try {
    live.exec("PRAGMA busy_timeout = 5000");
    live.prepare("VACUUM INTO ?").run(tmp);
  } finally {
    live.close();
  }
  const copy = new DatabaseSync(tmp);
  try {
    // raw deleted-message text must not outlive its 7-day retention inside a backup.
    // the second vacuum wipes the freed pages, and journal_mode delete keeps it one self-contained file
    copy.exec("PRAGMA journal_mode = DELETE; DELETE FROM messages; VACUUM;");
  } finally {
    copy.close();
  }
  // only a finished copy gets the real name, so a crash can't block the day with a half file
  renameSync(tmp, file);
} catch (error) {
  // a failed copy (full disk) still holds the raw message text, so it must not stay until tomorrow
  clean();
  throw error;
}
