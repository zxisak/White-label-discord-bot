// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { exampleGuild, useGuild } from "./fakeGuild.ts";

// guild.ts is read once per process, so every region gets its own small node run
const pii = new URL("../pii.ts", import.meta.url).href;

function strongPhones(region: string, texts: string[]): boolean[] {
  const guild = exampleGuild();
  guild.phoneRegion = region;
  useGuild(guild);
  const script = `const { findPii } = await import(${JSON.stringify(pii)});
console.log(JSON.stringify(${JSON.stringify(texts)}.map((text) => findPii(text).some((match) => match.kind === "phone" && match.strong))));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: process.env });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as boolean[];
}

const regions: [string, string, string][] = [
  ["ES", "mi número es 612 345 678", "612 345 678"],
  ["IT", "il mio numero 347 123 4567", "347 123 4567"],
  ["PL", "mój numer 512 345 678", "512 345 678"],
  ["IN", "my number is 98765 43210", "98765 43210"],
  ["DK", "mit nummer 20 12 34 56", "20 12 34 56"],
];

for (const [region, withWord, bare] of regions) {
  test(`${region}: a number without a leading 0 is sure next to a phone word, and nothing without one`, () => {
    assert.deepEqual(strongPhones(region, [withWord, bare]), [true, false]);
  });
}

test("US: game numbers next to a phone word are not phone numbers", () => {
  assert.deepEqual(strongPhones("US", ["the number of blocks is 512 640 1024", "who called? 5126401024", "my number is (212) 555-0187"]), [false, false, true]);
});

test("US: a spaced or bare number next to a phone word goes to review, without the word it's nothing", () => {
  const guild = exampleGuild();
  guild.phoneRegion = "US";
  useGuild(guild);
  const texts = ["my phone is 312 456 7890", "my phone number is 4155552671", "312 456 7890"];
  const script = `const { findPii } = await import(${JSON.stringify(pii)});
console.log(JSON.stringify(${JSON.stringify(texts)}.map((text) => findPii(text).filter((match) => match.kind === "phone").map((match) => match.strong))));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: process.env });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [[false], [false], []]);
});

test("CN: a mobile next to the chinese phone word is sure", () => {
  assert.deepEqual(strongPhones("CN", ["我的电话 13812345678", "13812345678"]), [true, false]);
});

test("DE: a bare order number next to \"number\" is not a phone number", () => {
  assert.deepEqual(strongPhones("DE", ["order number 612345678", "Telefon 0151 23456789"]), [false, true]);
});
