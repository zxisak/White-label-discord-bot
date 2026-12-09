// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import "./fakeGuild.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// a throwaway database, never the bot's real one
process.env.BOT_STATE_DIR = mkdtempSync(join(tmpdir(), "bot-stores-"));
const { addGulagRole, gulagRecord, saveGulagRecord } = await import("../gulagStore.ts");
const { addRaidMember, isRaidMember, raidMembers } = await import("../raidGuard.ts");
const polls = await import("../polls.ts");

const member = "111111111111111111";
const community = "444444444444444444";

test("a role the raid hold took is given back on release too, once", () => {
  saveGulagRecord({ user_id: member, roles: JSON.stringify(["1"]), reason: "x", moderator_id: null, since: 1, until: null });
  addGulagRole(member, community);
  addGulagRole(member, community);
  assert.deepEqual(JSON.parse(gulagRecord(member)?.roles ?? "[]"), ["1", community]);
  addGulagRole("222222222222222222", community); // no record, nothing happens
  assert.equal(gulagRecord("222222222222222222"), undefined);
});

test("a held member who left is still held when they come back", () => {
  const now = Date.now();
  addRaidMember(member, now);
  // listing them (raid end notice, /raid status) must not drop the row
  assert.deepEqual(raidMembers(now), [member]);
  assert.equal(isRaidMember(member, now), true);
});

test("a poll deleted while it was being sent is not opened", () => {
  const input = { format: "poll" as const, authorId: member, question: "q", answers: ["a", "b"], correct: null, explanation: null, multiple: false, hidden: false, ping: false, durationMs: 60_000 };
  const kept = polls.createDraft(input, 1);
  assert.equal(polls.markOpen(kept, "1", "2", null, 1, 2), true);
  assert.equal(polls.markOpen(kept, "1", "2", null, 1, 2), false); // already open: a second send can't open it again
  const gone = polls.createDraft(input, 1);
  polls.markDeleted(gone);
  assert.equal(polls.markOpen(gone, "1", "2", null, 1, 2), false);
});

test("a transaction that fails leaves nothing behind", async () => {
  const { inTransaction, run, getValue } = await import("../db.ts");
  assert.throws(() =>
    inTransaction(() => {
      run("INSERT INTO kv (key, value) VALUES ('tx-test', '1')");
      throw new Error("halfway");
    }),
  );
  assert.equal(getValue("tx-test"), undefined);
});
