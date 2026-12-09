// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { createHash } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  Events,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  type AnyThreadChannel,
  type Channel,
  type Client,
  type GuildMember,
  type Message,
} from "discord.js";
import { accents, card, cardFlags, cardText, codeBlock, divider, text, timestamp, truncate } from "../cards.ts";
import { addCase, appealRow, appealWithin } from "../cases.ts";
import { config } from "../config.ts";
import { all, changes, one, run } from "../db.ts";
import {
  decideDoxx,
  earlierMessages,
  laterMessages,
  forgetMessages,
  rememberMessage,
  signalLabels,
  splitMatches,
  type DoxxDecision,
} from "../doxx.ts";
import { every, listen } from "../events.ts";
import { channels, doxxMode, isOn, rankNames } from "../guild.ts";
import { gulagRecord } from "../gulagStore.ts";
import { modLog, userLine } from "../modLog.ts";
import { foldText, maskText, piiLabels, scanPii, type PiiKind, type PiiMatch } from "../pii.ts";
import { timeSpan } from "../duration.ts";
import { theme } from "../theme.ts";
import { actingMember, isOwner, isStaff } from "../permissions.ts";
import { markQuietDelete } from "../quietDelete.ts";
import { UserError, type Feature } from "../types.ts";
import { imprison, outranksMember } from "./gulag.ts";

// not jail: every jailed member shares it
const exemptChannels = new Set<string>([channels.modChat, channels.teamChat, channels.modLog, channels.recruitingReview]);
const maskedRetentionMs = 30 * 24 * 60 * 60 * 1000;
const decisionTimeoutMs = 24 * 60 * 60 * 1000;
const confirmedDecisions = new Set(["confirm", "warn", "timeout", "gulag"]);

interface Target {
  id: string;
  channelId: string;
}

interface DoxxPrep {
  // the copy staff see in the case card
  masked: string;
  matches: PiiMatch[];
  split: PiiMatch[];
  targets: Target[];
}

interface DoxxCase {
  id: number;
  user_id: string;
  channel_id: string;
  message_ids: string;
  kinds: string;
  signal: string;
  reveal: number | null;
  threat: number | null;
  masked: string;
  action: string;
  standing: number;
  timed_out: number;
  card_id: string | null;
  decision: string | null;
  decided_by: string | null;
  decided_at: number | null;
  created_at: number;
}

// with tickets off the old tickets id can be any channel, so its threads only skip the guard while tickets are on
const exemptIn = (channelId: string, parentId: string | null): boolean =>
  exemptChannels.has(channelId) || (isOn("tickets") && parentId === channels.tickets) || (parentId !== null && exemptChannels.has(parentId));

function exempt(message: Message<true>): boolean {
  return exemptIn(message.channelId, message.channel.isThread() ? message.channel.parentId : null);
}

export function prepareDoxx(message: Message<true>, member: GuildMember | null, content: string, edited: boolean): DoxxPrep | null {
  // the honeypot deletes a member's post itself, a case per spam bot would only flood staff-logs.
  // it skips apps and proxies tho, so removeProxiedPii still checks there
  if (doxxMode === "off" || (member && isStaff(member)) || exempt(message) || (isOn("honeypot") && message.channelId === channels.honeypot)) {
    return null;
  }
  const current = { id: message.id, channelId: message.channelId, content, at: message.createdTimestamp };
  // an edit can turn a later message into the second half too
  const earlier = edited ? earlierMessages(message.author.id, current) : rememberMessage(message.author.id, current);
  const later = edited ? laterMessages(message.author.id, current) : [];
  const split = splitMatches(earlier, current, later);
  const scan = scanPii(content);
  let masked = maskText(scan.text, scan.matches);
  if (split.matches.length > 0) {
    // the other half of a split value sits in this message unmatched ("Main Street, Springfield" after "123"),
    // so that piece is hidden and every digit goes too. by position, not by text: the same words elsewhere
    // aren't the value. from the end so earlier positions stay right; an overlapping piece hides only what's left of it
    const folded = foldText(content);
    let hidden = folded;
    let cut = folded.length;
    for (const part of [...split.parts].sort((a, b) => b.start - a.start)) {
      const end = Math.min(part.end, cut);
      if (folded.slice(part.start, end).trim() !== "") {
        hidden = `${hidden.slice(0, part.start)}[${piiLabels[part.kind]}]${hidden.slice(end)}`;
        cut = part.start;
      }
    }
    masked = maskText(hidden).replace(/\d/gu, "*");
  }
  return {
    masked,
    matches: scan.matches,
    split: split.matches,
    targets:
      split.messageIds.length > 0
        ? [...earlier, current, ...later].filter((entry) => split.messageIds.includes(entry.id)).map((entry) => ({ id: entry.id, channelId: entry.channelId }))
        : [{ id: message.id, channelId: message.channelId }],
  };
}

