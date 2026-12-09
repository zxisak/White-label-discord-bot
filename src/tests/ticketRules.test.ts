// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { test } from "node:test";
import { ComponentType } from "discord.js";
import { askAnswered, componentText, lostTicketAccess, noMentions, staffReportProblem, stillCreating, ticketStep, ticketStrays } from "../ticketRules.ts";
import { cardText } from "../cards.ts";

const zeroWidth = String.fromCharCode(0x200b);

test("ticket text: user, role and everyone mentions are broken", () => {
  assert.equal(noMentions("hi <@123> <@!45> <@&67>"), `hi <@${zeroWidth}123> <@${zeroWidth}!45> <@${zeroWidth}&67>`);
  assert.equal(noMentions("@everyone and @here"), `@${zeroWidth}everyone and @${zeroWidth}here`);
  assert.equal(noMentions("he scammed me in voice chat"), "he scammed me in voice chat");
});

test("a staff report with nobody picked is refused, other topics don't need anyone", () => {
  assert.match(staffReportProblem(true, null) ?? "", /Who is it about/u);
  assert.equal(staffReportProblem(true, { bot: false, staff: true }), null);
  assert.equal(staffReportProblem(false, null), null);
});

test("a staff report about a member or a bot is refused, so the staff member it's really about stays out", () => {
  assert.match(staffReportProblem(true, { bot: false, staff: false }) ?? "", /staff member you are reporting/u);
  assert.match(staffReportProblem(true, { bot: true, staff: true }) ?? "", /staff member you are reporting/u);
});

test("card text: no masked link survives, not even the second one on a line or one after a backslash", () => {
  // what discord shows as a link once every \x is read as a plain x
  const live = (value: string) => /\[[^\]]*\]\(/u.test(value.replace(/\\./gsu, ""));
  for (const style of [false, true]) {
    assert.equal(live(cardText("[https://a.example](https://b.example) and [c](https://d.example)", style)), false);
    assert.equal(live(cardText(String.raw`\[c](https://d.example)`, style)), false);
    // where discord.js and discord disagree on what's code, a typed \[ must not turn into an escaped backslash
    for (const tricky of ["``````X```\\[c](https://d.example)", "see https://e.example/` \\[c](https://d.example) `", "`x\n\n\\[c](https://d.example)\n\n`"]) {
      assert.equal(live(cardText(tricky, style)), false, tricky);
    }
  }
  // the member's own escapes stay as typed in style mode, a quote inside a list item still can't hide a heading
  assert.equal(cardText(String.raw`¯\_(ツ)_/¯ 2\*3`, true), String.raw`¯\_(ツ)_/¯ 2\*3`);
  assert.equal(cardText("- > # hi", true), String.raw`- > \# hi`);
  // a heading after a tab or a no-break space
  assert.deepEqual(["#\tbig", "#\u00a0big"].map((value) => cardText(value).startsWith("\\#")), [true, true]);
  assert.equal(cardText("## big **bold**", true), String.raw`\## big **bold**`);
  assert.equal(cardText("**bold**"), String.raw`\*\*bold\*\*`);
  assert.equal(cardText("# big"), String.raw`\# big`);
  // headings after a quote or a numbered list, and subtext
  assert.deepEqual(["> # big", ">>> # big", "1. # big", "-# small"].map((value) => cardText(value, true)), [
    String.raw`> \# big`, String.raw`>>> \# big`, String.raw`1. \# big`, String.raw`\-# small`,
  ]);
  // nested lists and a quote around them
  assert.deepEqual(["- - # a", "- 1. # a", "> > - 12. # a", "+ # a"].map((value) => cardText(value, true)), [
    String.raw`- - \# a`, String.raw`- 1. \# a`, String.raw`> > - 12. \# a`, String.raw`+ \# a`,
  ]);
});

test("ticket row: no thread yet is only alive for a minute", () => {
  assert.equal(stillCreating(null, 1_000, 30_000), true);
  assert.equal(stillCreating(null, 1_000, 120_000), false);
  assert.equal(stillCreating("999", 1_000, 30_000), false);
});

test("ticket team: losing staff or Owner/Developer drops access", () => {
  assert.equal(lostTicketAccess({ staff: true, top: false }, { staff: false, top: false }), true);
  assert.equal(lostTicketAccess({ staff: true, top: true }, { staff: true, top: false }), true);
  assert.equal(lostTicketAccess({ staff: false, top: false }, { staff: true, top: false }), false);
  assert.equal(lostTicketAccess({ staff: true, top: true }, { staff: true, top: true }), false);
});

