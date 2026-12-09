// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import "./fakeGuild.ts";
import { decideDoxx, earlierMessages, laterMessages, rememberMessage, splitMatches } from "../doxx.ts";
import { findPii } from "../pii.ts";

const strong = findPii("his ip is 93.184.216.34");
const weak = findPii("mail max.power@mailbox.example");

test("strong data is deleted", () => {
  assert.deepEqual(decideDoxx(strong), { signal: "strong", remove: true });
});

test("weak data only goes to review", () => {
  assert.deepEqual(decideDoxx(weak), { signal: "weak", remove: false });
});

test("ordinary chat is no case", () => {
  assert.equal(decideDoxx(findPii("anyone want to build a train station?")), null);
});

test("an address split over two messages is found with both ids", () => {
  const first = { id: "1", channelId: "c", content: "he lives Hauptstraße 12,", at: 0 };
  const second = { id: "2", channelId: "c", content: "10115 Berlin", at: 1000 };
  const hit = splitMatches([first], second);
  assert.equal(hit.matches[0]?.kind, "address");
  assert.deepEqual(hit.messageIds.sort(), ["1", "2"]);
});

test("a match inside one earlier message is not reported again", () => {
  const first = { id: "1", channelId: "c", content: "ip 93.184.216.34", at: 0 };
  const second = { id: "2", channelId: "c", content: "gg", at: 1000 };
  assert.deepEqual(splitMatches([first], second).matches, []);
});

const glued: [string, string, string][] = [
  ["ipv4", "his ip 93.184", ".216.34"],
  ["phone", "call +49 1512", "3456789"],
  ["card", "4111 1111", "1111 1111"],
  ["iban", "DE89 3704 0044", "0532 0130 00"],
  ["ipv6", "2606:2800:220:1", ":248:1893:25c8:1946"],
];

test("bare numbers glued together are not a card", () => {
  const msgs = ["4111", "1111", "1111"].map((content, i) => ({ id: String(i), channelId: "c", content, at: i }));
  const hit = splitMatches(msgs, { id: "9", channelId: "c", content: "1111", at: 9 });
  assert.ok(!hit.matches.some((match) => match.kind === "card"), JSON.stringify(hit.matches));
});

for (const [kind, one, two] of glued) {
  test(`a ${kind} split right in the middle over two messages is found`, () => {
    const hit = splitMatches([{ id: "1", channelId: "c", content: one, at: 0 }], { id: "2", channelId: "c", content: two, at: 1000 });
    assert.ok(hit.matches.some((match) => match.kind === kind), JSON.stringify(hit.matches));
    assert.deepEqual(hit.messageIds.sort(), ["1", "2"]);
  });
}

test("a split ip at the end of a long message is still found (only the ends are rescanned)", () => {
  const first = { id: "1", channelId: "c", content: `${"long story ".repeat(150)}my ip is 93.184`, at: 0 };
  const second = { id: "2", channelId: "c", content: `.216.34 ${"and more ".repeat(150)}`, at: 1 };
  assert.equal(splitMatches([first], second).matches[0]?.kind, "ipv4");
});

test("an edit is matched against the messages before it, and isn't stored twice", () => {
  const user = "999999999999999991";
  const first = { id: "1", channelId: "c", content: "my ip is 93.184", at: 1000 };
  const later = { id: "2", channelId: "c", content: "lol", at: 2000 };
  rememberMessage(user, first);
  rememberMessage(user, later);
  const edited = { ...later, content: ".216.34" };
  const earlier = earlierMessages(user, edited);
  assert.deepEqual(earlier.map((entry) => entry.id), ["1"]);
  assert.deepEqual(splitMatches(earlier, edited).messageIds.sort(), ["1", "2"]);
});

test("a phone word in the message before makes the number sure", () => {
  const hit = splitMatches([{ id: "1", channelId: "c", content: "her number", at: 0 }], { id: "2", channelId: "c", content: "0151 23456789", at: 1000 });
  assert.deepEqual(hit.matches.map((match) => [match.kind, match.strong]), [["phone", true]]);
  assert.deepEqual(hit.messageIds, ["2"]);
});

test("a national number split over two messages is sure", () => {
  const hit = splitMatches([{ id: "1", channelId: "c", content: "0151 234", at: 0 }], { id: "2", channelId: "c", content: "56789", at: 1000 });
  assert.ok(hit.matches.some((match) => match.kind === "phone" && match.strong), JSON.stringify(hit.matches));
  assert.deepEqual(hit.messageIds.sort(), ["1", "2"]);
});

