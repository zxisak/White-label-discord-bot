// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import "./fakeGuild.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { timeSpan } from "../duration.ts";

// a throwaway database, never the bot's real one
process.env.BOT_STATE_DIR = mkdtempSync(join(tmpdir(), "bot-cases-"));
const cases = await import("../cases.ts");
const { jailEntry } = await import("../gulagStore.ts");

const member = "111111111111111111";
const mod = "222222222222222222";
const bot = "333333333333333333";
const day = 24 * 60 * 60 * 1000;

test("cases: one appeal per case, only by the punished member", () => {
  const now = Date.now();
  const id = cases.addCase("warn", member, mod, "spam", null, now);
  assert.equal(cases.appealProblem(cases.getCase(id), mod, now), "This is not your case.");
  assert.equal(cases.appealProblem(cases.getCase(id), member, now), null);
  assert.equal(cases.openAppeal(id, mod, "not me", now), false);
  assert.equal(cases.openAppeal(id, member, "it was a joke", now), true);
  assert.equal(cases.openAppeal(id, member, "again", now), false);
  assert.equal(cases.appealProblem(cases.getCase(id), member, now), "You already appealed this case.");
  assert.equal(cases.getCase(id)?.appeal_text, "it was a joke");
});

test("cases: appeals close after the appeal window, notes, kicks and bans can't be appealed", () => {
  const now = Date.now();
  const old = cases.addCase("jail", member, mod, "raid", null, now - cases.appealWindowMs - day);
  assert.equal(cases.appealProblem(cases.getCase(old), member, now), `Appeals close ${timeSpan(cases.appealWindowMs)} after the case.`);
  assert.equal(cases.openAppeal(old, member, "sorry", now), false);
  const recent = cases.addCase("jail", member, mod, "raid", null, now - cases.appealWindowMs + day);
  assert.equal(cases.openAppeal(recent, member, "sorry", now), true);
  for (const kind of ["note", "kick", "ban"] as const) {
    const id = cases.addCase(kind, member, mod, "x", null, now);
    assert.equal(cases.appealProblem(cases.getCase(id), member, now), "This case can't be appealed.");
    assert.equal(cases.openAppeal(id, member, "x", now), false);
  }
});

test("cases: an appeal is decided once, never by the punished member or (unless admin) the one who made it", () => {
  const now = Date.now();
  const id = cases.addCase("timeout", member, mod, "spam", null, now);
  assert.equal(cases.openAppeal(id, member, "please", now), true);
  const open = cases.getCase(id)!;
  assert.equal(cases.decideProblem(open, member, true), "You can't decide your own appeal.");
  assert.match(cases.decideProblem(open, mod, false) ?? "", /someone else/u);
  assert.equal(cases.decideProblem(open, mod, true), null);
  assert.equal(cases.decideAppeal(id, "accepted", bot, now), true);
  assert.equal(cases.decideAppeal(id, "denied", mod, now), false);
  assert.equal(cases.getCase(id)?.appeal_status, "accepted");
  assert.equal(cases.decideProblem(cases.getCase(id)!, mod, true), "This appeal was already decided.");
  // a failed undo puts it back for another try
  cases.reopenAppeal(id, bot);
  assert.equal(cases.decideAppeal(id, "denied", mod, now), true);
});

test("cases: a member's cases come newest first, paged", () => {
  const other = "444444444444444444";
  const ids = [1, 2, 3].map((n) => cases.addCase("note", other, mod, `note ${n}`));
  assert.equal(cases.caseCount(other), 3);
  assert.deepEqual(cases.casesOf(other, 2, 0).map((row) => row.id), [ids[2], ids[1]]);
  assert.deepEqual(cases.casesOf(other, 2, 2).map((row) => row.id), [ids[0]]);
});

test("jail audit: the bot's own entry and older entries never count as the staff change", () => {
  const jail = "555555555555555555";
  const entry = (executorId: string, createdTimestamp: number, key = "$remove") => ({
    targetId: member,
    executorId,
    createdTimestamp,
    changes: [{ key, new: [{ id: jail }] }],
  });
  const now = Date.now();
  // newest first, like discord sends them
  const entries = [entry(bot, now), entry(mod, now - 60_000)];
  assert.equal(jailEntry(entries, member, jail, false, bot, now - 10_000), undefined);
  assert.equal(jailEntry(entries, member, jail, false, bot, 0)?.executorId, mod);
  assert.equal(jailEntry([entry(mod, now)], member, jail, true, bot, now - 10_000), undefined);
  assert.equal(jailEntry([entry(mod, now, "$add")], member, jail, true, bot, now - 10_000)?.executorId, mod);
});

test("cases: an appeal only lifts the timeout its own case gave", () => {
  const until = Date.now() + 60_000;
  assert.equal(cases.sameTimeout(until, until + 800), true);
  assert.equal(cases.sameTimeout(until, until + 3_600_000), false);
  assert.equal(cases.sameTimeout(null, until), false);
  assert.equal(cases.sameTimeout(until, null), false);
});