test("transcript: card text is read out of the container", () => {
  const card = [
    {
      type: ComponentType.Container,
      components: [{ type: ComponentType.TextDisplay, content: "## Ticket 4: lag\nmy details" }],
    },
    { type: ComponentType.ActionRow, components: [{ type: ComponentType.Button }] },
  ];
  assert.deepEqual(componentText(card), ["## Ticket 4: lag\nmy details"]);
});

test("ticket timer: quiet week warns, a day more closes, a message cancels, a close request runs out", () => {
  const day = 86_400_000;
  const quiet = { lastMessageAt: 0, warnedAt: null, askedAt: null };
  assert.equal(ticketStep(quiet, 6 * day), null);
  assert.equal(ticketStep(quiet, 7 * day), "warn");
  assert.equal(ticketStep({ ...quiet, warnedAt: 7 * day }, 7.5 * day), null);
  assert.equal(ticketStep({ ...quiet, warnedAt: 7 * day }, 8 * day), "close-quiet");
  // someone wrote after the warning: no close, and only a new quiet week warns again
  assert.equal(ticketStep({ ...quiet, lastMessageAt: 7.2 * day, warnedAt: 7 * day }, 8 * day), null);
  assert.equal(ticketStep({ ...quiet, lastMessageAt: 7.2 * day, warnedAt: 7 * day }, 14.2 * day), "warn");
  assert.equal(ticketStep({ lastMessageAt: 5 * day, warnedAt: null, askedAt: 5 * day }, 5.9 * day), null);
  assert.equal(ticketStep({ lastMessageAt: 5 * day, warnedAt: null, askedAt: 5 * day }, 6 * day), "close-asked");
  // the owner writing back answers the request (the timer then clears askedAt), staff writing does not
  assert.equal(askAnswered(5 * day, 5.5 * day), true);
  assert.equal(askAnswered(5 * day, 4 * day), false);
  assert.equal(askAnswered(null, 5.5 * day), false);
  assert.equal(ticketStep({ lastMessageAt: 5.5 * day, warnedAt: null, askedAt: null }, 6 * day), null);
});

test("open ticket: ex-staff go, the opener, the team, bots, jailed staff and people staff added stay", () => {
  const person = (id: string, extra: { bot?: boolean; onTicketTeam?: boolean; jailed?: boolean } = {}) => ({ id, bot: false, onTicketTeam: false, jailed: false, ...extra });
  const people = [person("opener"), person("demoted"), person("mod", { onTicketTeam: true }), person("bot", { bot: true }), person("jailed", { jailed: true }), person("witness")];
  assert.deepEqual(ticketStrays(people, "opener", new Set(["demoted", "mod", "jailed"])), ["demoted"]);
});

test("no card uses discord.js' maskedLink escape, it leaves the second link on a line live", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const files = (readdirSync(new URL("../", import.meta.url), { recursive: true }) as string[]).filter((file) => file.endsWith(".ts") && !file.startsWith("tests"));
  const using = files.filter((file) => readFileSync(new URL(`../${file.replaceAll("\\", "/")}`, import.meta.url), "utf8").includes("maskedLink: true"));
  assert.ok(files.length > 50);
  assert.deepEqual(using, []);
});

test("staff reports count on their own, so the normal ticket numbers have no gaps", async () => {
  const { run } = await import("../db.ts");
  const { nextShown } = await import("../features/tickets.ts");
  run("INSERT INTO tickets (user_id, kind, subject, status, created_at) VALUES ('1', 'report', 's', 'closed', 0)");
  const member = nextShown("report");
  assert.equal(member.key, "tickets.shown.member");
  assert.ok(member.next >= 2, "carries on from the old numbers");
  assert.deepEqual(nextShown("staff"), { key: "tickets.shown.staff", next: 1 });
});

test("a run of backticks in plain card text leaves none bare to start inline code", () => {
  for (let n = 1; n <= 8; n++) {
    const text = cardText("x " + "`".repeat(n) + " [y](https://evil.example)");
    // a bare one has an even number of backslashes before it
    assert.doesNotMatch(text, /(?:^|[^\\])(?:\\\\)*`/u, text);
  }
});