test("an edit updates the buffered text, so the next message lines up with it", () => {
  const user = "999999999999999992";
  rememberMessage(user, { id: "1", channelId: "c", content: "hello", at: 1000 });
  earlierMessages(user, { id: "1", channelId: "c", content: "my ip 93.184", at: 1000 });
  const next = { id: "2", channelId: "c", content: ".216.34", at: 2000 };
  assert.equal(splitMatches(rememberMessage(user, next), next).matches[0]?.kind, "ipv4");
});

test("editing an earlier message into the first half completes a split with the message after it", async () => {
  const user = "999999999999999981";
  rememberMessage(user, { id: "1", channelId: "c", content: "x", at: 1000 });
  rememberMessage(user, { id: "2", channelId: "c", content: ".216.34", at: 2000 });
  const edited = { id: "1", channelId: "c", content: "his ip 93.184", at: 1000 };
  const hit = splitMatches(earlierMessages(user, edited), edited, laterMessages(user, edited));
  assert.deepEqual(hit.messageIds.sort(), ["1", "2"]);
  // and the later half is deleted too, not only the edited one
  const { prepareDoxx } = await import("../features/doxx.ts");
  const message = { id: "1", channelId: "c", content: edited.content, createdTimestamp: 1000, author: { id: user }, channel: { isThread: () => false } };
  const prep = prepareDoxx(message as never, null, edited.content, true);
  assert.deepEqual(prep?.targets.map((target) => target.id).sort(), ["1", "2"]);
});

test("a split only counts inside one channel: a message elsewhere neither hides it nor joins it", () => {
  const user = "999999999999999982";
  const first = { id: "1", channelId: "c", content: "his ip 93.184", at: 1000 };
  const other = { id: "2", channelId: "d", content: "lol", at: 1500 };
  const second = { id: "3", channelId: "c", content: ".216.34", at: 2000 };
  rememberMessage(user, first);
  rememberMessage(user, other);
  assert.deepEqual(splitMatches(rememberMessage(user, second), second).messageIds.sort(), ["1", "3"]);
  const elsewhere = { id: "4", channelId: "d", content: "56789 coins", at: 3000 };
  rememberMessage(user, { id: "5", channelId: "c", content: "port 0151 234", at: 2500 });
  assert.deepEqual(splitMatches(rememberMessage(user, elsewhere), elsewhere).matches, []);
});

const { prepareDoxx, runDoxx } = await import("../features/doxx.ts");
const { all, run } = await import("../db.ts");

const fakeMessage = (id: string, user: string, at: number, files = 0) =>
  ({ id, channelId: "700000000000000001", createdTimestamp: at, author: { id: user }, channel: { isThread: () => false }, attachments: { size: files } }) as never;

test("the staff copy of a split address hides the street, not only its digits", () => {
  const user = "999999999999999993";
  prepareDoxx(fakeMessage("700000000000000011", user, 1000), null, "10115 Berlin", false);
  const prep = prepareDoxx(fakeMessage("700000000000000012", user, 2000), null, "Hauptstraße 12 is where he lives", false);
  assert.equal(prep?.masked, "[home address] is where he lives");
  const us = "999999999999999994";
  prepareDoxx(fakeMessage("700000000000000013", us, 1000), null, "123", false);
  assert.equal(prepareDoxx(fakeMessage("700000000000000014", us, 2000), null, "Main Street, Springfield, IL 62704", false)?.masked, "[home address]");
});

test("the staff copy labels the split piece where it sits, not every copy of its text", () => {
  const user = "999999999999999996";
  prepareDoxx(fakeMessage("700000000000000015", user, 1000), null, "0151 234", false);
  assert.equal(prepareDoxx(fakeMessage("700000000000000016", user, 2000), null, "56789 and 56789", false)?.masked, "[phone number] and *****");
});

test("an edit of a false alarm with a file attached opens no new case", async () => {
  const client = { channels: { fetch: async () => null } } as never;
  const message = fakeMessage("700000000000000021", "999999999999999995", 1000, 1);
  const cases = () => all<{ id: number }>("SELECT id FROM doxx_cases WHERE message_ids LIKE ?", `%"id":"700000000000000021"%`);
  await runDoxx(client, message, null, prepareDoxx(message, null, "my server ip 93.184.216.34", false)!);
  run("UPDATE doxx_cases SET decision = 'false' WHERE id = ?", cases()[0]?.id ?? 0);
  await runDoxx(client, message, null, prepareDoxx(message, null, "my server ip 93.184.216.34", true)!);
  assert.equal(cases().length, 1);
});
