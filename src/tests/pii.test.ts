// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import "./fakeGuild.ts";
import { findPii, foldText, maskText, scanPii, type PiiKind } from "../pii.ts";

const positives: [string, PiiKind][] = [
  ["his ip is 93.184.216.34 lol", "ipv4"],
  ["IP: 93.184.216.35.", "ipv4"],
  ["2606:2800:220:1:248:1893:25c8:1946 is his line", "ipv6"],
  ["call him +49 1512 3456789", "phone"],
  ["seine Nummer 01512 3456789", "phone"],
  ["Festnetz 0711 1234567", "phone"],
  ["0049 1512 3456789", "phone"],
  ["+44 7400 123456", "phone"],
  ["+1 202-555-0143", "phone"],
  ["DE89 3704 0044 0532 0130 00", "iban"],
  ["iban de89370400440532013000", "iban"],
  ["GB82 WEST 1234 5698 7654 32", "iban"],
  ["card 4111 1111 1111 1111", "card"],
  ["378282246310005", "card"],
  ["write to max.power@mailbox.example", "email"],
  ["Er wohnt Hauptstraße 12, 10115 Berlin", "address"],
  ["Berliner Str. 5 in 80331 München", "address"],
  ["221 Baker Street, London NW1 6XE", "address"],
  ["he is at 52.5200, 13.4050", "geo"],
  ["call 202-555-0143 now", "phone"],
  ["(212) 555-0187", "phone"],
  ["ring 1 212 555 0187", "phone"],
  ["123 Main Street, Anytown AB T0A 0A0", "address"],
  ["123 Main St, Springfield, IL 62704", "address"],
  ["123 Main St #4, Anytown AB T0A 0A0", "address"],
  ["123 Main Street Apt 4, Springfield, IL 62704", "address"],
  ["(212)555-0187", "phone"],
];

const negatives = [
  "seed 1234123412341234123",
  "my seed is 4111111111111111",
  "-4048 64 3120",
  "/tp 120 64 -300",
  "XYZ: 123.456 / 64.00000 / -78.9012",
  "1312345678901234567",
  "<@123456789012345678> check this",
  "069a79f4-44e9-4726-a5be-fca90e38aaf5",
  "editor 3.4.127 and pack 0.7.32 on 1.21.1",
  "version 1.2.3.4",
  "v1.20.1.2",
  "join play.example.net",
  "my router is 192.168.1.20",
  "dns 8.8.8.8 or 1.1.1.1",
  "2026-10-17 14:04:27",
  "restart at 12:30:45",
  "am 07.10.2026 um 23:50",
  "colour #d98a4f",
  "x64 iron, 1234 5678 9012 3456",
  "Bring 5 iron, I have 12345 Coins",
  "IBAN DE00 1234 5678 9012 3456 78",
  "contact@example.org",
  "noreply@github.com",
  "user@example.com",
  "invite discord.gg/example",
  "costs 4,99 EUR or 19.99 USD",
  "TPS 19.98, MSPT 42.15",
  "::1 and fe80::1 and 2001:db8::1",
  "12:30:45:10",
  "api 48210 and port 47630",
  "the map has 564001 tiles",
  "base at 212 555 0111",
  "java 17.0.12.7 needed",
  "the shop at 120 Nether Road sells for 1000 Emeralds",
  "Lindenweg 7 ist 4200 Blöcke weg",
  "Bergweg 12, 2000 Punkte weg",
  "shop am Marktplatz 12, 5000 Coins pro stack",
  "Nordweg 40, 1500 Blocks north",
  "support line 1-800-555-0199",
];

for (const [text, kind] of positives) {
  test(`finds ${kind} in "${text}"`, () => {
    const kinds = findPii(text).map((match) => match.kind);
    assert.ok(kinds.includes(kind), `expected ${kind}, got ${JSON.stringify(kinds)}`);
  });
}

for (const text of negatives) {
  test(`no match in "${text}"`, () => {
    assert.deepEqual(findPii(text), []);
  });
}

test("masks the value and keeps the rest", () => {
  assert.equal(maskText("ip 93.184.216.34 now"), "ip 93.***.***.34 now");
  assert.equal(maskText("call +49 1512 3456789"), "call +49 1*** *****89");
  assert.equal(maskText("card 4111 1111 1111 1111"), "card **** 1111");
});

