// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { ApplicationIntegrationType, EmbedType, Events, MessageFlags, type Client, type Embed, type GuildMember, type Message } from "discord.js";
import { accents, card, cardFlags, codeBlock, text } from "../cards.ts";
import { addCase, appealRow, appealWithin } from "../cases.ts";
import { config } from "../config.ts";
import { one, run } from "../db.ts";
import { listen, brief } from "../events.ts";
import { channels, isOn, moderationMode } from "../guild.ts";
import { modLog, userLine } from "../modLog.ts";
import { maskText } from "../pii.ts";
import { markQuietDelete } from "../quietDelete.ts";
import { isStaff, onTeam } from "../permissions.ts";
import { forgetSpam, isSilenced, spamKey, spamLimits, spamRuleLabels, trackMessage, type SpamHit } from "../spamGuard.ts";
import { theme } from "../theme.ts";
import type { Feature } from "../types.ts";
import { noteStaffPii, prepareDoxx, removeProxiedPii, runDoxx } from "./doxx.ts";
import { activeCount, warnWindow } from "./warn.ts";

// spam guard plus personal info (doxx) patterns, all rules, nothing leaves discord
const jailHintAt = 3;
const spamTimeoutLadderSeconds = [10, 60, 10 * 60, 30 * 60, 60 * 60];
const spamOffenseWindowMs = 24 * 60 * 60 * 1000;
const spamReasonPrefix = "Message guard: spam";
const spamSweepMs = 60 * 1000;

function describeSeconds(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} seconds`;
  }
  return seconds === 60 ? "1 minute" : `${seconds / 60} minutes`;
}

function previousSpamOffenses(userId: string): number {
  return (
    one<{ count: number }>(
      "SELECT COUNT(*) AS count FROM warnings WHERE user_id = ? AND removed_at IS NULL AND reason LIKE ? AND created_at > ?",
      userId,
      `${spamReasonPrefix}%`,
      Date.now() - spamOffenseWindowMs,
    )?.count ?? 0
  );
}

async function deleteSpam(client: Client, hit: SpamHit): Promise<number> {
  const byChannel = new Map<string, string[]>();
  for (const entry of hit.window) {
    byChannel.set(entry.channelId, [...(byChannel.get(entry.channelId) ?? []), entry.messageId]);
  }
  let deleted = 0;
  for (const [channelId, ids] of byChannel) {
    const channel = client.channels.cache.get(channelId) ?? (await client.channels.fetch(channelId).catch(() => null));
    if (!channel?.isTextBased() || channel.isDMBased()) {
      continue;
    }
    for (const id of ids) {
      markQuietDelete(id);
    }
    await channel
      .bulkDelete(ids, true)
      .then((removed) => {
        deleted += removed.size;
      })
      .catch((error: unknown) => console.error("Spam delete failed", brief(error)));
  }
  return deleted;
}

async function punishSpam(client: Client, message: Message<true>, member: GuildMember | null, hit: SpamHit, content: string): Promise<void> {
  const offenses = previousSpamOffenses(message.author.id);
  const timeoutSeconds = spamTimeoutLadderSeconds[Math.min(offenses, spamTimeoutLadderSeconds.length - 1)] ?? 60 * 60;
  const channelList = [...new Set(hit.window.map((entry) => `<#${entry.channelId}>`))].join(", ");
  const lines = [
    `Member: ${userLine(message.author.id, message.author.tag)}`,
    `Rule: ${spamRuleLabels[hit.rule]}${offenses > 0 ? `, offense ${offenses + 1} within 24 hours` : ""}`,
    `Channels: ${channelList}`,
  ];
  if (moderationMode === "observe") {
    lines.push(
      `Action: observe mode, no action (${hit.window.length} messages of the last ${spamLimits.repeatWindowMs / 1000} seconds)`,
      `Message: ${message.url}`,
      codeBlock(maskText(content), 1000),
    );
    await modLog(client, accents.gold, "Spam guard: please review", lines.join("\n"));
    return;
  }
  const done: string[] = [];
  const deleted = await deleteSpam(client, hit);
  done.push(`${deleted} of ${hit.window.length} messages of the last ${spamLimits.repeatWindowMs / 1000} seconds deleted`);
  const reason = `${spamReasonPrefix}, ${spamRuleLabels[hit.rule]}`;
  const id = run(
    "INSERT INTO warnings (user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?)",
    message.author.id,
    message.client.user.id,
    reason,
    Date.now(),
  );
  const count = activeCount(message.author.id);
  done.push(`warning #${id} (${count} active in ${warnWindow}${count >= jailHintAt ? ", consider Jail" : ""})`);
  let timedOut = false;
  const until = Date.now() + timeoutSeconds * 1000;
  if (member?.moderatable) {
    await member
      .timeout(timeoutSeconds * 1000, reason)
      .then(() => {
        timedOut = true;
        done.push(`timeout ${describeSeconds(timeoutSeconds)}`);
      })
      .catch(() => done.push("timeout failed"));
  } else {
    done.push("timeout not possible (role too high)");
  }
  // one case for the warning and its timeout, an accepted appeal undoes both
  const caseId = timedOut
    ? addCase("timeout", message.author.id, message.client.user.id, reason, id, Date.now(), until)
    : addCase("warn", message.author.id, message.client.user.id, reason, id);
  const notice = [
    "### Spam removed",
    `${theme.botName} removed your messages as spam (${spamRuleLabels[hit.rule]}).`,
    "This counts as a warning.",
    timedOut ? `You are timed out for ${describeSeconds(timeoutSeconds)}. More spam means longer timeouts.` : "",
    `Case #${caseId}`,
    `A mistake? Press **Appeal** ${appealWithin}.`,
  ]
    .filter((line) => line !== "")
    .join("\n");
  await message.author
    .send({
      components: [card(theme.color).addTextDisplayComponents(text(notice)).addActionRowComponents(appealRow(caseId))],
      flags: cardFlags,
      allowedMentions: { parse: [] },
    })
    .catch(() => done.push("DM closed"));
  lines.push(`Action: ${done.join(", ")}`, codeBlock(maskText(content), 1000));
  await modLog(client, accents.red, `Spam guard: messages removed (case #${caseId})`, lines.join("\n"));
}

