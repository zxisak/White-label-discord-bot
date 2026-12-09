// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ActionRowBuilder,
  AttachmentBuilder,
  AuditLogEvent,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Events,
  MediaGalleryBuilder,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SectionBuilder,
  StickerFormatType,
  ThumbnailBuilder,
  type Client,
  type ContainerBuilder,
  type GuildAuditLogsEntry,
  type Message,
  type PartialMessage,
} from "discord.js";
import { accents, card, cardText, text, timestamp, truncate } from "../cards.ts";
import { addCase, type CaseKind } from "../cases.ts";
import { all, one, run } from "../db.ts";
import { every, listen } from "../events.ts";
import { config } from "../config.ts";
import { channels, memberDividers, roles } from "../guild.ts";
import { attributeJoin } from "../invites.ts";
import { age, isDiscordCdn, isImage, isSnowflake, parseStoredFiles, type StoredFile } from "../logCards.ts";
import { forgetLogPost, modLog, oldLogPosts, sendLog, userLine } from "../modLog.ts";
import { maskText } from "../pii.ts";
import { isQuietDelete } from "../quietDelete.ts";
import type { Feature } from "../types.ts";

const retentionMs = 7 * 24 * 60 * 60 * 1000;
const logPostRetentionMs = 30 * 24 * 60 * 60 * 1000;

interface StoredMessage {
  id: string;
  channel_id: string;
  author_id: string;
  content: string;
  attachments: string;
  created_at: number;
}

// channels not every staff member can read (e.g. the Admin-only applications channel) never reach message-logs.
function staffCanRead(message: Message | PartialMessage): boolean {
  const channel = message.channel;
  if (!channel || channel.isDMBased()) {
    return false;
  }
  // a private thread is only for who's in it, even if staff can read the channel around it
  if (channel.type === ChannelType.PrivateThread) {
    return false;
  }
  const parent = channel.isThread() ? channel.parent : channel;
  // staff read through the Member role (most channels) or the Staff role (staff channels); either one is enough.
  const can = (roleId: string) => parent?.permissionsFor(roleId)?.has(PermissionFlagsBits.ViewChannel) === true;
  return can(roles.member) || can(roles.staff);
}

function tracked(message: Message | PartialMessage): boolean {
  // a thread under a log channel is part of that log
  const parentId = message.channel.isThread() ? message.channel.parentId : null;
  return (
    message.guildId === config.guildId &&
    ![channels.modLog, channels.messageLogs, channels.memberLogs].some((id) => id === message.channelId || id === parentId) &&
    message.author?.bot !== true &&
    // ticket threads are private threads, so no copies: the ticket keeps its own transcript, staff complaints stay private
    staffCanRead(message)
  );
}

// stickers ride along in the same list so a deleted sticker can be shown too
function attachmentList(message: Message | PartialMessage): StoredFile[] {
  return [
    ...[...message.attachments.values()].map((file) => ({ name: file.name, url: file.url, type: file.contentType ?? "", size: file.size })),
    ...[...message.stickers.values()].map((sticker) => ({
      name: sticker.name,
      url: sticker.url,
      type: sticker.format === StickerFormatType.Lottie ? "sticker/lottie" : "sticker",
      size: 0,
    })),
  ];
}

function store(message: Message): void {
  run(
    `INSERT OR REPLACE INTO messages (id, channel_id, author_id, content, attachments, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    message.id,
    message.channelId,
    message.author.id,
    message.content,
    JSON.stringify(attachmentList(message)),
    message.createdTimestamp,
  );
}

function stored(id: string): StoredMessage | undefined {
  return one<StoredMessage>("SELECT * FROM messages WHERE id = ?", id);
}

/** member text shown as plain quoted text: no fake headings, links or formatting, personal info masked */
export function quoted(value: string, max: number): string {
  const safe = cardText(maskText(value));
  if (safe.trim() === "") return "*(no text)*";
  // > on every line, >>> would quote the rest of the card too (the After part, the file list). escape and quote first,
  // then cut: both add characters and the card has to stay under discord's text limit
  return truncate(safe.replace(/^/gmu, "> "), max);
}

/** title line + "From / In" with the author's picture on the right */
function header(box: ContainerBuilder, client: Client, title: string, authorId: string, channelId: string, ...rest: string[]): ContainerBuilder {
  return withPicture(box, client, authorId, [`### ${title}\n**From:** <@${authorId}>  **In:** <#${channelId}>`, ...rest]);
}

function logButtons(authorId: string, jumpUrl: string, jumpLabel: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`log-uid:${authorId}`).setLabel("Get User ID").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setURL(jumpUrl).setLabel(jumpLabel).setStyle(ButtonStyle.Link),
  );
}