test("2.x home ips are sure, not versions", () => {
  assert.equal(findPii("my ip is 2.200.0.1")[0]?.strong, true);
});

test("version-looking ips only go to review", () => {
  for (const value of ["1.21.4.1", "1.0.0.127"]) {
    assert.deepEqual(findPii(`on ${value}`).map((match) => [match.kind, match.strong]), [["ipv4", false]], value);
  }
});

test("a german address is only sure with a 5 digit code", () => {
  assert.equal(findPii("Er wohnt Hauptstraße 12, 10115 Berlin")[0]?.strong, true);
  assert.equal(findPii("Er wohnt Lindenweg 12, 80331 München")[0]?.strong, true);
  assert.equal(findPii("Bergweg 12, 4000 Nord")[0]?.strong ?? false, false);
  assert.equal(findPii("Er wohnt Hauptstraße 12, 1010 Wien")[0]?.strong, false);
});

const hidden: [string, string][] = [
  ["fullwidth digits", "ip ９３．１８４．２１６．３４"],
  ["a zero-width space", `ip 93.184${String.fromCharCode(0x200b)}.216.34`],
  ["arabic-indic digits", "ip ٩٣.١٨٤.٢١٦.٣٤"],
  ["persian digits", "ip ۹۳.۱۸۴.۲۱۶.۳۴"],
  ["devanagari digits", "ip ९३.१८४.२१६.३४"],
  ["thai digits", "ip ๙๓.๑๘๔.๒๑๖.๓๔"],
  ["ideographic full stops", "ip 93。184。216。34"],
  ["a grapheme joiner", `ip 93${String.fromCharCode(0x034f)}.184.216.34`],
  ["a hangul filler", `ip 93.18${String.fromCharCode(0x3164)}4.216.34`],
  ["bold markdown", "ip 93.**184**.216.34"],
  ["a spoiler", "ip 93.||184||.216.34"],
  ["escaped dots", "ip 93\\.184\\.216\\.34"],
  ["keycap digits", `ip ${[..."93.184.216.34"].map((c) => (c === "." ? c : `${c}${String.fromCharCode(0xfe0f, 0x20e3)}`)).join("")}`],
  ["dingbat digits", `ip ${String.fromCharCode(0x277e, 0x2778)}.184.216.${String.fromCharCode(0x2782, 0x2783)}`],
];

test("an ip written backwards behind a right-to-left override is still found", () => {
  assert.deepEqual(scanPii(`${String.fromCharCode(0x202e)}43.612.481.39`).matches.map((match) => match.kind), ["ipv4"]);
  // only the part after the override shows backwards
  assert.deepEqual(scanPii(`my ip 93.184.${String.fromCharCode(0x202e)}43.612`).matches.map((match) => match.kind), ["ipv4"]);
  // text before the override is not turned around, so an email there still gets masked as typed
  assert.match(maskText(`a@b.co ${String.fromCharCode(0x202e)}43.612.481.39`), /^\S+@\S+ 93\.\*\*\*\.\*\*\*\.34$/u);
});

test("markdown and dingbats don't make normal chat look like personal info", () => {
  for (const text of ["**gg** at 12:30", "x: **120** y: 64 z: -300", "`/tp 1 2 3`", "~~1234~~ 5678", "__init__ 1.2.3", "*1.21.4* and *1.20.1*", "➀ first ➁ second"]) {
    assert.deepEqual(findPii(foldText(text)), [], text);
  }
});

test("digits of two digit blocks right next to each other fold right", () => {
  // U+116D0..116E3 is two runs of ten digits in a row
  assert.equal(foldText(String.fromCodePoint(0x116da, 0x116e3)), "09");
});

for (const [label, text] of hidden) {
  test(`an ip hidden with ${label} is still found and masked`, () => {
    assert.deepEqual(scanPii(text).matches.map((match) => match.kind), ["ipv4"]);
    assert.equal(maskText(text), "ip 93.***.***.34");
  });
}

test("line breaks inside one message don't hide an ip, a card or a phone number", () => {
  for (const [text, kind] of [
    ["ip 93.\n184.\n216.\n34", "ipv4"],
    ["4111\n1111\n1111\n1111", "card"],
    ["+49\n1512\n3456789", "phone"],
  ] as const) {
    assert.ok(scanPii(text).matches.some((match) => match.kind === kind && match.strong), text);
  }
});

