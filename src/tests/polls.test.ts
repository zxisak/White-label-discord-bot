// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import "./fakeGuild.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Poll } from "../polls.ts";

const polls = await import("../polls.ts");
const { UserError } = await import("../types.ts");

const author = "111111111111111111";
const voter = "222222222222222222";

function openPoll(format: "poll" | "trivia", multiple = false): Poll {
  const id = polls.createDraft(
    { format, authorId: author, question: "q", answers: ["a", "b", "c"], correct: format === "trivia" ? 1 : null, explanation: null, multiple, hidden: false, ping: false, durationMs: 60_000 },
    1,
  );
  polls.markOpen(id, "1", "2", null, Date.now(), Date.now() + 60_000);
  return polls.pollById(id)!;
}

test("parseAnswers: one per line, trivia needs exactly one *", () => {
  assert.deepEqual(polls.parseAnswers(" yes \n\n no ", "poll"), { answers: ["yes", "no"], correct: null });
  assert.deepEqual(polls.parseAnswers("cat\n* dog\nfish", "trivia"), { answers: ["cat", "dog", "fish"], correct: 1 });
  assert.deepEqual(polls.parseAnswers("", "qotd"), { answers: [], correct: null });
  assert.throws(() => polls.parseAnswers("*cat\n*dog", "trivia"), UserError);
  assert.throws(() => polls.parseAnswers("cat\ndog", "trivia"), UserError);
  assert.throws(() => polls.parseAnswers("only one", "poll"), UserError);
  assert.throws(() => polls.parseAnswers("Yes\nyes", "poll"), UserError);
  assert.throws(() => polls.parseAnswers(Array.from({ length: 11 }, (_, i) => `a${i}`).join("\n"), "poll"), UserError);
  assert.throws(() => polls.parseAnswers(`ok\n${"x".repeat(81)}`, "poll"), UserError);
});

test("castVote: one answer, a second press moves it, multiple toggles", () => {
  const single = openPoll("poll");
  assert.deepEqual(polls.castVote(single, voter, 0, Date.now()), [0]);
  assert.deepEqual(polls.castVote(single, voter, 0, Date.now()), [0]); // a double press is still one vote
  assert.deepEqual(polls.castVote(single, voter, 2, Date.now()), [2]);
  assert.equal(polls.tally(single).voters, 1);
  const multi = openPoll("poll", true);
  assert.deepEqual(polls.castVote(multi, voter, 0, Date.now()), [0]);
  assert.deepEqual(polls.castVote(multi, voter, 1, Date.now()), [0, 1]);
  assert.deepEqual(polls.castVote(multi, voter, 0, Date.now()), [1]);
});

test("castVote: no votes after the close, and the trivia writer can't answer", () => {
  const poll = openPoll("poll");
  assert.throws(() => polls.castVote(poll, voter, 0, Date.now() + 61_000), /closed/u); // time is up, the tick didn't run yet
  assert.equal(polls.markClosed(poll.id, Date.now(), { counts: [0, 0, 0], voters: 0 }), true);
  assert.throws(() => polls.castVote(polls.pollById(poll.id)!, voter, 0, Date.now()), /closed/u);
  const trivia = openPoll("trivia");
  assert.throws(() => polls.castVote(trivia, author, 1, Date.now()), UserError);
  assert.deepEqual(polls.castVote(trivia, voter, 1, Date.now()), [1]);
});

test("an edit that lands after the post changes nothing, and whoever edited a trivia question can't answer it", () => {
  const trivia = openPoll("trivia");
  const input = { format: "trivia" as const, authorId: author, question: "changed", answers: ["a", "b"], correct: 0, explanation: null, multiple: false, hidden: false, ping: false, durationMs: 60_000 };
  assert.equal(polls.updateDraft(trivia.id, input), false);
  assert.equal(polls.pollById(trivia.id)?.question, "q");
  const editor = "333333333333333333";
  polls.markSeen(trivia.id, editor);
  assert.throws(() => polls.castVote(polls.pollById(trivia.id)!, editor, 1, Date.now()), /edited/u);
});

test("markClosed: a poll deleted mid-tick stays deleted", () => {
  const poll = openPoll("poll");
  polls.markDeleted(poll.id);
  assert.equal(polls.markClosed(poll.id, Date.now(), { counts: [0, 0, 0], voters: 0 }), false);
  assert.equal(polls.pollById(poll.id)?.status, "deleted");
  const closed = openPoll("poll");
  assert.equal(polls.markClosed(closed.id, Date.now(), { counts: [0, 0, 0], voters: 0 }), true);
  assert.equal(polls.markClosed(closed.id, Date.now(), { counts: [0, 0, 0], voters: 0 }), false); // closed once
});

test("free poll slots are on the slot hours, in order, at least 5 minutes ahead", () => {
  const now = Date.now();
  const slots = polls.freeSlots(now, 6);
  assert.equal(slots.length, 6);
  for (const [i, at] of slots.entries()) {
    assert.ok(at > now + 5 * 60_000 && (i === 0 || at > (slots[i - 1] ?? 0)));
    assert.ok(polls.slotHours.includes(new Date(at).getHours()) && new Date(at).getMinutes() === 0);
  }
});

test("trivia board counts one month, most points first", async () => {
  const { run } = await import("../db.ts");
  const start = polls.monthStart(Date.UTC(2030, 4, 20));
  assert.equal(new Date(start).getDate(), 1);
  run("INSERT INTO trivia_points (poll_id, user_id, points, earned_at) VALUES (9001, 'a', 1, ?), (9002, 'b', 1, ?), (9003, 'b', 1, ?), (9004, 'a', 5, ?)", start + 1, start + 2, start + 3, start - 1);
  assert.deepEqual(polls.triviaBoard(start, start + 1000), [{ userId: "b", points: 2 }, { userId: "a", points: 1 }]);
});

test("a poll whose image file is gone (host moved from a backup) still renders, without the picture", async () => {
  const { renderPoll } = await import("../pollCards.ts");
  const poll = { ...openPoll("poll"), image: "poll-9999.png" };
  const rendered = renderPoll(poll, polls.tally(poll), { mode: "live" });
  assert.ok(!rendered.files.some((file) => file.name === "poll-9999.png"));
  assert.doesNotMatch(JSON.stringify(rendered.container.toJSON()), /poll-9999/u);
});

test("a vote needs the Member role, and a quick second press of the same answer is ignored", async () => {
  const { pollsFeature } = await import("../features/polls.ts");
  const { roles } = await import("../guild.ts");
  const vote = pollsFeature.components?.find((handler) => handler.prefix === "poll-vote");
  const poll = openPoll("poll", true);
  const who = "555555555555555555";
  let replies = 0;
  let deferred = 0;
  const press = (withMember: boolean) =>
    ({
      isButton: () => true,
      inCachedGuild: () => true,
      member: { id: who, roles: { cache: new Map(withMember ? [[roles.member, {}]] : []) } },
      client: {},
      reply: async () => void (replies += 1),
      deferUpdate: async () => void (deferred += 1),
    }) as never;
  await assert.rejects(vote!.execute(press(false), [String(poll.id), "0"]), /cannot vote/u);
  await vote!.execute(press(true), [String(poll.id), "0"]);
  await vote!.execute(press(true), [String(poll.id), "0"]);
  assert.deepEqual([replies, deferred], [1, 1]);
});
