// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { config } from "./config.ts";

mkdirSync(config.stateDir, { recursive: true });

const db = new DatabaseSync(join(config.stateDir, "bot.sqlite"));

// busy_timeout: the backup worker opens this file too, and a lock held for a moment must wait, not fail a write.
// synchronous normal: every write waited for the disk on the main thread; with wal a power cut can only lose the
// last few writes, never break the file
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA secure_delete = ON;
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    content TEXT NOT NULL,
    attachments TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_created_at ON messages (created_at);
  CREATE TABLE IF NOT EXISTS gulag (
    user_id TEXT PRIMARY KEY,
    roles TEXT NOT NULL,
    reason TEXT NOT NULL,
    moderator_id TEXT,
    since INTEGER NOT NULL,
    until INTEGER
  );
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    position TEXT NOT NULL,
    answers TEXT NOT NULL,
    status TEXT NOT NULL,
    message_id TEXT,
    created_at INTEGER NOT NULL,
    decided_by TEXT,
    decided_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cards (
    key TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    thread_id TEXT,
    kind TEXT NOT NULL,
    subject TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    closed_by TEXT,
    closed_at INTEGER,
    claimed_by TEXT
  );
  CREATE TABLE IF NOT EXISTS warnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    moderator_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    removed_by TEXT,
    removed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS warnings_user ON warnings (user_id);
  CREATE TABLE IF NOT EXISTS invite_labels (
    code TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS invite_joins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    code TEXT,
    inviter_id TEXT,
    joined_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS polls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    format TEXT NOT NULL,
    status TEXT NOT NULL,
    author_id TEXT NOT NULL,
    question TEXT NOT NULL,
    answers TEXT NOT NULL,
    correct INTEGER,
    explanation TEXT,
    multiple INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    ping INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL,
    image TEXT,
    channel_id TEXT,
    message_id TEXT,
    thread_id TEXT,
    scheduled_at INTEGER,
    opened_at INTEGER,
    closes_at INTEGER,
    closed_at INTEGER,
    archived_at INTEGER,
    results TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS polls_status ON polls (status);
  CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    answer INTEGER NOT NULL,
    voted_at INTEGER NOT NULL,
    PRIMARY KEY (poll_id, user_id, answer)
  );
  CREATE TABLE IF NOT EXISTS trivia_points (
    poll_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    points INTEGER NOT NULL,
    earned_at INTEGER NOT NULL,
    PRIMARY KEY (poll_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS welcome_messages (
    user_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS welcome_messages_user ON welcome_messages (user_id);
  CREATE TABLE IF NOT EXISTS member_joins (
    user_id TEXT NOT NULL,
    joined_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS member_joins_user ON member_joins (user_id);
  CREATE TABLE IF NOT EXISTS name_blocklist (
    entry TEXT PRIMARY KEY,
    added_by TEXT NOT NULL,
    added_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS doxx_cases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    message_ids TEXT NOT NULL,
    kinds TEXT NOT NULL,
    signal TEXT NOT NULL,
    reveal REAL,
    threat REAL,
    masked TEXT NOT NULL,
    action TEXT NOT NULL,
    standing INTEGER NOT NULL,
    timed_out INTEGER NOT NULL,
    card_id TEXT,
    decision TEXT,
    decided_by TEXT,
    decided_at INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS raid_members (
    user_id TEXT PRIMARY KEY,
    joined_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS name_blocklist_allow (
    user_id TEXT PRIMARY KEY,
    added_by TEXT NOT NULL,
    added_at INTEGER NOT NULL
  );
`);

// columns added after the first release: CREATE TABLE IF NOT EXISTS does not add them to existing databases.
if (!db.prepare("SELECT 1 FROM pragma_table_info('tickets') WHERE name = 'claimed_by'").get()) {
  db.exec("ALTER TABLE tickets ADD COLUMN claimed_by TEXT");
}
// every logged message looks its channel up here
db.exec("CREATE INDEX IF NOT EXISTS tickets_thread ON tickets (thread_id)");
db.exec("CREATE INDEX IF NOT EXISTS tickets_user ON tickets (user_id, status)");

/** closing checkpoints the wal, a leftover -wal file would replay over a restored backup */
export function closeDb(): void {
  if (db.isOpen) {
    db.close();
  }
}

/** all or nothing: a crash halfway leaves none of the writes */
export function inTransaction<T>(work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// every query is a fixed template, so a statement is made once and reused: a member's message runs several.
// the cap only guards against a template built from data
const statements = new Map<string, StatementSync>();
function prepared(sql: string): StatementSync {
  let statement = statements.get(sql);
  if (!statement) {
    if (statements.size >= 500) statements.clear();
    statement = db.prepare(sql);
    statements.set(sql, statement);
  }
  return statement;
}

export function run(sql: string, ...params: SQLInputValue[]): number {
  return Number(prepared(sql).run(...params).lastInsertRowid);
}

/** how many rows the statement touched (run() gives the last rowid, which an ignored insert leaves as is) */
export function changes(sql: string, ...params: SQLInputValue[]): number {
  return Number(prepared(sql).run(...params).changes);
}

export function one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return prepared(sql).get(...params) as T | undefined;
}

export function all<T>(sql: string, ...params: SQLInputValue[]): T[] {
  return prepared(sql).all(...params) as T[];
}

export function getValue(key: string): string | undefined {
  return one<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)?.value;
}

export function setValue(key: string, value: string): void {
  run("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, value);
}