test("ratings, versions and scores one per line don't glue into an ip", () => {
  for (const text of ["ratings:\n4.5\n3.8\n4.2", "1.5\n2.5\n3.5", "changelog\n1.2\n1.3\n1.4"]) {
    assert.ok(!scanPii(text).matches.some((match) => match.kind === "ipv4"), text);
  }
});

test("middle dots and marks after a dot don't hide an ip", () => {
  for (const text of ["ip 93·184·216·34", "ip 93•184•216•34", "ip 93.\u0301184.\u0301216.\u030134"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => match.kind), ["ipv4"], text);
  }
});

test("helplines and toll free numbers aren't personal info", () => {
  for (const text of ["ruf die Telefonseelsorge an: 0800 1110111", "call the support line 0800 123 4567"]) {
    assert.ok(!findPii(text).some((match) => match.kind === "phone"), text);
  }
});

test("plain fancy text stays as typed", () => {
  assert.equal(maskText("ｈｅｌｌｏ"), "ｈｅｌｌｏ");
});

test("a decoy email doesnt hide a fullwidth ip", () => {
  const scan = scanPii("９３.１８４.２１６.３４.a@gmail.com");
  assert.ok(scan.matches.some((match) => match.kind === "ipv4" && match.strong), JSON.stringify(scan.matches));
});

test("mod versions only go to review, an ip word or a port makes it sure", () => {
  for (const text of ["toolkit 14.22.0.118", "map pack 2.3.0.1", "update the launcher to 5.0.3.1"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => match.strong), [false], text);
  }
  for (const text of ["his ip 5.0.3.1", "5.0.3.1:47630", "93.184.216.34"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => match.strong), [true], text);
  }
});

test("a number then a game word is game chat, not a postal code", () => {
  for (const text of ["Farmweg 3, 20000 Mobs pro Stunde", "Nordweg 40, 15000 Kills bisher", "Marktplatz 5 47630 Port"]) {
    assert.deepEqual(scanPii(text).matches, [], text);
  }
});

test("a number without + or 00 is only sure next to a phone word", () => {
  assert.deepEqual(findPii("order 01512 3456789 shipped").map((match) => match.strong), [false]);
  assert.deepEqual(findPii("(212) 555-0187").map((match) => match.strong), [false]);
  assert.deepEqual(findPii("my number is (212) 555-0187").map((match) => match.strong), [true]);
  assert.deepEqual(findPii("+49 1512 3456789").map((match) => match.strong), [true]);
});

test("spaces, [.] and dot between the parts still make an ip", () => {
  for (const text of ["ip 93 . 184 . 216 . 34", "ip 93[.]184[.]216[.]34", "ip 93 dot 184 dot 216 dot 34", "ip 93٫184٫216٫34", "ip 93⋅184⸱216∘34", "ip 093.184.216.034"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], text);
  }
});

test("game versions only get the version pass on a minecraft server", () => {
  // the test guild has no platform, so "ip" next to it makes it sure
  assert.deepEqual(findPii("whats the ip, im on 1.21.4.1").map((match) => match.strong), [true]);
});

test("a list of scores with dots isn't an ip", () => {
  for (const text of ["Round scores: 120. 85. 99. 140", "Lap times 58. 61. 59. 60", "93. 184. 216. 34"]) {
    assert.deepEqual(scanPii(text).matches, [], text);
  }
});

test("windows line breaks and line separators between the parts still spell an ip", () => {
  for (const text of ["93.\r\n184.\r\n216.\r\n34", "93.\u2028184.\u2028216.\u202834"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], JSON.stringify(text));
  }
});

test("a dot then a space still spells an ip next to the word ip", () => {
  for (const text of ["his ip 93. 184. 216. 34", "his ip 93.184. 216.34"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], text);
  }
});

test("phone words in more languages make a number sure", () => {
  for (const text of ["Telefon 0151 23456789", "mój numer 0151 23456789", "mi número 0151 23456789", "telefoon 0151 23456789", "tlf 0151 23456789"]) {
    assert.deepEqual(findPii(text).map((match) => [match.kind, match.strong]), [["phone", true]], text);
  }
});

test("a whatsapp link is a sure phone number", () => {
  assert.deepEqual(findPii("https://wa.me/4915123456789").map((match) => [match.kind, match.strong]), [["phone", true]]);
});