// an app that edits its card every few seconds would post a card per edit, so a message is noted once per set of hits.
// only a hash is kept: the found values are someone's personal info
const noted = new Map<string, string>();
function firstNote(messageId: string, matches: PiiMatch[]): boolean {
  const hits = createHash("sha256").update(matches.filter((match) => match.strong).map((match) => match.value).join("\n")).digest("base64");
  if (noted.get(messageId) === hits) return false;
  noted.delete(messageId);
  if (noted.size >= 1000) noted.delete(noted.keys().next().value ?? "");
  noted.set(messageId, hits);
  return true;
}

/** a webhook has no member to warn or jail: a sure hit is only removed (enforce) and shown to staff */
export async function removeProxiedPii(client: Client, message: Message<true>, content: string, runBy?: string, presser?: string): Promise<void> {
  if (doxxMode === "off" || exempt(message) || content === "") {
    return;
  }
  const scan = scanPii(content);
  if (!scan.matches.some((match) => match.strong)) {
    return;
  }
  // two events for one message (a link preview edit) or an app editing its card: one card per set of hits, posted by
  // the first event. a post the poster deleted while ours waited still gets its card
  const first = firstNote(message.id, scan.matches);
  let action = "Not deleted (observe mode).";
  if (doxxMode === "enforce") {
    // the message log must not keep a copy of it
    markQuietDelete(message.id);
    const gone = await message.delete().then(
      () => true,
      (error: { code?: number }) => (error.code === RESTJSONErrorCodes.UnknownMessage ? null : false),
    );
    action = gone === null ? "Already deleted." : gone ? "Deleted." : "Could not delete it (the bot needs Manage Messages there).";
    await hidePostTitle(message.channel, message.id);
  }
  if (!first) {
    return;
  }
  const pressedOther = presser !== undefined && presser !== runBy;
  await modLog(
    client,
    accents.red,
    runBy ? "Doxx guard: personal info in an app's reply" : "Doxx guard: personal info in a webhook message",
    `${runBy ? `App: ${cardText(message.author.username)}, used by ${userLine(runBy, "")}${pressedOther ? `, pressed by ${userLine(presser, "")}` : ""}` : `Webhook: ${cardText(message.author.username)}`}\nWhere: <#${message.channelId}>\n` +
      `Kinds: ${[...new Set(scan.matches.map((match) => piiLabels[match.kind]))].join(", ")}\n${action}\n` +
      `${!runBy ? "Proxy bots repost what a member typed, so check who sent the original." : pressedOther ? "Someone pressed another member's app and it posted their text." : "The member's own app posted it for them."}\n${codeBlock(maskText(scan.text, scan.matches), 800)}`,
  );
}

/** staff skip the guard (they handle these cases), but a rogue one must still leave a trace: a card, nothing deleted */
export async function noteStaffPii(client: Client, message: Message<true>, member: GuildMember | null, content: string): Promise<void> {
  if (doxxMode === "off" || !member || !isStaff(member) || exempt(message)) {
    return;
  }
  const scan = scanPii(content);
  if (!scan.matches.some((match) => match.strong) || !firstNote(message.id, scan.matches)) {
    return;
  }
  await modLog(
    client,
    accents.gold,
    "Doxx guard: staff posted what looks like personal info",
    `By: ${userLine(member.id, member.user.tag)}\nWhere: ${message.url}\n` +
      `Kinds: ${[...new Set(scan.matches.map((match) => piiLabels[match.kind]))].join(", ")}\nNot deleted (staff).`,
  );
}

