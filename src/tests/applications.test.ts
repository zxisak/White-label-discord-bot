// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import { componentText } from "../ticketRules.ts";

test("a review card full of * still fits in discord's 4000 chars", async () => {
  const { reviewCard } = await import("../features/applications.ts");
  const answers = {
    username: "_".repeat(32),
    availability: "*".repeat(100),
    experience: "*".repeat(1000),
    why: "*".repeat(1000),
    links: "*".repeat(300),
    tag: "someone_with_a_long_name",
    joinedAt: 1_700_000_000_000,
    createdAt: 1_600_000_000_000,
  };
  const app = {
    id: 123456,
    user_id: "123456789012345678",
    position: "trialBuilder",
    answers: JSON.stringify(answers),
    status: "accepted" as const,
    message_id: null,
    created_at: 1_700_000_000_000,
    decided_by: "123456789012345678",
    decided_at: 1_700_000_000_000,
  };
  const note = "\nDM failed (closed DMs), please tell the applicant yourself.\nThe roles could not be given, please give them by hand.";
  const length = componentText([reviewCard(app, note).toJSON()]).join("").length;
  assert.ok(length <= 4000, `review card has ${length} characters`);
});

test("trial and reapply times read as plain text", async () => {
  const { timeSpan } = await import("../duration.ts");
  const day = 86_400_000;
  assert.equal(timeSpan(14 * day), "2 weeks");
  assert.equal(timeSpan(14 * day, "more "), "2 more weeks");
  assert.equal(timeSpan(7 * day, "more "), "1 more week");
  assert.equal(timeSpan(10 * day), "10 days");
  assert.equal(timeSpan(day), "1 day");
  // a policy setting under a day must not read as a day
  assert.equal(timeSpan(3_600_000), "1 hour");
  assert.equal(timeSpan(36 * 3_600_000), "36 hours");
  assert.equal(timeSpan(0), "0 minutes");
  assert.equal(timeSpan(30 * 60_000), "30 minutes");
});
