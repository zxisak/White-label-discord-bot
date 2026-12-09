// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import type { Client } from "discord.js";
import { applyForm, jobsCard, positions } from "../features/applications.ts";
import { bugForm } from "../features/bugReports.ts";
import { ticketForm, ticketsCard } from "../features/tickets.ts";

// discord's limits (45-char titles, 100-char descriptions...) throw in the builders: a too-long job or a translation fails here
test("every form builds within discord's limits", () => {
  for (const key of Object.keys(positions)) {
    assert.doesNotThrow(() => applyForm(key).toJSON(), `apply form ${key}`);
  }
  assert.doesNotThrow(() => bugForm().toJSON());
  assert.doesNotThrow(() => ticketForm().toJSON());
});

test("the tickets and jobs cards build within discord's limits", async () => {
  for (const card of [ticketsCard, jobsCard]) {
    const rendered = await card.render({} as Client);
    assert.ok(rendered);
    for (const component of rendered.components) {
      assert.doesNotThrow(() => component.toJSON(), card.key);
    }
  }
});