function guardSpam(client: Client, message: Message<true>, content: string): boolean {
  const member = message.member;
  // ticket threads are private talks with the team (staff complaints included); pasting evidence twice is not spam.
  // every rank on the team is exempt, not just moderator and up
  if ((member && onTeam(member)) || (isOn("tickets") && message.channel.isThread() && message.channel.parentId === channels.tickets)) {
    return false;
  }
  const now = Date.now();
  if (isSilenced(message.author.id, now)) {
    if (moderationMode === "enforce") {
      markQuietDelete(message.id);
      void message.delete().catch(() => undefined);
      return true;
    }
    return false;
  }
  const hit = trackMessage(message.author.id, {
    messageId: message.id,
    channelId: message.channelId,
    key: spamKey(
      content,
      [...message.attachments.values()].map((file) => `${file.name}:${file.size}`),
    ),
    at: now,
  });
  if (!hit) {
    return false;
  }
  void punishSpam(client, message, member, hit, content).catch((error: unknown) => console.error("Spam action failed", brief(error)));
  return moderationMode === "enforce";
}

/** the text of rich embeds only: link previews are a site's text, not the member's */
export function embedText(embeds: readonly Embed[]): string[] {
  return embeds
    .filter((embed) => embed.data.type === undefined || embed.data.type === EmbedType.Rich)
    .flatMap((embed) => [embed.title, embed.description, embed.author?.name, embed.footer?.text, ...embed.fields.flatMap((field) => [field.name, field.value])])
    .filter((part): part is string => typeof part === "string");
}

/** every text a person sees in an app's components: text displays, button labels, select options and placeholders */
export function appLabels(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) =>
    typeof value === "string" ? (["content", "label", "placeholder", "description"].includes(key) ? [value] : []) : appLabels(value),
  );
}

/** what gets checked: a forward keeps its text in the snapshot and a poll in its question and answers, not in content */
function guardText(message: Message): string {
  const poll = message.poll;
  // a forum post's title shows above its first message, and the post's id is that message's id
  const title = message.channel.isThread() && message.id === message.channelId ? message.channel.name : undefined;
  return [
    title,
    message.content,
    // a forward shows the original's rich embeds too (from a webhook on the member's own server, say)
    ...[...message.messageSnapshots.values()].flatMap((snapshot) => [snapshot.content, ...embedText(snapshot.embeds)]),
    poll?.question.text,
    ...(poll ? poll.answers.map((answer) => answer.text) : []),
  ]
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .join("\n")
    .trim();
}