test("an ip glued to letters goes to review", () => {
  for (const text of ["ip-93.184.216.34", "ip93.184.216.34", "93.184.216.34lol"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", false]], text);
  }
});

test("a list with \" . \" between numbers is only review, [.] stays sure", () => {
  for (const text of ["scores: 120 . 85 . 99 . 140", "top: 201 . 188 . 150 . 99 points"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", false]], text);
  }
  assert.deepEqual(scanPii("93[.]184[.]216[.]34").matches.map((match) => [match.kind, match.strong]), [["ipv4", true]]);
  assert.equal(maskText("ip 93 . 184 . 216 . 34"), "ip 93.***.***.34");
});

test("an ip right after a full stop is still sure", () => {
  for (const text of ["here is his ip. 93.184.216.34", "found it. 93.184.216.34 lol", "ok... 93.184.216.34", "1. 93.184.216.34"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], text);
  }
});

test("a full stop right before or after an ip doesn't hide it", () => {
  for (const text of ["his ip is 93.184.216.34. 5 min ago", "his ip .93.184.216.34", "ip:\n> 93.\n> 184.\n> 216.\n> 34", "93.\u2029184.\u2029216.\u202934"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], JSON.stringify(text));
  }
});

test("headings, subtext, blank lines and a dot on its own line don't split an ip, a bullet list stays a list", () => {
  for (const text of ["ip 93.\n# 184.\n# 216.\n# 34", "ip 93.\n-# 184.\n-# 216.\n-# 34", "ip 93.\n \n184.\n \n216.\n \n34", "ip 93\n.\n184\n.\n216\n.\n34"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], JSON.stringify(text));
  }
  assert.deepEqual(scanPii("Top scores:\n- 4520\n- 3310\n- 2875\n- 1990").matches, []);
  // the line glue stays linear on a long run of spaces
  const started = performance.now();
  scanPii(`1.\n>${" ".repeat(10_000)}`);
  assert.ok(performance.now() - started < 200);
});

test("an ip split over lines that ends a sentence is sure, quote and heading marks still glue", () => {
  // a column of scores looks the same, sure wins: it's a doxx guard and staff can let it back
  for (const text of ["lol 93.184.\n216.34.", "93.184.216.\n34.", "- 93.184.216.\n34. lol", "85.\n92.\n78.\n64.", "ip 85.\n92.\n78.\n64.", "ip 93.\n> # 184.\n> # 216.\n> # 34", "ip 93.\n> > 184.\n> > 216.\n> > 34"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], JSON.stringify(text));
  }
  // a list of numbers isn't one phone number, a quoted one is
  assert.deepEqual(scanPii("call 0151\n- 2345\n- 6789").matches, []);
  assert.deepEqual(scanPii("call 0151\n> 23456789").matches.map((match) => [match.kind, match.strong]), [["phone", true]]);
  const started = performance.now();
  for (const mark of ["> ", "# ", "-# ", "> \n"]) scanPii(`1.\n${mark.repeat(8000)}x 2`);
  assert.ok(performance.now() - started < 200);
});

test("a bullet list of scores is only review, an ip split over bullets with ip said is sure, + bullets too", () => {
  for (const text of ["- 85.\n- 92.\n- 78.\n- 64", "Top:\n+ 85.\n+ 92.\n+ 78.\n+ 64"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", false]], JSON.stringify(text));
  }
  for (const text of ["ip 93.\n- 184.\n- 216.\n- 34", "ip 93.\n+ 184.\n+ 216.\n+ 34"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], JSON.stringify(text));
  }
  // a plain ip next to a bullet list stays sure
  assert.deepEqual(scanPii("- one\n- two\nhis ip 93.184.216.34").matches.map((match) => [match.kind, match.strong]), [["ipv4", true]]);
});

test("a bullet line somewhere else doesn't make an ip split over lines review only", () => {
  for (const text of ["93.\n184.\n216.\n34\n- 1", "- 1 star\nhere u go 93.\n184.\n216.\n34", "93.184.\n216.34\n- 5"]) {
    assert.deepEqual(scanPii(text).matches.map((match) => [match.kind, match.strong]), [["ipv4", true]], JSON.stringify(text));
  }
});