function caseById(id: number): DoxxCase {
  const found = one<DoxxCase>("SELECT * FROM doxx_cases WHERE id = ?", id);
  if (!found) {
    throw new UserError("This doxx case is not known any more.");
  }
  return found;
}

function kindsLine(kinds: string[]): string {
  return kinds.length > 0 ? kinds.map((kind) => piiLabels[kind as PiiKind] ?? kind).join(", ") : "none";
}

const decisionLabels: Record<string, string> = {
  confirm: "confirmed, no further action",
  warn: "confirmed, warning",
  timeout: `confirmed, timeout ${timeSpan(decisionTimeoutMs)}`,
  gulag: "confirmed, Jail",
  false: "false alarm",
};

function caseCard(entry: DoxxCase, notes: string[] = []): ContainerBuilder {
  const ids = (JSON.parse(entry.message_ids) as Target[]).map((target) => target.id);
  const kinds = JSON.parse(entry.kinds) as string[];
  const accent = entry.decision === "false" ? accents.grey : entry.decision ? accents.green : entry.standing ? accents.gold : accents.red;
  const jump = entry.standing ? ` [Jump](https://discord.com/channels/${config.guildId}/${entry.channel_id}/${ids[ids.length - 1] ?? ""})` : "";
  const lines = [
    `## Doxx guard case #${entry.id}${doxxMode === "observe" ? " (observe mode)" : ""}`,
    `Member: ${userLine(entry.user_id)}`,
    `Channel: <#${entry.channel_id}>${jump}${ids.length > 1 ? `, ${ids.length} messages` : ""}`,
    `Signal: ${signalLabels[entry.signal as keyof typeof signalLabels] ?? entry.signal}`,
    `Found: ${kindsLine(kinds)}`,
    `Action: ${entry.action}`,
    `Sent: ${timestamp(entry.created_at)}`,
  ];
  const container = card(accent)
    .addTextDisplayComponents(text(lines.join("\n")))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(entry.masked === "" ? "*(masked copy expired)*" : codeBlock(entry.masked, 1200)));
  if (entry.decision) {
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text(`Decision: ${decisionLabels[entry.decision] ?? entry.decision} by <@${entry.decided_by ?? ""}> ${timestamp(entry.decided_at ?? Date.now())}`),
      );
  }
  if (notes.length > 0) {
    container.addTextDisplayComponents(text(`-# ${notes.join(", ")}`));
  }
  if (!entry.decision) {
    const first = new ActionRowBuilder<ButtonBuilder>();
    if (entry.standing) {
      first.addComponents(new ButtonBuilder().setCustomId(`doxx:delete:${entry.id}`).setStyle(ButtonStyle.Danger).setLabel("Delete"));
    }
    first.addComponents(
      new ButtonBuilder().setCustomId(`doxx:confirm:${entry.id}`).setStyle(ButtonStyle.Secondary).setLabel("Real, no action"),
      new ButtonBuilder().setCustomId(`doxx:warn:${entry.id}`).setStyle(ButtonStyle.Primary).setLabel("Warn"),
      new ButtonBuilder().setCustomId(`doxx:timeout:${entry.id}`).setStyle(ButtonStyle.Primary).setLabel("Timeout 24h"),
      new ButtonBuilder().setCustomId(`doxx:gulag:${entry.id}`).setStyle(ButtonStyle.Danger).setLabel("Jail"),
    );
    const second = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`doxx:false:${entry.id}`)
        .setStyle(ButtonStyle.Success)
        .setLabel(entry.timed_out ? "False alarm (lift timeout)" : "False alarm"),
    );
    container.addActionRowComponents(first, second);
  }
  return container;
}

async function deleteMessages(client: Client, targets: Target[]): Promise<number> {
  let deleted = 0;
  for (const target of targets) {
    const channel = await client.channels.fetch(target.channelId).catch(() => null);
    if (!channel?.isTextBased() || channel.isDMBased()) {
      continue;
    }
    markQuietDelete(target.id);
    deleted += await channel.messages.delete(target.id).then(() => 1).catch(() => 0);
    await hidePostTitle(channel, target.id);
  }
  return deleted;
}