type AppMessage = Pick<Message, "author" | "applicationId" | "interactionMetadata">;

/** an app a member installed for themselves posts their text as its own reply, past every member check. it's the
 * installer's (runBy), not whoever pressed its button: a staff click must not make it staff text, and a member pressing
 * a staff member's app must not either (presser) */
export function appUsers(message: AppMessage, botId: string | undefined): { runBy?: string; presser?: string } {
  const owners = message.interactionMetadata?.authorizingIntegrationOwners;
  const installer = owners?.[ApplicationIntegrationType.GuildInstall] === undefined ? owners?.[ApplicationIntegrationType.UserInstall] : undefined;
  const runBy = message.author.bot && message.applicationId !== botId ? installer : undefined;
  return runBy ? { runBy, presser: message.interactionMetadata?.user.id } : {};
}

async function check(client: Client, message: Message, edited: boolean): Promise<void> {
  // proxy bots (pluralkit and the like) repost what a member typed through a webhook
  // followed-channel posts and other apps' command replies come through webhooks too, they're not a member's text
  const proxied = message.webhookId && message.applicationId !== client.user?.id && !message.interactionMetadata && !message.flags.has(MessageFlags.IsCrosspost);
  const { runBy, presser } = appUsers(message, client.user?.id);
  // a file named 93.184.216.34.txt shows it too, and so does an image's alt text (only for the doxx check: same names
  // would look like spam). discord turns spaces in file names into _, and "ip_93.184.216.34.png" would hide the ip.
  // a forward keeps the original's files in its snapshot
  const files = [message.attachments, ...[...message.messageSnapshots.values()].map((snapshot) => snapshot.attachments)].flatMap((list) =>
    list.map((file) => [file.name.replaceAll("_", " "), file.description ?? "", file.title ?? ""].join("\n")),
  );
  if (message.inGuild() && message.guildId === config.guildId && (proxied || runBy)) {
    // an app's reply often has no content at all, its text sits in embeds or a components v2 card.
    // a webhook's embeds are a feed's or an integration's text, only a proxy's content is the member's
    const cards = runBy ? [...embedText(message.embeds), ...appLabels(message.components.map((component) => component.toJSON()))] : [];
    const appText = [guardText(message), ...cards, ...files].filter((part) => part.trim() !== "").join("\n");
    // staff skip the guard when they type it themselves, their own app is no different. a member pressing a staff
    // member's app can make it post their text tho, so whoever pressed must be staff too
    const by = runBy ? await message.guild.members.fetch(runBy).catch(() => null) : null;
    const pressedBy = presser && presser !== runBy ? await message.guild.members.fetch(presser).catch(() => null) : by;
    if (by && isStaff(by) && pressedBy && isStaff(pressedBy)) {
      await noteStaffPii(client, message, by, appText);
      return;
    }
    await removeProxiedPii(client, message, appText, runBy, presser);
    return;
  }
  if (!message.inGuild() || message.guildId !== config.guildId || message.author.bot || message.webhookId || message.system) {
    return;
  }
  const content = guardText(message);
  if (!edited && moderationMode !== "off" && guardSpam(client, message, content)) {
    return;
  }
  const doxxText = [content, ...files].map((part) => part.trim()).filter((part) => part !== "").join("\n");
  if (doxxText === "") {
    return;
  }
  const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
  const doxx = prepareDoxx(message, member, doxxText, edited);
  if (doxx) {
    await runDoxx(client, message, member, doxx);
  } else {
    await noteStaffPii(client, message, member, doxxText);
  }
}

export const messageGuardFeature: Feature = {
  register(client) {
    listen(client, Events.MessageCreate, (message) => check(client, message, false));
    listen(client, Events.MessageUpdate, async (before, after) => {
      // another app's edit can change only its embeds or card, its content stays the same
      const otherApp = after.author?.bot && after.author.id !== client.user?.id;
      const sameCards = () => JSON.stringify([before.embeds, before.components]) === JSON.stringify([after.embeds, after.components]);
      if (!before.partial && before.content === after.content && (!otherApp || sameCards())) {
        return;
      }
      const message = after.partial ? await after.fetch().catch(() => null) : after;
      if (message) {
        await check(client, message, true);
      }
    });
    client.once(Events.ClientReady, () => {
      setInterval(() => forgetSpam(Date.now()), spamSweepMs).unref();
      console.log(`Message guard active (mode ${moderationMode})`);
    });
  },
};