test("a sure ip next to a bullet list of another ip masks both, ipv6 and cards split at a separator still count", () => {
  const scan = scanPii("93.\n184.\n216.\n34 and\n- 151.\n- 101.\n- 13.\n- 37");
  assert.ok(scan.matches.filter((match) => match.kind === "ipv4").length === 2, JSON.stringify(scan.matches));
  assert.doesNotMatch(maskText("93.\n184.\n216.\n34 and\n- 151.\n- 101.\n- 13.\n- 37"), /101/u);
  assert.deepEqual(scanPii("2606:2800:220:1:\n248:1893:25c8:1946").matches.map((match) => match.kind), ["ipv6"]);
  assert.deepEqual(scanPii("4111-1111-\n1111-1111").matches.map((match) => match.kind), ["card"]);
});

test("a number next to a phone or a card doesn't hide it, coords and scores stay quiet", () => {
  const found = (text: string) => scanPii(text).matches.map((match) => [match.kind, match.strong]);
  for (const text of ["call him +49 1512 3456789 10 min", "6 0049 1512 3456789", "call 0151\n23456789-\n5pm"]) {
    assert.deepEqual(found(text), [["phone", true]], JSON.stringify(text));
  }
  assert.deepEqual(found("11111111111 4111-1111-1111-1111"), [["card", true]]);
  assert.deepEqual(found("addr 0049 1512 3456789 4111-1111-1111-1111"), [["phone", true], ["card", true]]);
  assert.doesNotMatch(maskText("addr 0049 1512 3456789 4111-1111-1111-1111"), /4111-1111/u);
  // a card found inside a list of numbers grouped the same way is only review
  assert.deepEqual(found("1234 4111 1111 1111 1111"), [["card", false]]);
  // a card after another 16 digit number is still sure and fully masked
  assert.deepEqual(found("cards 6216 0277 4352 2825 4240 7218 6692 4361"), [["card", true]]);
  assert.match(maskText("cards 6216 0277 4352 2825 4240 7218 6692 4361"), /\*{4} 4361$/u);
  // a phone the library reads into the next ip doesn't leave that ip unmasked
  assert.doesNotMatch(maskText("call 400 052 971 109.176.122.222"), /176/u);
  // with no real ip there the phone isn't cut, so no more of it shows
  assert.doesNotMatch(maskText("tel 0151 23456 789.1.1.1"), /56 789/u);
  // a review only ip after a phone gets masked too
  assert.doesNotMatch(maskText("+49 30 123456 78.12.20.99"), /12\.20/u);
  // but a ".0" after a phone doesn't hide it
  assert.deepEqual(found("call +49 1512 3456789.0"), [["phone", true]]);
  // a card from a second look never pushes out one the first look found
  assert.doesNotMatch(maskText("order 0000 4000-0000-0000 4111 1111 1111 1111"), /4111 1111/u);
  const lists = ["/tp 120 64 -300", "x 4500 3200 1200 800 lol", "bingo 36 8 74 44 15 30 33 53 65 48 61 66 35 51 63 50 32 5 67 17", "lucky numbers 18 11 16 45 46 13", "my numbers 01 06 20 33 18 04"];
  for (const text of lists) assert.deepEqual(found(text), [], text);
});

test("an iban hidden by an invisible letter stays an iban, not a phone that shows half of it", () => {
  const text = `meine Kontonummer DE89${String.fromCharCode(0x200b)}3704 0044 0532 0130 00`;
  assert.deepEqual(scanPii(text).matches.map((match) => match.kind), ["iban"]);
  assert.doesNotMatch(maskText(text), /0532/u);
});

test("a timecode with leading zeros isn't an ip", () => {
  assert.deepEqual(scanPii("timecode 01.23.45.12").matches, []);
  assert.deepEqual(scanPii("his ip 093.184.216.034").matches.map((match) => [match.kind, match.strong]), [["ipv4", true]]);
});

test("a raw ip that folding breaks doesn't hide a fullwidth one, both get masked", () => {
  assert.equal(maskText("93.184.216.34|9 ９８.１２３.４５.６７"), "93.***.***.349 98.***.***.67");
  // decoy emails that only show after folding don't push out the sure ip
  const scan = scanPii("93.184.216.34|9 ｍａｘ@ｍａｉｌｂｏｘ.ｃｏ ｊｏｅ@ｍａｉｌ.ｃｏ");
  assert.deepEqual(scan.matches.map((match) => [match.kind, match.strong]), [["ipv4", true], ["email", false], ["email", false]]);
});
