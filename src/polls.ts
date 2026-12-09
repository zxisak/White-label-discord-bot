// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { all, changes, one, run } from "./db.ts";
import { dayStartHour } from "./guild.ts";
import { UserError } from "./types.ts";

export type PollFormat = "poll" | "trivia" | "qotd";
type PollStatus = "draft" | "scheduled" | "queued" | "open" | "closed" | "deleted";

export interface Poll {
  id: number;
  format: PollFormat;
  status: PollStatus;
  authorId: string;
  question: string;
  answers: string[];
  correct: number | null;
  explanation: string | null;
  multiple: boolean;
  hidden: boolean;
  ping: boolean;
  durationMs: number;
  image: string | null;
  channelId: string | null;
  messageId: string | null;
  threadId: string | null;
  scheduledAt: number | null;
  openedAt: number | null;
  closesAt: number | null;
  closedAt: number | null;
  archivedAt: number | null;
  createdAt: number;
  /** staff who opened a trivia question to edit it: they saw the answer */
  seenBy: string[];
}

export interface PollInput {
  format: PollFormat;
  authorId: string;
  question: string;
  answers: string[];
  correct: number | null;
  explanation: string | null;
  multiple: boolean;
  hidden: boolean;
  ping: boolean;
  durationMs: number;
}

export interface Tally {
  counts: number[];
  voters: number;
}

interface PollRow {
  id: number;
  format: PollFormat;
  status: PollStatus;
  author_id: string;
  question: string;
  answers: string;
  correct: number | null;
  explanation: string | null;
  multiple: number;
  hidden: number;
  ping: number;
  duration_ms: number;
  image: string | null;
  channel_id: string | null;
  message_id: string | null;
  thread_id: string | null;
  scheduled_at: number | null;
  opened_at: number | null;
  closes_at: number | null;
  closed_at: number | null;
  archived_at: number | null;
  results: string | null;
  created_at: number;
  seen_by: string | null;
}

const maxAnswers = 10;
const maxAnswerLength = 80;
export const maxQuestionLength = 300;
export const letters = "ABCDEFGHIJ";
export const hour = 60 * 60 * 1000;
export const day = 24 * hour;
export const durations: readonly { key: string; label: string; ms: number }[] = [
  { key: "1h", label: "1 hour", ms: hour },
  { key: "6h", label: "6 hours", ms: 6 * hour },
  { key: "12h", label: "12 hours", ms: 12 * hour },
  { key: "24h", label: "24 hours", ms: day },
  { key: "3d", label: "3 days", ms: 3 * day },
  { key: "7d", label: "7 days", ms: 7 * day },
];
export const defaultDuration = "24h";
export const slotHours: readonly number[] = [12, 15, 18, 20];
export const dailyQuestionHour = dayStartHour;

if (!one("SELECT 1 FROM pragma_table_info('polls') WHERE name = 'seen_by'")) {
  run("ALTER TABLE polls ADD COLUMN seen_by TEXT");
}

export function markSeen(id: number, userId: string): void {
  const poll = pollById(id);
  if (poll && !poll.seenBy.includes(userId)) run("UPDATE polls SET seen_by = ? WHERE id = ?", JSON.stringify([...poll.seenBy, userId]), id);
}

function fromRow(row: PollRow): Poll {
  return {
    id: row.id,
    format: row.format,
    status: row.status,
    authorId: row.author_id,
    question: row.question,
    answers: JSON.parse(row.answers) as string[],
    correct: row.correct,
    explanation: row.explanation,
    multiple: row.multiple === 1,
    hidden: row.hidden === 1,
    ping: row.ping === 1,
    durationMs: row.duration_ms,
    image: row.image,
    channelId: row.channel_id,
    messageId: row.message_id,
    threadId: row.thread_id,
    scheduledAt: row.scheduled_at,
    openedAt: row.opened_at,
    closesAt: row.closes_at,
    closedAt: row.closed_at,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    seenBy: row.seen_by ? (JSON.parse(row.seen_by) as string[]) : [],
  };
}

export function pollById(id: number): Poll | undefined {
  const row = one<PollRow>("SELECT * FROM polls WHERE id = ?", id);
  return row ? fromRow(row) : undefined;
}

export function pollsWithStatus(status: PollStatus): Poll[] {
  return all<PollRow>("SELECT * FROM polls WHERE status = ? ORDER BY id", status).map(fromRow);
}

