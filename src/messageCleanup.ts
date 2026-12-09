// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ChannelType,
  PermissionFlagsBits,
  type AnyThreadChannel,
  type Guild,
  type NewsChannel,
  type StageChannel,
  type TextChannel,
  type VoiceChannel,
  type Client,
} from "discord.js";
import { accents } from "./cards.ts";
import { brief } from "./events.ts";
import { channels } from "./guild.ts";
import { modLog } from "./modLog.ts";

const scanLimit = 100;

type ScannedChannel = TextChannel | NewsChannel | VoiceChannel | StageChannel | AnyThreadChannel;

async function scannableChannels(guild: Guild): Promise<ScannedChannel[]> {
  const threads = await guild.channels.fetchActiveThreads().catch(() => null);
  const textChannels = [...guild.channels.cache.values()].filter(
    (channel): channel is TextChannel | NewsChannel | VoiceChannel | StageChannel =>
      // voice and stage channels have a text chat too.
      channel.type === ChannelType.GuildText ||
      channel.type === ChannelType.GuildAnnouncement ||
      channel.type === ChannelType.GuildVoice ||
      channel.type === ChannelType.GuildStageVoice,
  );
  // ticket threads (private staff complaints included) are never cleaned, so they never reach message-logs.
  const openThreads = [...(threads?.threads.values() ?? [])].filter((thread) => thread.parentId !== channels.tickets);
  // only channels the bot can clean: every refused request counts toward Discord's invalid-request limit.
  const me = guild.members.me;
  const canClean = (channel: ScannedChannel) =>
    me !== null &&
    channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages]) === true;
  return [...textChannels, ...openThreads].filter(canClean);
}

/** not quiet on purpose: message-logs keeps one transcript per channel, honeypot, name guard and raid catches can be real
 * people staff let back */
export async function deleteMessagesOf(guild: Guild, userIds: string[], sinceMs?: number): Promise<number> {
  const wanted = new Set(userIds);
  const cutoff = sinceMs === undefined ? 0 : Date.now() - sinceMs;
  let deleted = 0;
  for (const channel of await scannableChannels(guild)) {
    const recent = await channel.messages.fetch({ limit: scanLimit }).catch(() => null);
    const own = recent?.filter((message) => wanted.has(message.author.id) && message.createdTimestamp >= cutoff);
    if (!own || own.size === 0) {
      continue;
    }
    const removed = await channel.bulkDelete(own, true).catch(() => null);
    deleted += removed?.size ?? 0;
    for (const message of own.values()) {
      if (!removed?.has(message.id)) {
        deleted += await message.delete().then(() => 1).catch(() => 0);
      }
    }
  }
  return deleted;
}

const hour = 60 * 60 * 1000;

/** one clean-up sweep for everyone caught within 5 seconds (a raid of 50 bots is one scan, not 50), and one sweep at a
 * time: a big server takes a minute per sweep, stacked ones would hold up every other request. extra runs when the
 * sweep starts and adds to its log */
export function cleanupBatch(title: string, extra: (ids: string[], client: Client) => string = () => ""): (client: Client, guild: Guild, userId: string) => void {
  const toClean = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let sweeping = false;
  const schedule = (client: Client, guild: Guild, userId: string): void => {
    toClean.add(userId);
    if (timer || sweeping) return;
    timer = setTimeout(() => {
      const ids = [...toClean];
      toClean.clear();
      timer = undefined;
      sweeping = true;
      const more = extra(ids, client);
      deleteMessagesOf(guild, ids, hour)
        // a raid's member list is long, the cut takes it rather than the counts
        .then((deleted) => modLog(client, accents.grey, title, `Messages from the last hour deleted: ${deleted}${more}\nMembers: ${ids.map((id) => `<@${id}>`).join(", ")}`))
        .catch((error: unknown) => console.error(`${title} failed`, brief(error)))
        .finally(() => {
          sweeping = false;
          // whoever was caught during the sweep gets the next one
          const next = toClean.values().next().value;
          if (next !== undefined) schedule(client, guild, next);
        });
    }, 5000);
  };
  return schedule;
}
