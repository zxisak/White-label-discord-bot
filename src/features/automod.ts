// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  Events,
  type AutoModerationActionOptions,
  type AutoModerationRuleCreateOptions,
  type AutoModerationRuleEditOptions,
  type AutoModerationTriggerMetadata,
  type Client,
} from "discord.js";
import { accents } from "../cards.ts";
import { config } from "../config.ts";
import { channels, inviteUrl, isOn, roles } from "../guild.ts";
import type { Feature } from "../types.ts";
import { brief } from "../events.ts";
import { modLog } from "../modLog.ts";
import { theme } from "../theme.ts";

// your own invite (inviteUrl in guild.json) is allowed; invite links to other servers are blocked.
const ownInvite = /discord(?:\.gg|(?:app)?\.com\/invite)\/([a-z0-9-]+)/i.exec(inviteUrl)?.[1];

const singleTriggers = new Set([
  AutoModerationRuleTriggerType.Spam,
  AutoModerationRuleTriggerType.KeywordPreset,
  AutoModerationRuleTriggerType.MentionSpam,
]);

function block(message: string): AutoModerationActionOptions {
  return { type: AutoModerationActionType.BlockMessage, metadata: { customMessage: message } };
}

const alert: AutoModerationActionOptions = {
  type: AutoModerationActionType.SendAlertMessage,
  metadata: { channel: channels.modLog },
};

function timeout(seconds: number): AutoModerationActionOptions {
  return { type: AutoModerationActionType.Timeout, metadata: { durationSeconds: seconds } };
}

// moderator and up skip the AutoMod rules (same ranks the bot treats as staff).
// the honeypot must see spam bots' messages, so AutoMod skips it; partner invites are allowed in partnerships.
// tickets are skipped too: an AutoMod alert would copy a staff complaint's text into staff-logs for all staff to read.
// a feature that's off can still have an old id in guild.json, maybe a members' channel by now
const trap = [isOn("honeypot") ? channels.honeypot : "", isOn("tickets") ? channels.tickets : ""].filter(Boolean);
// ranks the server doesn't have are empty, and discord wants each id once
// moderator and up only, unlike the bot's own guards: a hacked helper or trial account spamming scams is a real risk
const exemptRoles = [...new Set([roles.moderator, roles.srMod, roles.headMod, roles.admin, roles.headAdmin, roles.developer, roles.owner].filter(Boolean))];

export const rules: AutoModerationRuleCreateOptions[] = [
  {
    name: `${theme.botName}: mention spam`,
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerType: AutoModerationRuleTriggerType.MentionSpam,
    triggerMetadata: { mentionTotalLimit: 5, mentionRaidProtectionEnabled: true },
    actions: [block("Too many mentions in one message."), alert, timeout(600)],
    enabled: true,
    exemptChannels: trap,
    exemptRoles,
  },
  {
    name: `${theme.botName}: spam`,
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerType: AutoModerationRuleTriggerType.Spam,
    actions: [block("This message looks like spam."), alert],
    enabled: true,
    exemptRoles,
    exemptChannels: trap,
  },
  {
    name: `${theme.botName}: slurs`,
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerType: AutoModerationRuleTriggerType.KeywordPreset,
    triggerMetadata: { presets: [AutoModerationRuleKeywordPresetType.Slurs] },
    actions: [block(`Slurs are not allowed on ${theme.serverName}.`), alert],
    enabled: true,
    exemptChannels: trap,
  },
  {
    name: `${theme.botName}: invite links`,
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerType: AutoModerationRuleTriggerType.Keyword,
    triggerMetadata: {
      regexPatterns: ["(discord\\s*\\.\\s*gg|discord(app)?\\s*\\.\\s*com\\s*/\\s*invite|dsc\\s*\\.\\s*gg)\\s*/\\s*[a-z0-9-]+"],
      allowList: ownInvite ? [`discord.gg/${ownInvite}`, `discord.com/invite/${ownInvite}`] : [],
    },
    actions: [block(`No invite links to other servers. For partnerships, ${isOn("tickets") ? "open a ticket" : "ask a staff member"}.`), alert],
    enabled: true,
    exemptRoles,
    exemptChannels: [...trap, channels.partnerships].filter(Boolean),
  },
  // phrases people also say in normal chat ("anyone want to gift nitro?"): blocked and shown to staff, no timeout
  {
    // AGENT-ASK(scam-words)
    // Ask: which scam phrases show up in the server's language or community? Is any word below normal talk there
    //   ("airdrop" in a crypto server, "skins" in a skins trading one)? Then: edit the list, Discord's * wildcards work.
    name: `${theme.botName}: scam words`,
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerType: AutoModerationRuleTriggerType.Keyword,
    triggerMetadata: {
      keywordFilter: [
        "*free nitro*",
        "*nitro for free*",
        "*nitro giveaway*",
        "*gift nitro*",
        "*steam gift*",
        "*free skins*",
        "*airdrop*",
        "*claim your reward*",
      ],
    },
    actions: [block("This looks like a scam. If your account was hacked, change your password."), alert],
    enabled: true,
    exemptRoles,
    exemptChannels: trap,
  },
  // fake domains only: the real discord.gift (a real nitro gift link) must never time anyone out
  {
    name: `${theme.botName}: scam`,
    eventType: AutoModerationRuleEventType.MessageSend,
    triggerType: AutoModerationRuleTriggerType.Keyword,
    // an empty keyword list on purpose: editing the old rule must not keep its old phrases (they'd time people out)
    triggerMetadata: {
      keywordFilter: [],
      regexPatterns: [
        "(d[l1]sc[o0]rd|disc0rd)[a-z0-9-]*\\.(gift|gifts|click|xyz|ru|top|shop|site|online|info|pw|link)\\b",
        "discord[a-z0-9-]+\\.(gift|gifts|click|xyz|ru|top|shop|site|online|info|pw|link)\\b",
        "discord\\.(gifts|click|xyz|ru|top|shop|site|online|info|pw|link)\\b",
        // [l1] not [il1]: the real steamcommunity.com is fine
        "(steamcommun[l1]ty|stearncommunity|steamcomunity|steam-community)\\.[a-z]+",
      ],
    },
    actions: [block("This looks like a scam. If your account was hacked, change your password."), alert, timeout(3600)],
    enabled: true,
    exemptRoles,
    exemptChannels: trap,
  },
];