const footer = (authorId: string, messageId: string, at: number) => `-# Author: ${authorId} | Message ID: ${messageId} · ${timestamp(at, "f")}`;

const IMAGE_BUDGET = 9 * 1024 * 1024; // under discord's 10 MB per message for bots

// deleted files vanish from discord's servers soon after, so pictures are copied into the log right away
async function copyImages(files: StoredFile[]): Promise<AttachmentBuilder[]> {
  const copies: AttachmentBuilder[] = [];
  let left = IMAGE_BUDGET;
  for (const file of files.filter(isImage).slice(0, 4)) {
    if (!isDiscordCdn(file.url) || file.size > left) {
      continue;
    }
    try {
      const response = await fetch(file.url, { signal: AbortSignal.timeout(10_000), redirect: "error" });
      if (!response.ok || Number(response.headers.get("content-length") ?? 0) > left) {
        continue;
      }
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length > left) {
        continue;
      }
      left -= data.length;
      const ext = /\.(png|jpe?g|gif|webp)$/iu.exec(file.name)?.[1]?.toLowerCase() ?? "png";
      copies.push(new AttachmentBuilder(data, { name: `deleted-${copies.length}.${ext}` }));
    } catch {
      // gone already or too slow: the file name is still listed
    }
  }
  return copies;
}

