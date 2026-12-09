// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import "./fakeGuild.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { addonProblems } from "../addonCheck.ts";

test("the example add-on follows the rules", () => {
  assert.deepEqual(addonProblems(readFileSync(new URL("../../addons/_example.ts", import.meta.url), "utf8")), []);
});

test("careless add-ons are caught", () => {
  const bad: [string, RegExp][] = [
    ['import { readFileSync } from "node:fs";', /imports "node:fs"/u],
    ['import { run } from "../src/db.ts";', /imports "..\/src\/db.ts"/u],
    ['import "./other.ts";', /side effects/u],
    ['const fs = await import("node:fs");', /run time/u],
    ["const key = process.env.KEY;", /process/u],
    ["const fs = process.getBuiltinModule('fs');", /process/u],
    ["eval(text);", /text as code/u],
    ["console.log(interaction.client.token);", /token/u],
    ['const t = client["token"];', /token/u],
    ['readFile("private/discord.token");', /token/u],
    ["await interaction.client.rest.post(route);", /directly/u],
    ['await channel.send({ content: "hi", allowedMentions: { parse: ["everyone"] } });', /ping/u],
    ['await channel.send("@everyone look");', /ping/u],
    // made up keys, split so secret scanners don't take this file for a leak
    ['const key = "sk_' + 'live_abcdefghijklmnopqrstuvwxyz123456";', /key, token/u],
    ['const key = "sk-' + 'proj-Abc123def456GHI789jkl012MNO345";', /key, token/u],
    ["const { env } = process;", /process/u],
    ['const a = 1; import { run } from "../src/db.ts";', /imports "..\/src\/db.ts"/u],
    ["const { token } = interaction.client;", /token/u],
    ["const { rest: api } = client;", /directly/u],
    ['/* tools */ import { readFileSync } from "node:fs";', /imports "node:fs"/u],
    ["const read = ({ token }) => token;", /token/u],
    ["export const addon = { execute: async ({ rest }) => rest.get(route) };", /directly/u],
    ["const send = ({ rest }, route) => rest.post(route);", /directly/u],
    ['function f() {} import { readFileSync } from "node:fs";', /imports "node:fs"/u],
    ['import {\n  readFileSync, // read (sync)\n} from "node:fs";', /imports "node:fs"/u],
    ['import { readFileSync /* a = b */ } from /* (x) */ "node:fs";', /imports "node:fs"/u],
  ];
  for (const [source, why] of bad) {
    const problems = addonProblems(source);
    assert.ok(problems.some((problem) => why.test(problem)), `${source} -> ${problems.join(" | ") || "nothing"}`);
  }
});

test("honest add-ons aren't flagged by mistake", () => {
  const fine = [
    "// process each row",
    "await interaction.reply(`a quote from \"${who}\"`);",
    'const id = "birthday-reminder-confirm-delete-all";',
    'import {\n  card,\n  text,\n} from "../src/kit.ts";',
    "const { a, ...rest } = options;",
    'export const addon = { async execute(i) { await i.reply(`Quote from "the archive"`); } };',
    'await interaction.reply({ content: "go get some rest" });',
    'await interaction.reply({ content: "your token of thanks" }, 1);',
    'const key = "weekly-trivia-winners-history-2026";',
  ];
  for (const source of fine) assert.deepEqual(addonProblems(source), [], source);
});

test("two features with one command name or button prefix are a clash", async () => {
  const { nameClashes } = await import("../features/index.ts");
  const command = (name: string) => ({ data: { name, description: "x" }, execute: async () => {} });
  const handler = (prefix: string) => ({ prefix, execute: async () => {} });
  assert.deepEqual(nameClashes([{ chatCommands: [command("a")], components: [handler("p")] }, { chatCommands: [command("b")] }]), []);
  assert.deepEqual(nameClashes([{ chatCommands: [command("a")] }, { chatCommands: [command("a")] }, { components: [handler("p")] }, { components: [handler("p")] }]), [
    "command a",
    "button prefix p",
  ]);
});

test("an add-on's saved data comes back, and /forget clears the member's part", async () => {
  const { store } = await import("../kit.ts");
  const { forgetMember } = await import("../forget.ts");
  const saved = store("test-addon");
  saved.set("wins:123456789012345678", 3);
  saved.set("settings", { on: true });
  assert.equal(saved.get<number>("wins:123456789012345678"), 3);
  forgetMember("123456789012345678", false);
  assert.equal(saved.get("wins:123456789012345678"), undefined);
  assert.deepEqual(saved.get("settings"), { on: true });
  assert.throws(() => store("Bad Name"));
});
