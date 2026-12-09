// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { config } from "../config.ts";
import { brief, every } from "../events.ts";
import type { Feature } from "../types.ts";

// a daily copy of the whole database (jail records with stored roles, warnings, XP, tickets) in state/backups.
// keeps the last 7 days. To restore: stop the bot, delete state/bot.sqlite-wal and state/bot.sqlite-shm,
// copy a backup over state/bot.sqlite, start the bot.
const dir = join(config.stateDir, "backups");
const keep = 7;
const named = /^bot-\d{4}-\d{2}-\d{2}\.sqlite$/u;

/** copies the live database to `file` without the raw message text (src/backupCopy.ts) */
function copyWithoutMessages(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../backupCopy.ts", import.meta.url), { workerData: { source: join(config.stateDir, "bot.sqlite"), file } });
    worker.once("error", reject);
    worker.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`backup copy stopped with code ${code}`))));
  });
}

let backupRunning: Promise<void> | undefined;
let stopped = false;

/** a stop waits for the copy in progress and starts no new one: a killed worker would leave its half file with the raw message text */
export function stopBackups(): Promise<void> | undefined {
  stopped = true;
  return backupRunning;
}

export async function backup(): Promise<void> {
  if (stopped) {
    return;
  }
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `bot-${new Date().toISOString().slice(0, 10)}.sqlite`);
  try {
    // one copy per day, made at the first run that day: a restart after damage must not replace the day's good copy.
    if (!existsSync(file)) {
      backupRunning = copyWithoutMessages(file);
      await backupRunning;
    }
  } finally {
    backupRunning = undefined;
    // also when the copy failed: a worker that died before its own clean-up leaves a half copy with the raw text
    // the sweep never throws: the copy's own error stays the one logged, and what's left goes next run
    const names = existsSync(dir) ? readdirSync(dir) : [];
    for (const old of [...names.filter((name) => named.test(name)).sort().slice(0, -keep), ...names.filter((name) => /\.sqlite\.tmp(?:-journal|-wal|-shm)?$/u.test(name))]) {
      // the antivirus can hold a file for a moment
      try {
        rmSync(join(dir, old), { force: true });
      } catch (error) {
        console.error(`Backup clean-up skipped ${old}`, brief(error));
      }
    }
  }
}

export const backupFeature: Feature = {
  register() {
    every(24 * 60 * 60 * 1000, "database backup", backup);
  },
};
