// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { config } from "../config.ts";
import { one, run, setValue } from "../db.ts";
import { backup, stopBackups } from "../features/backup.ts";

test("the backup keeps the data but no message text, and leaves no half files", async () => {
  for (let i = 0; i < 20; i++) {
    run("INSERT INTO messages VALUES (?, 'c', 'a', ?, '[]', ?)", String(i), `SECRETTEXT${i}`, Date.now());
  }
  setValue("kept", "yes");
  const dir = join(config.stateDir, "backups");
  await backup();
  // a copy cut off by a crash, from another day
  writeFileSync(join(dir, "bot-2000-01-01.sqlite.tmp"), "half");
  await backup();
  const files = readdirSync(dir);
  assert.equal(files.length, 1, files.join(", "));
  assert.match(files[0] ?? "", /^bot-\d{4}-\d{2}-\d{2}\.sqlite$/u);
  const file = join(dir, files[0] ?? "");
  assert.equal(readFileSync(file).includes(Buffer.from("SECRETTEXT")), false);
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual({ ...copy.prepare("SELECT count(*) AS n FROM messages").get() }, { n: 0 });
    assert.deepEqual({ ...copy.prepare("SELECT value FROM kv WHERE key = 'kept'").get() }, { value: "yes" });
  } finally {
    copy.close();
  }
  // the live database keeps its messages
  assert.equal(one<{ n: number }>("SELECT count(*) AS n FROM messages")?.n, 20);
});

test("a stop during a copy waits for it, so no half file is left", async () => {
  const dir = join(config.stateDir, "backups");
  for (const name of readdirSync(dir)) rmSync(join(dir, name));
  const running = backup();
  await stopBackups();
  await running;
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0] ?? "", /^bot-\d{4}-\d{2}-\d{2}\.sqlite$/u);
});

test("after a stop no new backup starts, so the exit can't cut one off", async () => {
  const dir = join(config.stateDir, "backups");
  for (const name of readdirSync(dir)) rmSync(join(dir, name));
  await stopBackups();
  await backup();
  assert.deepEqual(readdirSync(dir), []);
});