// ours go first, so a full list in discord never cuts the bot's own entries
const union = <T>(ours: readonly T[] | undefined, theirs: readonly T[] | undefined, max: number): T[] => [...new Set([...(ours ?? []), ...(theirs ?? [])])].slice(0, max);

interface LiveRule {
  triggerMetadata: Partial<AutoModerationTriggerMetadata>;
  exemptRoles: string[];
  exemptChannels: string[];
}

// a feature turned off leaves its old channel in the live rules from earlier starts
const offTraps = new Set([isOn("honeypot") ? "" : channels.honeypot, isOn("tickets") ? "" : channels.tickets].filter(Boolean));

/** what an existing rule becomes: our trigger words and actions, plus the presets, allowed words and exemptions the owner set in discord.
 * after the first start the rule has our name, so this can't depend on whose rule it was */
export function mergeRule(rule: AutoModerationRuleCreateOptions, live: LiveRule): AutoModerationRuleEditOptions {
  const metadata = { ...rule.triggerMetadata };
  if (rule.triggerType === AutoModerationRuleTriggerType.KeywordPreset) {
    metadata.presets = union(rule.triggerMetadata?.presets, live.triggerMetadata.presets, 3);
    metadata.allowList = union(rule.triggerMetadata?.allowList, live.triggerMetadata.allowList, 1000);
  }
  if (rule.triggerType === AutoModerationRuleTriggerType.Keyword) {
    metadata.allowList = union(rule.triggerMetadata?.allowList, live.triggerMetadata.allowList, 100);
  }
  // an owner who allows fewer mentions keeps their stricter limit
  const ownLimit = live.triggerMetadata.mentionTotalLimit;
  if (rule.triggerType === AutoModerationRuleTriggerType.MentionSpam && metadata.mentionTotalLimit && ownLimit) {
    metadata.mentionTotalLimit = Math.min(metadata.mentionTotalLimit, ownLimit);
  }
  return {
    name: rule.name,
    eventType: rule.eventType,
    triggerMetadata: metadata,
    actions: rule.actions,
    enabled: rule.enabled,
    exemptRoles: union(rule.exemptRoles as string[] | undefined, live.exemptRoles, 20),
    exemptChannels: union(rule.exemptChannels as string[] | undefined, live.exemptChannels.filter((id) => !offTraps.has(id)), 50),
  };
}

async function ensureRules(client: Client): Promise<void> {
  const guild = await client.guilds.fetch(config.guildId);
  const existing = await guild.autoModerationRules.fetch().catch(async (error: unknown) => {
    await modLog(client, accents.gold, "AutoMod: rules could not be set up", "The bot can't read the AutoMod rules. It needs the Manage Server permission. The bot's console has the details.");
    throw error;
  });
  let ensured = 0;
  for (const rule of rules) {
    // after a brand.botName change the old rule is found by what follows the name, or the server gets a second set
    const suffix = rule.name.slice(theme.botName.length);
    const match =
      existing.find((current) => current.name === rule.name) ??
      existing.find((current) => current.creatorId === client.user?.id && current.name.endsWith(suffix) && current.triggerType === rule.triggerType) ??
      (singleTriggers.has(rule.triggerType)
        ? existing.find((current) => current.triggerType === rule.triggerType)
        : undefined);
    try {
      // a failed edit lands in the catch: creating anyway would leave a duplicate rule next to the old one
      if (match) {
        // a rule the owner made by hand (discord allows one per type) keeps its presets, allowed words and exemptions, every start
        await match.edit(
          mergeRule(rule, {
            triggerMetadata: match.triggerMetadata,
            exemptRoles: match.exemptRoles.map((role) => role.id),
            exemptChannels: match.exemptChannels.map((channel) => channel.id),
          }),
        );
      } else {
        await guild.autoModerationRules.create(rule);
      }
      ensured += 1;
    } catch (error) {
      console.error(`AutoMod rule "${rule.name}" could not be set up`, brief(error));
    }
  }
  console.log(`AutoMod rules ensured (${ensured}/${rules.length})`);
  if (ensured < rules.length) {
    await modLog(
      client,
      accents.gold,
      "AutoMod: some rules could not be set up",
      `${ensured} of ${rules.length} rules are in place. The bot needs the Manage Server permission for AutoMod, and Discord allows only 6 word rules per server. The bot's console has the details.`,
    );
  }
}

export const automodFeature: Feature = {
  register(client) {
    client.once(Events.ClientReady, () => {
      ensureRules(client).catch((error: unknown) => console.error("AutoMod setup failed", brief(error)));
    });
  },
};