test("cases: a new reason reaches the linked warning too", async () => {
  const { one, run } = await import("../db.ts");
  const warningId = run("INSERT INTO warnings (user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?)", member, mod, "old", Date.now());
  const id = cases.addCase("warn", member, mod, "old", warningId);
  cases.setCaseReason(id, "new", "999999999999999999");
  assert.equal(one<{ reason: string }>("SELECT reason FROM warnings WHERE id = ?", warningId)?.reason, "new");
  // the bot's own warning keeps its text, the spam ladder counts it by that
  const botWarning = run("INSERT INTO warnings (user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?)", member, "999999999999999999", "spam", Date.now());
  cases.setCaseReason(cases.addCase("warn", member, "999999999999999999", "spam", botWarning), "new", "999999999999999999");
  assert.equal(one<{ reason: string }>("SELECT reason FROM warnings WHERE id = ?", botWarning)?.reason, "spam");
});

test("undo rank rule: a case by a higher rank needs that rank or an Admin, the bot's own never count", async () => {
  const { madeByHigherRank } = await import("../features/gulag.ts");
  const position = new Map([[mod, 5], ["666666666666666666", 1]]);
  const flaky = "555555555555555555";
  const fake = (id: string, rank: number) =>
    ({
      id,
      client: { user: { id: bot } },
      guild: {
        ownerId: "999999999999999999",
        members: {
          // 10007 = unknown member: gone. anything else (discord down) must not count as gone
          fetch: async (who: string) =>
            position.has(who) ? fake(who, position.get(who)!) : Promise.reject(Object.assign(new Error("x"), { code: who === flaky ? 0 : 10007 })),
        },
      },
      permissions: { has: () => false },
      roles: { cache: { has: () => false }, highest: { comparePositionTo: (other: { rank: number }) => rank - other.rank, rank } },
    }) as unknown as import("discord.js").GuildMember;
  const actor = fake("777777777777777777", 3);
  assert.equal(await madeByHigherRank(actor, mod), true);
  assert.equal(await madeByHigherRank(actor, "666666666666666666"), false);
  assert.equal(await madeByHigherRank(actor, bot), false);
  assert.equal(await madeByHigherRank(actor, "888888888888888888"), false);
  assert.equal(await madeByHigherRank(actor, null), false);
  await assert.rejects(madeByHigherRank(actor, flaky)); // a failed lookup refuses instead of letting it through
});

test("deny has the same rank rule as accept: a Moderator can't close an appeal of an Admin's case", async () => {
  const { casesFeature } = await import("../features/cases.ts");
  const { roles } = await import("../guild.ts");
  const admin = "444444444444444444";
  const now = Date.now();
  const id = cases.addCase("warn", member, admin, "spam", null, now);
  cases.openAppeal(id, member, "it was a joke", now);
  const moderator = {
    id: mod,
    user: { tag: "mod" },
    client: { user: { id: bot } },
    guild: { ownerId: "999999999999999999" },
    permissions: { has: () => false },
    roles: { cache: new Map([[roles.moderator, {}]]) },
  };
  const { channels, optionalIds } = await import("../guild.ts");
  const pressIn = (channelId: string) =>
    ({ isButton: () => true, inCachedGuild: () => true, channelId, member: moderator, client: moderator.client, deferUpdate: async () => undefined }) as never;
  const handler = casesFeature.components?.find((entry) => entry.prefix === "appeal");
  await assert.rejects(handler!.execute(pressIn(optionalIds.appealsChannel || channels.modChat), ["deny", String(id)]), /Only Admin and up/u);
  // the card gets rewritten, so a button forged onto some other message is refused
  await assert.rejects(handler!.execute(pressIn("123456789012345678"), ["deny", String(id)]), /appeal card/u);
  assert.equal(cases.getCase(id)?.appeal_status, "open");
});

test("releasing someone who left still logs the roles they had", async () => {
  const { release } = await import("../features/gulag.ts");
  const { gulagRecord, saveGulagRecord } = await import("../gulagStore.ts");
  const gone = "123123123123123123";
  saveGulagRecord({ user_id: gone, roles: JSON.stringify(["700000000000000001", "700000000000000002"]), reason: "x", moderator_id: null, since: 1, until: null });
  const logs: string[] = [];
  const client = {
    channels: { fetch: async () => ({ isSendable: () => true, send: async (payload: { components: { toJSON(): unknown }[] }) => (logs.push(JSON.stringify(payload.components.map((c) => c.toJSON()))), { id: "1" }) }) },
  } as never;
  // 10007 = unknown member: they left
  const guild = { members: { fetch: async () => Promise.reject(Object.assign(new Error("x"), { code: 10007 })) } } as never;
  await release(client, guild, gone, mod, "time is up");
  assert.equal(gulagRecord(gone), undefined);
  assert.match(logs.join(""), /<@&700000000000000001>, <@&700000000000000002>/u);
});

test("a reason with a code fence can't open the member's appeal text", async () => {
  const { caseText } = await import("../features/cases.ts");
  const text = caseText({
    id: 1, kind: "warn", user_id: "100000000000000001", moderator_id: null, reason: "bot said ``` here", created_at: 0, until: null,
    warning_id: null, appeal_text: "# hi [proof](https://evil.example)", appeal_status: "pending",
  } as never);
  // the only fences left are the appeal's own pair
  assert.equal(text.split("```").length, 3, text);
});