export function createDraft(input: PollInput, now: number): number {
  return run(
    "INSERT INTO polls (format, status, author_id, question, answers, correct, explanation, multiple, hidden, ping, duration_ms, created_at) VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    input.format,
    input.authorId,
    input.question,
    JSON.stringify(input.answers),
    input.correct,
    input.explanation,
    input.multiple ? 1 : 0,
    input.hidden ? 1 : 0,
    input.ping ? 1 : 0,
    input.durationMs,
    now,
  );
}

/** false when it was posted meanwhile: a posted poll keeps what members saw */
export function updateDraft(id: number, input: PollInput): boolean {
  return changes(
    "UPDATE polls SET question = ?, answers = ?, correct = ?, explanation = ?, multiple = ?, hidden = ?, ping = ?, duration_ms = ? WHERE id = ? AND status IN ('draft', 'scheduled', 'queued')",
    input.question,
    JSON.stringify(input.answers),
    input.correct,
    input.explanation,
    input.multiple ? 1 : 0,
    input.hidden ? 1 : 0,
    input.ping ? 1 : 0,
    input.durationMs,
    id,
  ) === 1;
}

/** false when the poll was posted meanwhile: a live poll keeps the image members saw */
export function setImage(id: number, image: string): boolean {
  return changes("UPDATE polls SET image = ? WHERE id = ? AND status IN ('draft', 'scheduled', 'queued')", image, id) === 1;
}

/** old closed polls whose image file can go: their message keeps its own copy */
export function oldImages(before: number): { id: number; image: string }[] {
  return all<{ id: number; image: string }>("SELECT id, image FROM polls WHERE status = 'closed' AND image IS NOT NULL AND closed_at < ?", before);
}

export function clearImage(id: number): void {
  run("UPDATE polls SET image = NULL WHERE id = ?", id);
}

export function schedule(id: number, status: "draft" | "scheduled" | "queued", at: number | null): void {
  run("UPDATE polls SET status = ?, scheduled_at = ? WHERE id = ?", status, at, id);
}

/** false when the poll was deleted while it was being sent */
export function markOpen(id: number, channelId: string, messageId: string, threadId: string | null, openedAt: number, closesAt: number): boolean {
  return changes(
    "UPDATE polls SET status = 'open', channel_id = ?, message_id = ?, thread_id = ?, opened_at = ?, closes_at = ? WHERE id = ? AND status IN ('draft', 'scheduled', 'queued')",
    channelId,
    messageId,
    threadId,
    openedAt,
    closesAt,
    id,
  ) === 1;
}

/** false when it was not open any more: a poll deleted while another one was closing must stay deleted */
export function markClosed(id: number, closedAt: number, tally: Tally): boolean {
  return changes("UPDATE polls SET status = 'closed', closed_at = ?, results = ? WHERE id = ? AND status = 'open'", closedAt, JSON.stringify(tally), id) === 1;
}

export function markArchived(id: number, at: number): void {
  run("UPDATE polls SET archived_at = ? WHERE id = ?", at, id);
}

export function markDeleted(id: number): void {
  run("UPDATE polls SET status = 'deleted' WHERE id = ?", id);
  run("DELETE FROM poll_votes WHERE poll_id = ?", id);
  // trivia points are only given at the close and stay earned, deleting the card later doesn't take them back
}

/** closed question of the day posts whose answer thread is still open, closed before the given time */
export function threadsToArchive(closedBefore: number): Poll[] {
  return all<PollRow>(
    "SELECT * FROM polls WHERE status = 'closed' AND format = 'qotd' AND thread_id IS NOT NULL AND archived_at IS NULL AND closed_at <= ? ORDER BY id",
    closedBefore,
  ).map(fromRow);
}

export function storedResults(id: number): Tally | null {
  const row = one<{ results: string | null }>("SELECT results FROM polls WHERE id = ?", id);
  return row?.results ? (JSON.parse(row.results) as Tally) : null;
}

export function tally(poll: Poll): Tally {
  const counts = poll.answers.map(() => 0);
  for (const row of all<{ answer: number; votes: number }>(
    "SELECT answer, COUNT(*) AS votes FROM poll_votes WHERE poll_id = ? GROUP BY answer",
    poll.id,
  )) {
    if (row.answer >= 0 && row.answer < counts.length) {
      counts[row.answer] = row.votes;
    }
  }
  const voters = one<{ voters: number }>("SELECT COUNT(DISTINCT user_id) AS voters FROM poll_votes WHERE poll_id = ?", poll.id)?.voters ?? 0;
  return { counts, voters };
}

