// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("forget removes one member's rows, keeps others and, unless asked, the moderation history", async () => {
  const { run, one, setValue, getValue } = await import("../db.ts");
  const { forgetMember } = await import("../forget.ts");
  // the tables come from the features that own them
  await import("../features/index.ts");
  const gone = "111111111111111111";
  const stays = "222222222222222222";
  for (const id of [gone, stays]) {
    run("INSERT INTO levels (user_id, text_xp, voice_xp, last_text_at, last_reaction_at) VALUES (?, 10, 0, 0, 0)", id);
    run("INSERT INTO warnings (user_id, moderator_id, reason, created_at) VALUES (?, '333333333333333333', 'spam', 0)", id);
  }
  setValue(`newsdm:${gone}`, "1");
  setValue("trial-review:7", JSON.stringify({ at: 0, userId: gone, job: "mod", ping: null }));
  setValue("trial-review:8", JSON.stringify({ at: 0, userId: stays, job: "mod", ping: null }));
  run("INSERT INTO invite_joins (user_id, code, inviter_id, joined_at) VALUES (?, 'abc', ?, 0)", stays, gone);
  const counts = forgetMember(gone, false);
  assert.equal(getValue("trial-review:7"), undefined);
  assert.ok(getValue("trial-review:8"));
  assert.equal(one<{ inviter_id: string | null }>("SELECT inviter_id FROM invite_joins WHERE user_id = ?", stays)?.inviter_id, null);
  assert.equal(counts.levels, 1);
  assert.equal(counts.kv, 2);
  assert.equal(getValue(`newsdm:${gone}`), undefined);
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM warnings WHERE user_id = ?", gone)?.n, 1);
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM levels WHERE user_id = ?", stays)?.n, 1);
  assert.equal(forgetMember(gone, true).warnings, 1);
  assert.throws(() => forgetMember("1 OR 1=1", true));
});

test("forget keeps the counted days, so the daily count doesn't jump back, but drops who counted them", async () => {
  const { run, one } = await import("../db.ts");
  const { forgetMember } = await import("../forget.ts");
  await import("../features/index.ts");
  const gone = "777777777777777777";
  run("INSERT INTO daily_count (day, day_key, user_id, message_id, at) VALUES (901, '2026-1-1', ?, '888888888888888888', 0)", gone);
  assert.equal(forgetMember(gone, false).daily_count, 1);
  assert.deepEqual({ ...one<{ user_id: string; message_id: string }>("SELECT user_id, message_id FROM daily_count WHERE day = 901") }, { user_id: "0", message_id: "0" });
});

test("a forgotten member's starboard reposts come down before their rows go", async () => {
  const { run, one } = await import("../db.ts");
  const { unstarAuthor } = await import("../features/fun.ts");
  const gone = "444444444444444444";
  run("INSERT INTO starboard (message_id, star_message_id, author_id) VALUES ('555555555555555555', '666666666666666666', ?)", gone);
  const deleted: string[] = [];
  const board = { isTextBased: () => true, messages: { delete: async (id: string) => void deleted.push(id) } };
  await unstarAuthor({ channels: { fetch: async () => board } } as never, gone);
  assert.deepEqual(deleted, ["666666666666666666"]);
  assert.equal(one("SELECT 1 FROM starboard WHERE author_id = ?", gone), undefined);
});

// a new table that names members must go in src/forget.ts, or /forget quietly leaves its rows behind
test("every table is covered by /forget or listed as holding no member's data", async () => {
  const { all } = await import("../db.ts");
  await import("../features/index.ts");
  const forgetCode = readFileSync(new URL("../forget.ts", import.meta.url), "utf8");
  // the bot's own posts and settings, or only staff ids (invite labels and the name list are staff commands)
  const noMemberData = new Set(["cards", "event_posts", "invite_labels", "log_posts", "name_blocklist", "replies"]);
  const missed = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((row) => row.name)
    .filter((name) => !noMemberData.has(name) && ![`"${name}"`, `FROM ${name} `, `UPDATE ${name} `].some((use) => forgetCode.includes(use)));
  assert.deepEqual(missed, []);
});

test("forget takes a member out of a closed trivia's fastest answers, the others stay", async () => {
  const { run, one } = await import("../db.ts");
  const { forgetMember } = await import("../forget.ts");
  await import("../features/index.ts");
  const gone = "121212121212121212";
  const stays = "343434343434343434";
  const results = { counts: [2, 0], voters: 2, reveal: { correctVoters: 2, fastest: [gone, stays] } };
  run(
    "INSERT INTO polls (format, status, author_id, question, answers, duration_ms, results, created_at) VALUES ('trivia', 'closed', '1', 'q', '[]', 0, ?, 0)",
    JSON.stringify(results),
  );
  assert.equal(forgetMember(gone, false).polls, 1);
  const kept = JSON.parse(one<{ results: string }>("SELECT results FROM polls ORDER BY id DESC LIMIT 1")?.results ?? "{}") as typeof results;
  assert.deepEqual(kept.reveal.fastest, [stays]);
  assert.equal(kept.voters, 2);
});

test("/forget refuses a member still held by the raid guard after the hold window, and goes ahead once they left", async () => {
  const { run, one } = await import("../db.ts");
  const { forgetFeature } = await import("../features/forget.ts");
  const owner = "311111111111111111";
  const held = "322222222222222222";
  run("INSERT OR REPLACE INTO raid_members (user_id, joined_at) VALUES (?, 0)", held);
  const press = (fetch: () => Promise<unknown>) =>
    forgetFeature.chatCommands![0]!.execute({
      inCachedGuild: () => true,
      member: { id: owner, guild: { ownerId: owner, members: { fetch } }, permissions: { has: () => true }, roles: { cache: new Map() } },
      client: { channels: { fetch: async () => null } },
      options: { getString: () => held, getBoolean: () => false },
      deferReply: async () => undefined,
      editReply: async () => undefined,
    } as never);
  await assert.rejects(press(async () => ({ id: held })), /held back by the raid guard/u);
  assert.ok(one("SELECT 1 FROM raid_members WHERE user_id = ?", held));
  await press(async () => Promise.reject(Object.assign(new Error("Unknown Member"), { code: 10007 })));
  assert.equal(one("SELECT 1 FROM raid_members WHERE user_id = ?", held), undefined);
});