/** a forum post's title stays when its first message goes: rename and lock the post, the replies stay */
async function hidePostTitle(channel: Channel, messageId: string): Promise<boolean> {
  if (!channel.isThread() || channel.id !== messageId) {
    return false;
  }
  const renamed = await channel.setName("Removed: personal info", "Doxx guard").then(() => true, () => false);
  await channel.setLocked(true, "Doxx guard").catch(() => undefined);
  return renamed;
}

/** a thread title shows in the channel list for everyone, and its owner can rename it any time */
async function checkThreadName(client: Client, thread: AnyThreadChannel): Promise<void> {
  if (doxxMode === "off" || thread.guildId !== config.guildId || exemptIn(thread.id, thread.parentId) || thread.ownerId === client.user?.id) {
    return;
  }
  const scan = scanPii(thread.name);
  if (!scan.matches.some((match) => match.strong)) {
    return;
  }
  const owner = thread.ownerId ? await thread.guild.members.fetch(thread.ownerId).catch(() => null) : null;
  if (owner && isStaff(owner)) {
    return;
  }
  let action = "Not renamed (observe mode).";
  if (doxxMode === "enforce") {
    action = (await hidePostTitle(thread, thread.id)) ? "Renamed and locked." : "Could not rename it (the bot needs Manage Threads there).";
  }
  await modLog(
    client,
    accents.red,
    "Doxx guard: personal info in a thread title",
    `Owner: ${thread.ownerId ? userLine(thread.ownerId, owner?.user.tag) : "unknown"}\nWhere: <#${thread.id}>\n` +
      `Kinds: ${[...new Set(scan.matches.map((match) => piiLabels[match.kind]))].join(", ")}\n${action}\n${codeBlock(maskText(scan.text, scan.matches), 300)}`,
  );
}

function describeAction(decision: DoxxDecision, removed: boolean): string {
  if (doxxMode === "observe") {
    return decision.remove ? "observe mode, would delete" : "observe mode, review only";
  }
  return removed ? "deleted" : decision.remove ? "delete failed" : "left standing for review";
}

