// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleGuild, useGuild } from "./fakeGuild.ts";

// tickets and honeypot off, their old ids still in guild.json
const guild = exampleGuild();
guild.off = ["tickets", "honeypot"];
useGuild(guild);
const { AutoModerationRuleKeywordPresetType: Preset, AutoModerationRuleTriggerType: Trigger } = await import("discord.js");
const { mergeRule, rules } = await import("../features/automod.ts");
const { channels } = await import("../guild.ts");

const rule = (type: number) => {
  const found = rules.find((entry) => entry.triggerType === type);
  assert.ok(found);
  return found;
};

test("the owner's presets and allowed words survive every start, not just the first", () => {
  const slurs = rule(Trigger.KeywordPreset);
  let live = { triggerMetadata: { presets: [Preset.Profanity, Preset.SexualContent, Preset.Slurs], allowList: ["scunthorpe"] }, exemptRoles: [], exemptChannels: [] };
  for (let start = 0; start < 2; start += 1) {
    const edit = mergeRule(slurs, live);
    live = { ...live, triggerMetadata: { presets: [...(edit.triggerMetadata?.presets ?? [])], allowList: [...(edit.triggerMetadata?.allowList ?? [])] } };
  }
  assert.deepEqual([...live.triggerMetadata.presets].sort(), [Preset.Profanity, Preset.SexualContent, Preset.Slurs]);
  assert.deepEqual(live.triggerMetadata.allowList, ["scunthorpe"]);
});

test("allowed words added to a word rule stay, a stricter mention limit stays", () => {
  const invites = rules.find((entry) => entry.name.endsWith("invite links"));
  assert.ok(invites);
  assert.ok(mergeRule(invites, { triggerMetadata: { allowList: ["discord.gg/partner"] }, exemptRoles: [], exemptChannels: [] }).triggerMetadata?.allowList?.includes("discord.gg/partner"));
  const mentions = rule(Trigger.MentionSpam);
  assert.equal(mergeRule(mentions, { triggerMetadata: { mentionTotalLimit: 3 }, exemptRoles: [], exemptChannels: [] }).triggerMetadata?.mentionTotalLimit, 3);
  assert.equal(mergeRule(mentions, { triggerMetadata: { mentionTotalLimit: 20 }, exemptRoles: [], exemptChannels: [] }).triggerMetadata?.mentionTotalLimit, 5);
});

test("a full exempt list never cuts the bot's own exemptions", () => {
  const spam = rule(Trigger.Spam);
  const full = Array.from({ length: 20 }, (_, index) => String(900_000_000_000_000_000n + BigInt(index)));
  const edit = mergeRule(spam, { triggerMetadata: {}, exemptRoles: full, exemptChannels: [] });
  for (const id of spam.exemptRoles as string[]) {
    assert.ok(edit.exemptRoles && (edit.exemptRoles as string[]).includes(id));
  }
  assert.equal((edit.exemptRoles as string[]).length, 20);
});

test("turned off honeypot and tickets don't exempt their old channels, and nobody is told to open a ticket", () => {
  for (const entry of rules) {
    const exempt = (entry.exemptChannels ?? []) as string[];
    assert.ok(!exempt.includes(channels.tickets) && !exempt.includes(channels.honeypot), entry.name);
    for (const action of entry.actions) {
      assert.ok(!/ticket/iu.test(action.metadata?.customMessage ?? ""), entry.name);
    }
  }
});

test("an old honeypot or tickets exemption from an earlier start is taken out, the owner's own stay", () => {
  const edit = mergeRule(rule(Trigger.Spam), { triggerMetadata: {}, exemptRoles: [], exemptChannels: [channels.tickets, channels.honeypot, "900000000000000099"] });
  assert.deepEqual(edit.exemptChannels, ["900000000000000099"]);
});