export function votesOf(pollId: number, userId: string): number[] {
  return all<{ answer: number }>("SELECT answer FROM poll_votes WHERE poll_id = ? AND user_id = ? ORDER BY answer", pollId, userId).map(
    (row) => row.answer,
  );
}

export function castVote(poll: Poll, userId: string, answer: number, now: number): number[] {
  if (poll.status !== "open" || (poll.closesAt !== null && poll.closesAt <= now)) {
    throw new UserError("This poll is closed.");
  }
  // the writer and whoever edited it know the answer, they would top the trivia board for free
  if (poll.format === "trivia" && (userId === poll.authorId || poll.seenBy.includes(userId))) {
    throw new UserError("You wrote or edited this one, so you can't answer it.");
  }
  const current = votesOf(poll.id, userId);
  if (poll.multiple) {
    if (current.includes(answer)) {
      run("DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ? AND answer = ?", poll.id, userId, answer);
    } else {
      run("INSERT INTO poll_votes (poll_id, user_id, answer, voted_at) VALUES (?, ?, ?, ?)", poll.id, userId, answer, now);
    }
  } else if (!(current.length === 1 && current[0] === answer)) {
    run("DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?", poll.id, userId);
    run("INSERT INTO poll_votes (poll_id, user_id, answer, voted_at) VALUES (?, ?, ?, ?)", poll.id, userId, answer, now);
  }
  return votesOf(poll.id, userId);
}

export function clearVotes(pollId: number, userId: string): void {
  run("DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?", pollId, userId);
}

export function parseAnswers(text: string, format: PollFormat): { answers: string[]; correct: number | null } {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  let correct: number | null = null;
  const answers = lines.map((line, index) => {
    if (format === "trivia" && line.startsWith("*")) {
      if (correct !== null) {
        throw new UserError("Mark exactly one answer as correct with a `*` at the start.");
      }
      correct = index;
      return line.slice(1).trim();
    }
    return line;
  });
  if (format === "qotd" && answers.length === 0) {
    return { answers, correct };
  }
  if (answers.length < 2 || answers.length > maxAnswers) {
    throw new UserError(
      format === "qotd"
        ? `Leave the quick answers empty or give 2 to ${maxAnswers}, one per line.`
        : `Give 2 to ${maxAnswers} answers, one per line.`,
    );
  }
  const long = answers.find((answer) => answer.length === 0 || answer.length > maxAnswerLength);
  if (long !== undefined) {
    throw new UserError(`Every answer needs 1 to ${maxAnswerLength} characters.`);
  }
  if (new Set(answers.map((answer) => answer.toLowerCase())).size !== answers.length) {
    throw new UserError("Two answers are the same.");
  }
  if (format === "trivia" && correct === null) {
    throw new UserError("Mark the correct answer with a `*` at the start of its line.");
  }
  return { answers, correct };
}

export function durationMs(key: string | null): number {
  return durations.find((entry) => entry.key === key)?.ms ?? day;
}

export function durationKey(ms: number): string {
  return durations.find((entry) => entry.ms === ms)?.key ?? defaultDuration;
}

export function atLocalHour(base: Date, dayOffset: number, hourOfDay: number): number {
  const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hourOfDay, 0, 0, 0);
  return date.getTime();
}

export function freeSlots(now: number, count: number): number[] {
  const taken = new Set(
    all<{ scheduled_at: number }>("SELECT scheduled_at FROM polls WHERE status = 'scheduled' AND scheduled_at IS NOT NULL").map(
      (row) => row.scheduled_at,
    ),
  );
  const base = new Date(now);
  const slots: number[] = [];
  for (let offset = 0; offset < 14 && slots.length < count; offset++) {
    for (const slotHour of slotHours) {
      const at = atLocalHour(base, offset, slotHour);
      if (at > now + 5 * 60 * 1000 && !taken.has(at) && slots.length < count) {
        slots.push(at);
      }
    }
  }
  return slots;
}

export interface BoardEntry {
  userId: string;
  points: number;
}

export function monthStart(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), 1, 0, 0, 0, 0).getTime();
}

export function triviaBoard(since: number, until: number): BoardEntry[] {
  return all<{ user_id: string; points: number }>(
    "SELECT user_id, SUM(points) AS points FROM trivia_points WHERE earned_at >= ? AND earned_at < ? GROUP BY user_id ORDER BY points DESC, MIN(earned_at), user_id",
    since,
    until,
  ).map((row) => ({ userId: row.user_id, points: row.points }));
}

