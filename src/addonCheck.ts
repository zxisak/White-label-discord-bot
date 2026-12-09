// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak

// these catch careless add-ons, not a determined attacker: node can't fence off one file, so only add add-ons you read
const rules: [pattern: RegExp, why: string][] = [
  [/\brequire\s*\(|\bimport\s*\(/u, "loads code at run time (only import from ../src/kit.ts and discord.js at the top)"],
  [/\bprocess\b(?!\s+\w)|\bglobalThis\b|getBuiltinModule/u, "reaches into the bot's process (env, files, exit)"],
  [/\beval\s*\(|\bFunction\s*\(/u, "runs text as code"],
  [/\.token\b|\[\s*["'`](?:token|rest)["'`]\s*\]|\{[^{}=]*\btoken\b[^{}=]*\}\s*(?:=|\)\s*(?:=>|\{)|,[^(){};]*\)\s*(?:=>|\{))|DISCORD_TOKEN|private[/\\]/u, "touches the bot token or private/"],
  // "...rest" in a destructuring is plain js, a rest key taken out of the client isn't
  [/(?<!\.\.)\.rest\b|\{[^{}=]*(?<!\.\.\.)\brest\b[^{}=]*\}\s*(?:=|\)\s*(?:=>|\{)|,[^(){};]*\)\s*(?:=>|\{))/u, "calls discord's api directly, past the bot's ping guard"],
  [/allowedMentions|@everyone|@here|MentionEveryone/u, "can ping @everyone, @here or roles (add-ons ping nobody)"],
  [/[A-Za-z\d_-]{24,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,}|-----BEGIN|["'`](?![a-z]+(?:-[a-z\d]+)+["'`])(?=[^"'`]*\d)(?=[^"'`]*[A-Za-z])[\w+/-]{32,}={0,2}["'`]/u, "has something that looks like a key, token or password (use secret() from the kit)"],
];

/** what's wrong with one add-on's source, empty when it follows the rules in ADDONS.md */
export function addonProblems(source: string): string[] {
  const problems: string[] = [];
  // only real import lines: a text like `a quote from "${who}"` is not one, and an import never holds = or (.
  // a /* comment */ in front of one doesn't hide it
  const start = String.raw`(?:^|[;}])\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/\s*)*`;
  // a comment inside one ("// read (sync)") can hold ( or = too. each piece matches only one way, so no slow backtracking
  const comment = String.raw`\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/`;
  const gap = String.raw`(?:\s|${comment})*`;
  const clause = String.raw`(?:[^;=()/]|\/(?![/*])|${comment})*?`;
  for (const [, from] of source.matchAll(new RegExp(String.raw`${start}(?:import|export)\b${clause}\bfrom${gap}["'\x60]([^"'\x60]+)["'\x60]`, "gmu"))) {
    if (from !== "../src/kit.ts" && from !== "discord.js") problems.push(`imports "${from}" (only ../src/kit.ts and discord.js)`);
  }
  for (const line of source.matchAll(new RegExp(String.raw`${start}import${gap}["'\x60]([^"'\x60]+)["'\x60]`, "gmu"))) problems.push(`imports "${line[1]}" for its side effects`);
  for (const [pattern, why] of rules) {
    if (pattern.test(source)) problems.push(why);
  }
  return problems;
}