export async function runDoxx(
  client: Client,
  message: Message<true>,
  member: GuildMember | null,
  prep: DoxxPrep,
): Promise<boolean> {
  const allMatches = [...prep.matches, ...prep.split];
  const decision = decideDoxx(allMatches);
  if (!decision) {
    return false;
  }
  // staff already decided this message: an edit opens a new case only when it's strong and the info in it changed
  const note = message.attachments.size > 0 ? ` (+${message.attachments.size} attachment(s), only the file names checked)` : "";
  const masked = prep.masked + note;
  const decided = all<{ masked: string }>("SELECT masked FROM doxx_cases WHERE decision IS NOT NULL AND message_ids LIKE ?", `%"id":"${message.id}"%`);
  if (decided.length > 0 && (decision.signal === "weak" || decided.some((row) => row.masked === masked))) {
    return false;
  }
  const enforce = doxxMode === "enforce";
  let removed = false;
  if (enforce && decision.remove) {
    const deleted = await deleteMessages(client, prep.targets);
    removed = deleted > 0;
    forgetMessages(message.author.id);
    if (removed) {
      const kinds = [...new Set(allMatches.map((match) => piiLabels[match.kind]))].join(", ") || "personal info";
      const body = `### Personal info removed\nYour message in #${message.channel.name} was removed because it had ${kinds} in it.\nPersonal info is not allowed in public channels.\nNeed to share it with staff? ${isOn("tickets") ? "Open a ticket." : "Ask a staff member."}`;
      await message.author
        .send({ components: [card(theme.color).addTextDisplayComponents(text(body))], flags: cardFlags, allowedMentions: { parse: [] } })
        .catch(() => undefined);
    }
  }
  const kinds = [...new Set(allMatches.map((match) => match.kind))];
  // every edit of a flagged message would open a fresh case, so an open case for it gets updated instead
  const open = one<DoxxCase>("SELECT * FROM doxx_cases WHERE decision IS NULL AND message_ids LIKE ? ORDER BY id DESC LIMIT 1", `%"id":"${message.id}"%`);
  let id: number;
  if (open) {
    const oldTargets = JSON.parse(open.message_ids) as Target[];
    const targets = [...oldTargets, ...prep.targets.filter((target) => !oldTargets.some((old) => old.id === target.id))];
    id = open.id;
    run(
      "UPDATE doxx_cases SET message_ids = ?, kinds = ?, signal = ?, masked = ?, action = ?, standing = ?, timed_out = ? WHERE id = ?",
      JSON.stringify(targets),
      JSON.stringify([...new Set([...(JSON.parse(open.kinds) as string[]), ...kinds])]),
      open.signal === "strong" ? "strong" : decision.signal,
      masked,
      describeAction(decision, removed),
      removed ? 0 : 1,
      open.timed_out,
      id,
    );
  } else {
    id = run(
      `INSERT INTO doxx_cases (user_id, channel_id, message_ids, kinds, signal, reveal, threat, masked, action, standing, timed_out, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      message.author.id,
      message.channelId,
      JSON.stringify(prep.targets),
      JSON.stringify(kinds),
      decision.signal,
      null,
      null,
      masked,
      describeAction(decision, removed),
      removed ? 0 : 1,
      0,
      Date.now(),
    );
  }
  const channel = await client.channels.fetch(channels.modLog);
  if (channel?.isSendable()) {
    const components = [caseCard(caseById(id))];
    const oldCard = open?.card_id ? await channel.messages.fetch(open.card_id).catch(() => null) : null;
    const edited = oldCard ? await oldCard.edit({ components, allowedMentions: { parse: [] } }).then(() => true, () => false) : false;
    if (!edited) {
      const sent = await channel.send({ components, flags: cardFlags, allowedMentions: { parse: [] } });
      run("UPDATE doxx_cases SET card_id = ? WHERE id = ?", sent.id, id);
    }
  }
  return removed;
}

async function decide(client: Client, actor: GuildMember, entry: DoxxCase, action: string): Promise<string[]> {
  const notes: string[] = [];
  const guild = await client.guilds.fetch(config.guildId);
  const target = await guild.members.fetch(entry.user_id).catch(() => null);
  if (action === "delete") {
    const deleted = await deleteMessages(client, JSON.parse(entry.message_ids) as Target[]);
    run("UPDATE doxx_cases SET standing = 0, action = ? WHERE id = ?", `${entry.action}, deleted by hand`, entry.id);
    notes.push(deleted > 0 ? `deleted by <@${actor.id}>` : "message already gone");
    return notes;
  }
  if (action === "warn" || action === "timeout" || action === "gulag") {
    // confirmed means it can't stay up, and a decided card has no Delete button left
    if (entry.standing) {
      const deleted = await deleteMessages(client, JSON.parse(entry.message_ids) as Target[]);
      run("UPDATE doxx_cases SET standing = 0, action = ? WHERE id = ?", `${entry.action}, deleted by hand`, entry.id);
      notes.push(deleted > 0 ? "message deleted" : "message already gone");
    }
    const reason = `Doxx guard case #${entry.id}: personal data of another person`;
    const warningId = run(
      "INSERT INTO warnings (user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?)",
      entry.user_id,
      actor.id,
      reason,
      Date.now(),
    );
    notes.push("warning added");
    // timeout before the dm, so one dm and one case number cover both
    let timedOut = false;
    const until = Date.now() + decisionTimeoutMs;
    if (action === "timeout") {
      if (target?.moderatable) {
        timedOut = await target.timeout(decisionTimeoutMs, `Doxx guard case #${entry.id}`).then(() => true, () => false);
        notes.push(timedOut ? `timeout ${timeSpan(decisionTimeoutMs)}` : "timeout failed");
      } else {
        notes.push(target ? "timeout not possible (role too high)" : "member has left");
      }
    }
    const caseId = timedOut
      ? addCase("timeout", entry.user_id, actor.id, reason, warningId, Date.now(), until)
      : addCase("warn", entry.user_id, actor.id, reason, warningId);
    notes.push(`case #${caseId}`);
    await target
      ?.send({
        components: [
          card(theme.color)
            .addTextDisplayComponents(
              text(
                `### Warning\nYou got a warning on the ${theme.serverName} Discord.\nReason: you posted personal info.\n` +
                  (timedOut ? `You are timed out for ${timeSpan(decisionTimeoutMs)}.\n` : "") +
                  `Do it again and you can be banned.\nCase #${caseId}\nThink it is wrong? Press **Appeal** ${appealWithin}.`,
              ),
            )
            .addActionRowComponents(appealRow(caseId)),
        ],
        flags: cardFlags,
        allowedMentions: { parse: [] },
      })
      .catch(() => notes.push("DM closed"));
  }
  if (action === "gulag") {
    if (!target) {
      notes.push("member has left");
    } else if (gulagRecord(target.id)) {
      notes.push("already in Jail");
    } else {
      await imprison(client, target, actor.id, `Posted someone's personal info (doxx guard case #${entry.id})`, null)
        .then(() => notes.push("sent to Jail"))
        .catch((error: unknown) => notes.push(`Jail failed (${error instanceof Error ? error.message : String(error)})`));
    }
  }
  // cases from an older copy of the bot can still hold a timeout, lift it
  if (action === "false" && entry.timed_out && target?.moderatable) {
    await target.timeout(null, `Doxx guard case #${entry.id}: false alarm`).then(() => notes.push("timeout lifted")).catch(() => notes.push("lifting the timeout failed"));
  }
  return notes;
}

function statsReply(): string {
  const since = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const rows = all<{ kinds: string; signal: string; decision: string | null }>(
    "SELECT kinds, signal, decision FROM doxx_cases WHERE created_at > ?",
    since,
  );
  const perClass = new Map<string, { confirmed: number; falseAlarm: number; open: number }>();
  for (const row of rows) {
    const kinds = JSON.parse(row.kinds) as string[];
    for (const key of kinds.length > 0 ? kinds : [row.signal]) {
      const entry = perClass.get(key) ?? { confirmed: 0, falseAlarm: 0, open: 0 };
      if (row.decision === null) {
        entry.open += 1;
      } else if (row.decision === "false") {
        entry.falseAlarm += 1;
      } else if (confirmedDecisions.has(row.decision)) {
        entry.confirmed += 1;
      }
      perClass.set(key, entry);
    }
  }
  const lines = [...perClass.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, entry]) => {
      const decided = entry.confirmed + entry.falseAlarm;
      const precision = decided > 0 ? `${Math.round((entry.confirmed / decided) * 100)}%` : "n/a";
      const label = piiLabels[key as PiiKind] ?? signalLabels[key as keyof typeof signalLabels] ?? key;
      return `- ${label}: ${entry.confirmed} confirmed, ${entry.falseAlarm} false alarm, ${entry.open} open, precision ${precision}`;
    });
  return truncate(`**Doxx guard, last 90 days: ${rows.length} case(s), mode ${doxxMode}**\n${lines.join("\n") || "No cases yet."}`, 1900);
}