async function logDelete(client: Client, message: Message | PartialMessage): Promise<void> {
  if (!tracked(message) || isQuietDelete(message.id)) {
    return;
  }
  const saved = stored(message.id);
  const authorId = saved?.author_id ?? message.author?.id;
  if (!authorId) {
    return;
  }
  const content = saved?.content ?? message.content;
  const kept = saved ? parseStoredFiles(saved.attachments) : message.partial ? [] : attachmentList(message);
  const stickers = kept.filter((file) => file.type.startsWith("sticker"));
  const files = kept.filter((file) => !file.type.startsWith("sticker"));
  const created = saved?.created_at ?? message.createdTimestamp;
  const images = await copyImages(files); // ticket threads never get here (tracked)
  const lines: string[] = [];
  if (content === null) {
    lines.push("*Text unknown (sent before the bot stored it)*");
  } else if (content.trim() || (images.length === 0 && stickers.length === 0)) {
    lines.push(quoted(content, 1800));
  }
  if (files.length > images.length) {
    lines.push(`**Files:** ${files.map((file) => `\`${truncate(maskText(file.name), 60).replaceAll("`", "'")}\``).join(", ")}`);
  }
  for (const sticker of stickers.slice(0, 3)) {
    lines.push(`**Sticker deleted:** \`${truncate(sticker.name, 40).replaceAll("`", "'")}\``);
  }
  // text sits next to the avatar so the card has no empty gap, pictures go under it
  const box = header(
    card(accents.red),
    client,
    images.length > 0 && !content ? "Image deleted" : "Message deleted",
    authorId,
    message.channelId,
    lines.join("\n"),
    footer(authorId, message.id, created ?? Date.now()),
  );
  if (images.length > 0) {
    // blurred: a deleted picture is often deleted for a reason
    box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(...images.map((image) => ({ media: { url: `attachment://${image.name}` }, spoiler: true }))));
  }
  for (const sticker of stickers.slice(0, 3)) {
    if (sticker.type === "sticker" && isDiscordCdn(sticker.url)) {
      box.addMediaGalleryComponents(new MediaGalleryBuilder().addItems({ media: { url: sticker.url } }));
    }
  }
  const jump = `https://discord.com/channels/${config.guildId}/${message.channelId}/${message.id}`;
  await sendLog(client, channels.messageLogs, [box, logButtons(authorId, jump, "Jump to Context")], images);
  run("DELETE FROM messages WHERE id = ?", message.id);
}

async function logEdit(
  client: Client,
  before: Message | PartialMessage,
  after: Message,
): Promise<void> {
  if (!tracked(after)) {
    return;
  }
  const previous = stored(after.id)?.content ?? (before.partial ? null : before.content);
  if (previous === after.content) {
    return;
  }
  store(after);
  const box = header(
    card(accents.gold),
    client,
    "Message edited",
    after.author.id,
    after.channelId,
    `**Before**\n${previous === null ? "*unknown (sent before the bot stored it)*" : quoted(previous, 1400)}\n**After**\n${quoted(after.content, 1400)}`,
    footer(after.author.id, after.id, after.editedTimestamp ?? Date.now()),
  );
  await sendLog(client, channels.messageLogs, [box, logButtons(after.author.id, after.url, "Jump to Message")]);
}

async function logBulkDelete(client: Client, allIds: string[], channelId: string): Promise<void> {
  const ids = allIds.filter((id) => !isQuietDelete(id));
  if (ids.length === 0) {
    return;
  }
  const rows = all<StoredMessage>(
    `SELECT * FROM messages WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at`,
    ...ids,
  );
  const transcript = rows
    .map((row) => `[${new Date(row.created_at).toISOString()}] ${row.author_id}: ${maskText(row.content)}`)
    .join("\n");
  const files = rows.length > 0
    ? [new AttachmentBuilder(Buffer.from(transcript, "utf8"), { name: "deleted_messages.txt" })]
    : [];
  await modLog(
    client,
    accents.red,
    "Messages bulk deleted",
    `Channel: <#${channelId}>\nCount: ${ids.length}, stored content for ${rows.length} (attached)`,
    files,
    channels.messageLogs,
  );
  run(`DELETE FROM messages WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
}

function change(entry: GuildAuditLogsEntry, key: string) {
  return entry.changes.find((item) => item.key === key);
}

/** "the <role> role" or "the roles <a>, <b>", like people say it */
function roleList(value: unknown): string {
  const items = Array.isArray(value) ? (value as { id: string }[]) : [];
  const names = items.map((role) => `<@&${role.id}>`);
  return names.length === 0 ? "" : names.length === 1 ? `the ${names[0]} role` : `the roles ${names.join(", ")}`;
}

/** member text with their picture on the right (join, leave, roles) */
// discord refuses a section without its picture, so an unknown picture falls back to plain text
function withPicture(box: ContainerBuilder, client: Client, userId: string, parts: string[], avatarUrl?: string): ContainerBuilder {
  const avatar = avatarUrl ?? client.users.cache.get(userId)?.displayAvatarURL({ extension: "png", size: 128 });
  // all the text beside the avatar (a section holds up to 3), so nothing sits in a gap under the picture
  const texts = parts.filter((part) => part.trim() !== "").slice(0, 3).map((part) => text(truncate(part, 3000)));
  return avatar
    ? box.addSectionComponents(new SectionBuilder().addTextDisplayComponents(...texts).setThumbnailAccessory(new ThumbnailBuilder().setURL(avatar)))
    : box.addTextDisplayComponents(...texts);
}

async function logAudit(client: Client, entry: GuildAuditLogsEntry): Promise<void> {
  const executor = entry.executorId ? userLine(entry.executorId, entry.executor?.tag) : "unknown";
  const target = entry.targetId ? userLine(entry.targetId) : "unknown";
  // another mod bot can put a member's words in here
  const reason = entry.reason ? `\nReason: ${cardText(entry.reason)}` : "";
  // the bot records its own kicks, bans and timeouts where it does them, so only staff's own get a case here
  const caseTag = (kind: CaseKind, until: number | null = null): string =>
    entry.targetId && entry.executorId !== client.user?.id
      ? ` (case #${addCase(kind, entry.targetId, entry.executorId, entry.reason ?? "No reason given", null, Date.now(), until)})`
      : "";
  // every kick, ban and timeout the bot does already posts its own card (raid, spam, doxx, name guard, honeypot,
  // appeals): a second card each would flood staff-logs in a raid
  const own = entry.executorId === client.user?.id;
  if (own && (entry.action === AuditLogEvent.MemberKick || entry.action === AuditLogEvent.MemberBanAdd || entry.action === AuditLogEvent.MemberUpdate)) {
    return;
  }
  switch (entry.action) {
    case AuditLogEvent.MemberKick:
      await modLog(client, accents.red, `Member kicked${caseTag("kick")}`, `Member: ${target}\nBy: ${executor}${reason}`);
      return;
    case AuditLogEvent.MemberBanAdd:
      await modLog(client, accents.red, `Member banned${caseTag("ban")}`, `Member: ${target}\nBy: ${executor}${reason}`);
      return;
    case AuditLogEvent.MemberBanRemove:
      await modLog(client, accents.green, "Member unbanned", `Member: ${target}\nBy: ${executor}${reason}`);
      return;
    case AuditLogEvent.MemberUpdate: {
      const timeout = change(entry, "communication_disabled_until");
      if (!timeout) {
        return;
      }
      const until = typeof timeout.new === "string" ? Date.parse(timeout.new) : null;
      await modLog(
        client,
        until ? accents.gold : accents.green,
        until ? `Member timed out${caseTag("timeout", until)}` : "Timeout removed",
        `Member: ${target}\nBy: ${executor}${until ? `\nUntil: ${timestamp(until, "f")}` : ""}${reason}`,
      );
      return;
    }
    case AuditLogEvent.MemberRoleUpdate: {
      if (entry.executorId === client.user?.id) {
        return;
      }
      const added = roleList(change(entry, "$add")?.new);
      const removed = roleList(change(entry, "$remove")?.new);
      const who = entry.targetId ? `<@${entry.targetId}>` : "Someone";
      const lines = [
        added ? `${who} was given ${added}` : "",
        removed ? `${who} was removed from ${removed}` : "",
      ].filter(Boolean);
      if (lines.length === 0 || !entry.targetId) {
        return;
      }
      await sendLog(client, channels.memberLogs, [
        withPicture(card(accents.blue), client, entry.targetId, [lines.join("\n") + reason, `-# By ${executor} · ID: ${entry.targetId} · ${timestamp(Date.now(), "f")}`]),
      ]);
      return;
    }
    default:
      await logServerChange(client, entry, executor, reason);
      return;
  }
}

// server changes (channels, roles, permissions, emojis, webhooks, bots, settings) go to staff-logs.
const serverActions = new Set<AuditLogEvent>([
  AuditLogEvent.GuildUpdate,
  AuditLogEvent.ChannelCreate, AuditLogEvent.ChannelUpdate, AuditLogEvent.ChannelDelete,
  AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete,
  AuditLogEvent.RoleCreate, AuditLogEvent.RoleUpdate, AuditLogEvent.RoleDelete,
  AuditLogEvent.EmojiCreate, AuditLogEvent.EmojiUpdate, AuditLogEvent.EmojiDelete,
  AuditLogEvent.StickerCreate, AuditLogEvent.StickerUpdate, AuditLogEvent.StickerDelete,
  AuditLogEvent.WebhookCreate, AuditLogEvent.WebhookUpdate, AuditLogEvent.WebhookDelete,
  AuditLogEvent.BotAdd, AuditLogEvent.IntegrationCreate, AuditLogEvent.IntegrationDelete,
  AuditLogEvent.AutoModerationRuleCreate, AuditLogEvent.AutoModerationRuleUpdate, AuditLogEvent.AutoModerationRuleDelete,
]);

function shortValue(value: unknown): string {
  if (value === undefined || value === null || value === "") {
    return "none";
  }
  const textValue = typeof value === "object" ? JSON.stringify(value) : String(value);
  // a sticker or channel name is member text too
  return cardText(truncate(textValue, 80));
}

async function logServerChange(client: Client, entry: GuildAuditLogsEntry, executor: string, reason: string): Promise<void> {
  if (!serverActions.has(entry.action) || entry.executorId === client.user?.id) {
    return;
  }
  const name = AuditLogEvent[entry.action].replace(/([a-z])([A-Z])/gu, "$1 $2");
  const target =
    entry.targetType === "Channel" && entry.targetId ? `<#${entry.targetId}> (\`${entry.targetId}\`)`
      : entry.targetType === "Role" && entry.targetId ? `<@&${entry.targetId}> (\`${entry.targetId}\`)`
        : entry.targetType === "User" && entry.targetId ? userLine(entry.targetId)
          : entry.targetId ? `\`${entry.targetId}\`` : "the server";
  const changes = entry.changes
    .slice(0, 8)
    .map((item) => `- ${item.key}: ${shortValue(item.old)} → ${shortValue(item.new)}`)
    .join("\n");
  const deleted = /Delete/u.test(name);
  await modLog(
    client,
    deleted ? accents.red : accents.blue,
    `Server: ${name}`,
    `Target: ${target}\nBy: ${executor}${changes ? `\nChanges:\n${changes}` : ""}${reason}`,
  );
}

// a name is member text: "# big", "**x**" or a hidden link must show as typed
const shownName = (name: string | null | undefined): string => (name ? cardText(name) : "none");

// errors that won't fix themselves: retrying them would block every post behind them forever
const sweepGiveUp = new Set<number>([
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.UnknownMessage,
  RESTJSONErrorCodes.MissingPermissions,
]);
// a channel permission mixup gets a week to be fixed, after that it would block the whole sweep
const accessGraceMs = 7 * 24 * 60 * 60_000;
const givesUp = (code: number | undefined, post: { posted_at: number }): boolean =>
  sweepGiveUp.has(code ?? 0) ||
  (code === RESTJSONErrorCodes.MissingAccess && post.posted_at < Date.now() - logPostRetentionMs - accessGraceMs);
const sweepCap = 1000;

// one at a time (posts this old can't be bulk deleted), batches until the backlog is gone, capped so one tick never runs for hours
async function sweepLogPosts(client: Client): Promise<void> {
  let done = 0;
  while (done < sweepCap) {
    const batch = oldLogPosts(Date.now() - logPostRetentionMs, 60);
    if (batch.length === 0) {
      return;
    }
    for (const post of batch) {
      const channel = await client.channels.fetch(post.channel_id).catch((error: { code?: number }) =>
        givesUp(error.code, post) ? ("gone" as const) : ("retry" as const),
      );
      if (channel === "retry") {
        // discord hiccup: try again next hour
        return;
      }
      if (channel !== "gone" && channel?.isTextBased() && !channel.isDMBased()) {
        const handled = await channel.messages.delete(post.message_id).then(
          () => true,
          (error: { code?: number }) => givesUp(error.code, post),
        );
        if (!handled) {
          // discord hiccup: keep the row and try again next hour
          return;
        }
      }
      // deleted, or it can't ever be: either way the row goes
      forgetLogPost(post.message_id);
      done += 1;
    }
  }
}

export const modLogFeature: Feature = {
  components: [
    {
      // "Get User ID": the id alone, easy to long-press and copy on a phone
      prefix: "log-uid",
      async execute(interaction, [userId]) {
        if (!isSnowflake(userId)) {
          return;
        }
        await interaction.reply({ content: userId, flags: MessageFlags.Ephemeral });
      },
    },
  ],
  register(client) {
    listen(client, Events.MessageCreate, async (message) => {
      if (tracked(message) && !message.system) {
        store(message);
      }
    });
    listen(client, Events.MessageUpdate, async (before, after) => {
      // no fetch for edits that are never logged
      if (!tracked(after)) return;
      const full = after.partial ? await after.fetch().catch(() => null) : after;
      if (full) {
        await logEdit(client, before, full);
      }
    });
    listen(client, Events.MessageDelete, async (message) => logDelete(client, message));
    listen(client, Events.MessageBulkDelete, async (messages, channel) => {
      if (channel.guildId === config.guildId) {
        await logBulkDelete(client, [...messages.values()].filter((message) => tracked(message)).map((message) => message.id), channel.id);
      }
    });
    listen(client, Events.GuildMemberAdd, async (member) => {
      if (member.guild.id !== config.guildId) {
        return;
      }
      const source = await attributeJoin(member);
      const via = source?.code
        ? `\nInvite: \`${source.code}\`${source.label ? ` (${source.label})` : ""}${source.inviterId ? ` by <@${source.inviterId}>` : ""}`
        : "\nInvite: unknown";
      const now = Date.now();
      const young = now - member.user.createdTimestamp < 7 * 86_400_000 ? "\n⚠️ **New account** (less than 7 days old)" : "";
      const body =
        `### Member joined\n<@${member.id}> \`${member.user.username}\`\n` +
        `**Account age:** ${age(member.user.createdTimestamp, now)}${young}${via.replace("\nInvite:", "\n**Invite:**")}`;
      await sendLog(client, channels.memberLogs, [
        withPicture(card(accents.green), client, member.id, [body, `-# ID: ${member.id} · ${timestamp(now, "f")}`], member.user.displayAvatarURL({ extension: "png", size: 128 })),
      ]);
    });
    listen(client, Events.GuildMemberRemove, async (member) => {
      if (member.guild.id !== config.guildId) {
        return;
      }
      const now = Date.now();
      const memberRoles = member.partial
        ? ""
        : member.roles.cache
            // divider roles are only looks, they'd just fill the list
            .filter((role) => role.id !== member.guild.id && role.id !== roles.staffDivider && !memberDividers.includes(role.id))
            .map((role) => `<@&${role.id}>`)
            .join(", ");
      const stayed = member.joinedTimestamp ? `\n**Was here for:** ${age(member.joinedTimestamp, now)}` : "";
      const body =
        `### Member left\n<@${member.id}> \`${member.user?.username ?? "unknown"}\`${stayed}` +
        (memberRoles ? `\n**Roles:** ${memberRoles}` : "");
      await sendLog(client, channels.memberLogs, [
        withPicture(card(accents.red), client, member.id, [body, `-# ID: ${member.id} · ${timestamp(now, "f")}`], member.user?.displayAvatarURL({ extension: "png", size: 128 })),
      ]);
      // leaves are only logged here in member-logs; welcome stays for welcomes.
    });
    listen(client, Events.GuildMemberUpdate, async (before, after) => {
      if (after.guild.id !== config.guildId || before.partial || before.nickname === after.nickname) {
        return;
      }
      await modLog(
        client,
        accents.blue,
        "Nickname changed",
        `Member: ${userLine(after.id, after.user.tag)}\nBefore: ${shownName(before.nickname)}\nAfter: ${shownName(after.nickname)}`,
        [],
        channels.memberLogs,
      );
    });
    listen(client, Events.UserUpdate, async (before, after) => {
      const guild = client.guilds.cache.get(config.guildId);
      if (before.partial || after.bot || !guild?.members.cache.has(after.id)) {
        return;
      }
      const lines = [
        before.username !== after.username ? `Username: ${shownName(before.username)} → ${shownName(after.username)}` : "",
        before.globalName !== after.globalName ? `Display name: ${shownName(before.globalName)} → ${shownName(after.globalName)}` : "",
        before.avatar !== after.avatar ? `Avatar changed: ${after.displayAvatarURL()}` : "",
      ].filter(Boolean);
      if (lines.length > 0) {
        await modLog(client, accents.blue, "Profile changed", `Member: ${userLine(after.id, after.tag)}\n${lines.join("\n")}`, [], channels.memberLogs);
      }
    });
    listen(client, Events.VoiceStateUpdate, async (before, after) => {
      if (after.guild.id !== config.guildId || before.channelId === after.channelId || after.member?.user.bot) {
        return;
      }
      const who = userLine(after.id, after.member?.user.tag);
      const [title, body] = !before.channelId
        ? ["Joined voice", `Member: ${who}\nChannel: <#${after.channelId}>`]
        : !after.channelId
          ? ["Left voice", `Member: ${who}\nChannel: <#${before.channelId}>`]
          : ["Moved voice", `Member: ${who}\nFrom: <#${before.channelId}>\nTo: <#${after.channelId}>`];
      await modLog(client, accents.grey, title, body, [], channels.memberLogs);
    });
    listen(client, Events.GuildAuditLogEntryCreate, async (entry, guild) => {
      if (guild.id === config.guildId) {
        await logAudit(client, entry);
      }
    });
    client.once(Events.ClientReady, () => {
      every(60 * 60 * 1000, "message retention", async () => {
        run("DELETE FROM messages WHERE created_at < ?", Date.now() - retentionMs);
      });
      every(60 * 60 * 1000, "message-logs retention", () => sweepLogPosts(client));
    });
  },
};
