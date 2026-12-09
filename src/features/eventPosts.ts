// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  Events,
  GuildScheduledEventEntityType,
  GuildScheduledEventPrivacyLevel,
  GuildScheduledEventStatus,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  type Client,
} from "discord.js";
import { accents, card, cardFlags, text, timestamp, truncate } from "../cards.ts";
import { config } from "../config.ts";
import { all, one, run } from "../db.ts";
import { parseDuration } from "../duration.ts";
import { every } from "../events.ts";
import { channels, links, rankNames, roles } from "../guild.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isStaff } from "../permissions.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";

// /event makes a Discord event (shows at the top of the server with "Interested"), posts it in the events
// channel with an Event Ping, and pings again when it starts.
run(`CREATE TABLE IF NOT EXISTS event_posts (
  event_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  reminded INTEGER NOT NULL DEFAULT 0
)`);
// ping:False on /event must also stay quiet at the start; older rows had the ping
if (!one("SELECT 1 FROM pragma_table_info('event_posts') WHERE name = 'ping'")) {
  run("ALTER TABLE event_posts ADD COLUMN ping INTEGER NOT NULL DEFAULT 1");
}

interface EventPost {
  event_id: string;
  name: string;
  starts_at: number;
  reminded: number;
  ping: number;
}

const lastFetch = new Map<string, number>();

async function remindDue(client: Client): Promise<void> {
  // checks read the event's real time from Discord, so moving it in Discord's own event screen (earlier or later) just works.
  for (const post of all<EventPost>("SELECT * FROM event_posts WHERE reminded = 0")) {
    // only events starting within the hour are checked every 30 s, the rest every 15 min to catch a moved time
    const now = Date.now();
    if (post.starts_at - now > 60 * 60_000 && now - (lastFetch.get(post.event_id) ?? 0) < 15 * 60_000) {
      continue;
    }
    lastFetch.set(post.event_id, now);
    const guild = await client.guilds.fetch(config.guildId);
    let deleted = false;
    const event = await guild.scheduledEvents
      .fetch({ guildScheduledEvent: post.event_id, force: true })
      .catch((error: { code?: number }) => {
        deleted = error.code === RESTJSONErrorCodes.UnknownGuildScheduledEvent; // any other error: try again next check
        return null;
      });
    if (!event && !deleted) {
      continue;
    }
    // deleted, cancelled or already finished in Discord: never ping.
    if (!event || ![GuildScheduledEventStatus.Scheduled, GuildScheduledEventStatus.Active].includes(event.status)) {
      run("UPDATE event_posts SET reminded = 1 WHERE event_id = ?", post.event_id);
      lastFetch.delete(post.event_id);
      continue;
    }
    const startsAt = event.scheduledStartTimestamp ?? post.starts_at;
    if (startsAt > Date.now()) {
      if (startsAt !== post.starts_at) {
        run("UPDATE event_posts SET starts_at = ? WHERE event_id = ?", startsAt, post.event_id);
      }
      continue;
    }
    lastFetch.delete(post.event_id);
    run("UPDATE event_posts SET reminded = 1, starts_at = ? WHERE event_id = ?", startsAt, post.event_id);
    // the bot was offline at start time and the event is already over: a late "starting now" would be wrong.
    if (event.scheduledEndTimestamp && Date.now() > event.scheduledEndTimestamp) {
      continue;
    }
    const channel = await client.channels.fetch(channels.events);
    if (channel?.isSendable()) {
      await channel.send({
        content: `${post.ping ? `<@&${roles.eventPing}> ` : ""}**${post.name}** is starting now! ${event.url}`,
        allowedMentions: { roles: post.ping ? [roles.eventPing] : [] },
      });
    }
  }
}

export const eventPostsFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("event")
        .setDescription(`${rankNames.moderator} and up: announce an event`)
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addStringOption((o) => o.setName("name").setDescription("Event name, e.g. Movie night").setRequired(true).setMaxLength(100))
        .addStringOption((o) => o.setName("starts_in").setDescription("When it starts from now: 30m, 2h, 1d, 1d2h").setRequired(true))
        .addStringOption((o) => o.setName("about").setDescription("What happens, prizes, rules").setRequired(true).setMaxLength(1000))
        .addStringOption((o) => o.setName("length").setDescription("How long it lasts (default 1h)"))
        .addStringOption((o) => o.setName("where").setDescription(`Where (default: our first link, or ${theme.serverName})`).setMaxLength(100))
        .addBooleanOption((o) => o.setName("ping").setDescription("Ping the Event Ping role (default yes)"))
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        if (!isStaff(actor)) {
          throw new UserError(`Events are for ${rankNames.moderator} and up.`);
        }
        const startsIn = parseDuration(interaction.options.getString("starts_in", true));
        const length = parseDuration(interaction.options.getString("length") ?? "1h");
        if (!startsIn || startsIn > 60 * 86_400_000 || !length || length > 7 * 86_400_000) {
          throw new UserError("Times must look like 30m, 2h, 1d or 1d2h (start within 60 days, length up to 7 days).");
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const name = interaction.options.getString("name", true);
        const about = interaction.options.getString("about", true);
        const where = interaction.options.getString("where") ?? (links[0] && links[0].url.length <= 100 ? links[0].url : theme.serverName); // discord: event place max 100
        const startsAt = Date.now() + startsIn;
        const event = await actor.guild.scheduledEvents.create({
          name,
          description: about,
          scheduledStartTime: startsAt,
          scheduledEndTime: startsAt + length,
          privacyLevel: GuildScheduledEventPrivacyLevel.GuildOnly,
          entityType: GuildScheduledEventEntityType.External,
          entityMetadata: { location: where },
          reason: `Event by ${actor.user.tag}`,
        });
        const ping = interaction.options.getBoolean("ping") ?? true;
        run("INSERT INTO event_posts (event_id, name, starts_at, ping) VALUES (?, ?, ?, ?)", event.id, name, startsAt, ping ? 1 : 0);
        const channel = await interaction.client.channels.fetch(channels.events);
        if (channel?.isSendable()) {
          // without the ping there is nothing to send: an empty message is a refused request.
          if (ping) {
            await channel.send({ content: `<@&${roles.eventPing}>`, allowedMentions: { roles: [roles.eventPing] } }).catch(() => undefined);
          }
          await channel.send({
            components: [
              card(theme.color).addTextDisplayComponents(
                text(
                  `## 🎆 ${name}\n${about}\n\n` +
                    `**When:** ${timestamp(startsAt, "F")} (${timestamp(startsAt)})\n**Where:** ${where}\n**Host:** <@${actor.id}>\n\n` +
                    `Press **Interested** on the event to get a reminder: ${event.url}`,
                ),
              ),
            ],
            flags: cardFlags,
            allowedMentions: { parse: [] },
          });
        }
        await modLog(interaction.client, accents.blue, "Event created", `Name: ${truncate(name, 100)}\nBy: ${userLine(actor.id, actor.user.tag)}\nStarts: ${timestamp(startsAt, "f")}`);
        await interaction.editReply(`Event created: ${event.url}`);
      },
    },
  ],
  register(client) {
    client.once(Events.ClientReady, () => {
      every(30_000, "event reminders", () => remindDue(client));
      // done events are only kept a month
      every(86_400_000, "event posts prune", async () => {
        run("DELETE FROM event_posts WHERE reminded = 1 AND starts_at < ?", Date.now() - 30 * 86_400_000);
      });
    });
  },
};