function testReply(content: string): string {
  const scan = scanPii(content);
  const matches = scan.matches;
  const lines = [`Masked: ${codeBlock(maskText(scan.text, matches), 800)}`, `Found: ${matches.map((match) => `${piiLabels[match.kind]}${match.strong ? "" : " (weak)"}`).join(", ") || "none"}`];
  const decision = decideDoxx(matches);
  lines.push(
    decision
      ? `Decision: ${signalLabels[decision.signal]}, ${decision.remove ? "delete" : "review only"}`
      : "Decision: no case",
  );
  return lines.join("\n");
}

export const doxxFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("doxx")
        .setDescription("Doxx guard: statistics and tests")
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand((sub) => sub.setName("stats").setDescription("Confirmed cases and false alarms per data class"))
        .addSubcommand((sub) =>
          sub
            .setName("test")
            .setDescription("Server owner only: show how a text would be judged, without any action")
            .addStringOption((option) => option.setName("text").setDescription("Text to test").setRequired(true).setMaxLength(1500)),
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        const sub = interaction.options.getSubcommand();
        if (sub === "test" && !isOwner(actor)) {
          throw new UserError("Only the owner can use /doxx test.");
        }
        if (!isStaff(actor)) {
          throw new UserError(`Only ${rankNames.moderator} and up can use /doxx.`);
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const content = sub === "stats" ? statsReply() : testReply(interaction.options.getString("text", true));
        await interaction.editReply({ content, allowedMentions: { parse: [] } });
      },
    },
  ],
  components: [
    {
      prefix: "doxx",
      async execute(interaction, [action = "", rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const actor = actingMember(interaction);
        if (!isStaff(actor)) {
          throw new UserError(`Only ${rankNames.moderator} and up can decide doxx cases.`);
        }
        const entry = caseById(Number(rawId));
        if (entry.decision) {
          throw new UserError("This case was already decided.");
        }
        if (action !== "delete" && entry.user_id === actor.id) {
          throw new UserError("You can't decide your own case.");
        }
        if (action === "warn" || action === "timeout" || action === "gulag") {
          const target = await actor.guild.members.fetch(entry.user_id).catch(() => null);
          if (target && (target.id === actor.id || !outranksMember(actor, target))) {
            throw new UserError("You can only act on members whose top role is below yours.");
          }
        }
        if (action !== "delete") {
          // claim the case in one statement so two clicks at once (even the same person's) can't both act.
          if (changes("UPDATE doxx_cases SET decision = ?, decided_by = ?, decided_at = ? WHERE id = ? AND decision IS NULL", action, actor.id, Date.now(), entry.id) !== 1) {
            throw new UserError("Already decided.");
          }
        }
        await interaction.deferUpdate();
        const notes = await decide(interaction.client, actor, entry, action);
        await interaction.editReply({ components: [caseCard(caseById(entry.id), notes)], flags: cardFlags, allowedMentions: { parse: [] } });
        if (action !== "delete") {
          await modLog(
            interaction.client,
            action === "false" ? accents.grey : accents.green,
            `Doxx guard case #${entry.id} decided`,
            `Decision: ${decisionLabels[action] ?? action}\nBy: ${userLine(actor.id, actor.user.tag)}${notes.length > 0 ? `\nNotes: ${notes.join(", ")}` : ""}`,
          );
        }
      },
    },
  ],
  register(client) {
    // a forum post's first title comes with its first message (messageGuard), a later rename and other threads only come here
    listen(client, Events.ThreadCreate, async (thread, newlyCreated) => {
      if (!newlyCreated) return;
      // the parent may not be cached yet
      const parent = thread.parent ?? (thread.parentId ? await thread.guild.channels.fetch(thread.parentId).catch(() => null) : null);
      if (!parent?.isThreadOnly()) {
        await checkThreadName(client, thread);
      }
    });
    listen(client, Events.ThreadUpdate, async (before, after) => {
      if (before.name !== after.name) {
        await checkThreadName(client, after);
      }
    });
    client.once(Events.ClientReady, () => {
      every(60 * 60 * 1000, "doxx case retention", async () => {
        const cutoff = Date.now() - maskedRetentionMs;
        // the database copy goes all at once, however many there are; only the card edits are paced
        run("UPDATE doxx_cases SET masked = '' WHERE created_at < ? AND masked != ''", cutoff);
        const expired = all<{ id: number; card_id: string }>("SELECT id, card_id FROM doxx_cases WHERE created_at < ? AND card_id IS NOT NULL LIMIT 100", cutoff);
        const channel = expired.length > 0 ? await client.channels.fetch(channels.modLog).catch(() => null) : null;
        if (!channel?.isTextBased()) return;
        for (const { id, card_id: cardId } of expired) {
          // the card in staff-logs holds the same copy, so it goes there too. a failed edit keeps the id for the next hour
          const done = await channel.messages.fetch(cardId).then(
            (card) => card.edit({ components: [caseCard(caseById(id))], allowedMentions: { parse: [] } }).then(() => true, () => false),
            (error: { code?: number }) => error.code === RESTJSONErrorCodes.UnknownMessage,
          );
          if (done) run("UPDATE doxx_cases SET card_id = NULL WHERE id = ?", id);
        }
      });
    });
  },
};
