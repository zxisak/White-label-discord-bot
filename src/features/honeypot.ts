// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, RESTJSONErrorCodes, SnowflakeUtil, type Client, type GuildMember, type Message } from "discord.js";
import { accents, card, cardFlags, codeBlock, text, timestamp, truncate } from "../cards.ts";
import { addCase } from "../cases.ts";
import { all, getValue, run, setValue } from "../db.ts";
import { brief, every, listen } from "../events.ts";
import { channels, rankNames, roles } from "../guild.ts";
import { refreshCard, registerCard, type ManagedCard } from "../managedCards.ts";
import { cleanupBatch } from "../messageCleanup.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isAdmin, onTeam } from "../permissions.ts";
import { gulagRecord } from "../gulagStore.ts";
import { maskText } from "../pii.ts";
import { markQuietDelete } from "../quietDelete.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";
import { deleteWelcome } from "../welcomeStore.ts";
import { checkRelease, fetchOrGone, imprison, outranksMember, release } from "./gulag.ts";

// a trap channel at the top of the list: spam bots post in every channel they see, real members are told not to.
// anyone who is not staff and posts here goes to Jail, loses their last hour of messages, and staff get an alert.
const hour = 60 * 60 * 1000;
const countKey = "honeypot:caught";
const handling = new Set<string>(); // spam bots post several messages at once; act once per member
const caught = (): number => Number(getValue(countKey) ?? 0);

const warningCard: ManagedCard = {
  key: "honeypot",
  channelId: channels.honeypot,
  async render() {
    return {
      components: [
        card(theme.color).addTextDisplayComponents(
          text(
            "## Do not send messages here\n" +
              "This channel catches spam bots.\nAnyone who posts here goes to Jail, even for just \"hi\".\nTheir messages from the last hour are deleted.\n\n" +
              `-# Spam bots caught: ${caught()}`,
          ),
        ),
      ],
      files: [],
    };
  },
};

// what was caught without an alert, masked: the trap post itself never reaches message-logs. a code block of 1500 holds
// about 8 lines, the count says how many there really were
let quietCatches: string[] = [];
let quietCount = 0;

const scheduleCleanup = cleanupBatch("Honeypot clean-up", (ids, client) => {
  // bots' welcome cards go too
  for (const id of ids) {
    deleteWelcome(client, id).catch((error: unknown) => console.error("Honeypot welcome clean-up failed", brief(error)));
  }
  const [lines, count] = [quietCatches, quietCount];
  quietCatches = [];
  quietCount = 0;
  return count > 0 ? `\nCaught without a staff-chat alert (too many at once): ${count}. Their Jail logs are above. What they wrote:\n${codeBlock(lines.join("\n"), 1500)}` : "";
});

// one card refresh for everyone caught within 5 seconds, a raid of 50 bots would be 50 edits otherwise
let refreshTimer: NodeJS.Timeout | undefined;

function scheduleRefresh(client: Client): void {
  refreshTimer ??= setTimeout(() => {
    refreshTimer = undefined;
    refreshCard(client, "honeypot").catch((error: unknown) => console.error("Honeypot card refresh failed", brief(error)));
  }, 5000);
}

// decisions are only needed while the alert has buttons, a month is plenty
function pruneDecisions(now: number): void {
  for (const { key } of all<{ key: string }>("SELECT key FROM kv WHERE key LIKE 'honeypot:decided:%'")) {
    const messageId = key.split(":")[3] ?? "";
    if (!/^\d{17,20}$/u.test(messageId) || now - SnowflakeUtil.timestampFrom(messageId) > 30 * 24 * hour) {
      run("DELETE FROM kv WHERE key = ?", key);
    }
  }
}

// at most 5 staff-chat alerts a minute, so a raid doesn't bury staff-chat.
const alertTimes: number[] = [];
function alertAllowed(): boolean {
  const now = Date.now();
  while (alertTimes.length > 0 && now - alertTimes[0]! > 60_000) {
    alertTimes.shift();
  }
  if (alertTimes.length >= 5) {
    return false;
  }
  alertTimes.push(now);
  return true;
}

const alertButtons = (userId: string) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`honeypot:release:${userId}`).setStyle(ButtonStyle.Secondary).setLabel("Release (not a bot)"),
    new ButtonBuilder().setCustomId(`honeypot:ban:${userId}`).setStyle(ButtonStyle.Danger).setLabel("Ban"),
  );

async function alertStaff(client: Client, member: GuildMember, content: string, deleted: boolean): Promise<void> {
  const channel = await client.channels.fetch(channels.modChat).catch(() => null);
  if (!channel?.isSendable()) {
    return;
  }
  await channel.send({
    components: [
      card(accents.red).addTextDisplayComponents(
        text(
          `### Honeypot caught someone\n` +
            `Member: ${userLine(member.id, member.user.tag)}\n` +
            `Account made: ${timestamp(member.user.createdTimestamp)}` +
            (member.joinedTimestamp ? ` · Joined: ${timestamp(member.joinedTimestamp)}` : "") +
            (deleted
              ? "\nThey are in Jail now and their messages from the last hour are being deleted."
              : `\nThey are in Jail now. Their post in <#${channels.honeypot}> couldn't be deleted, their messages elsewhere from the last hour are being deleted.`) +
            (content ? `\nThey wrote:\n${codeBlock(maskText(content), 500)}` : "") +
            `\n-# A real person? Press Release. A spam bot? ${rankNames.admin} and up can press Ban.`,
        ),
      ),
      alertButtons(member.id),
    ],
    flags: cardFlags,
    allowedMentions: { parse: [] },
  });
}

let deleteWarned = false;

async function trap(client: Client, message: Message): Promise<void> {
  if (message.channelId !== channels.honeypot || !message.inGuild() || message.author.bot || message.webhookId || message.system) {
    return;
  }
  markQuietDelete(message.id);
  const deleted = await message.delete().then(
    () => true,
    (error: { code?: number }) => {
      if (error.code === RESTJSONErrorCodes.UnknownMessage) return true;
      // the doxx check skips this channel, so staff must know what's posted here stays up. once a run is enough
      const noRights = error.code === RESTJSONErrorCodes.MissingPermissions || error.code === RESTJSONErrorCodes.MissingAccess;
      if (noRights && !deleteWarned) {
        deleteWarned = true;
        void modLog(client, accents.gold, "Honeypot: post not deleted", `${theme.botName} needs Manage Messages in <#${channels.honeypot}>, what's posted there stays up.`);
      }
      return false;
    },
  );
  // only unknown member means they left, a discord hiccup isn't proof of that
  const member =
    message.member ??
    (await fetchOrGone(message.guild, message.author.id));
  if (!member) {
    // already left (spam bots often post and leave): still clean up what they posted.
    scheduleCleanup(client, message.guild, message.author.id);
    return;
  }
  if (onTeam(member)) {
    await modLog(client, accents.gold, "Honeypot: staff message removed", `Member: ${userLine(member.id, member.user.tag)}\nStaff are never jailed. ${deleted ? "Only the message was deleted." : "The message couldn't be deleted."}`);
    return;
  }
  if (handling.has(member.id)) {
    return;
  }
  handling.add(member.id);
  setTimeout(() => handling.delete(member.id), 60_000).unref();

  // jail (not a kick): staff can /release a real person. jail logs it to staff
  let failure = "";
  const jailed = await imprison(client, member, client.user?.id ?? null, "Posted in the do-not-post channel, which catches spam bots", null, false).then(
    () => true,
    (error: unknown) => {
      failure = brief(error).split("\n")[0] ?? "";
      return error instanceof UserError ? null : false; // null = already in Jail
    },
  );
  if (jailed === null) {
    return;
  }
  if (!jailed) {
    scheduleCleanup(client, message.guild, member.id);
    await modLog(client, accents.gold, "Honeypot: could not send to Jail", `Member: ${userLine(member.id, member.user.tag)}\nReason: ${failure}\nCheck them by hand.`);
    return;
  }
  setValue(countKey, String(caught() + 1));
  scheduleCleanup(client, message.guild, member.id);
  if (alertAllowed()) {
    await alertStaff(client, member, message.content, deleted);
  } else if (++quietCount <= 8) {
    quietCatches.push(`${member.user.tag}: ${truncate(maskText(message.content).replaceAll("\n", " "), 150)}`);
  }
  scheduleRefresh(client);
}

// release/Ban on the staff-chat alert. One decision per alert: the first click wins.
async function decide(interaction: Parameters<NonNullable<Feature["components"]>[number]["execute"]>[0], action: string, userId: string): Promise<void> {
  if (!interaction.isButton()) {
    return;
  }
  const actor = actingMember(interaction);
  const key = `honeypot:decided:${userId}:${interaction.message.id}`;
  if (getValue(key)) {
    throw new UserError("Someone already handled this.");
  }
  // an old alert must not act on someone already cleared, or on a later jail that has nothing to do with the trap
  const target = await fetchOrGone(actor.guild, userId);
  // the jail record stays when they leave, so a trapped bot that left can still be banned
  if (gulagRecord(userId)?.moderator_id !== interaction.client.user.id) {
    throw new UserError("They are not in the honeypot Jail any more. Use /release, /jail or a ban by hand if still needed.");
  }
  if (action === "release") {
    await checkRelease(actor, userId);
  } else if (action === "ban") {
    if (!isAdmin(actor)) {
      throw new UserError(`Only ${rankNames.admin} and up can ban.`);
    }
    // staff are never trapped, so the jail role they hold now is what gets compared
    if (target && (target.id === actor.id || !outranksMember(actor, target))) {
      throw new UserError("You can only ban members below your top role.");
    }
  } else {
    return;
  }
  if (getValue(key)) {
    throw new UserError("Someone already handled this.");
  }
  setValue(key, actor.id); // no await between the check above and this line
  let caseId = 0;
  try {
    // release/Ban can take longer than Discord's 3 s during a raid.
    await interaction.deferUpdate();
    if (action === "release") {
      await release(interaction.client, actor.guild, userId, actor.id, "Honeypot: a real person, released");
    } else {
      await actor.guild.members.ban(userId, { deleteMessageSeconds: 3600, reason: `Honeypot: spam bot, banned by ${actor.user.tag}` });
      caseId = addCase("ban", userId, actor.id, "Honeypot: spam bot");
      await modLog(interaction.client, accents.red, `Honeypot: banned (case #${caseId})`, `Member: ${userLine(userId)}\nBy: ${userLine(actor.id, actor.user.tag)}`);
    }
  } catch (error) {
    setValue(key, "");
    throw error;
  }
  const [box] = interaction.message.components;
  await interaction.editReply({
    components: [
      ...(box ? [box.toJSON()] : []),
      card(action === "ban" ? accents.red : accents.green).addTextDisplayComponents(
        text(action === "ban" ? `**Banned** by <@${actor.id}> (case #${caseId})` : `**Released** by <@${actor.id}>`),
      ),
    ],
    flags: cardFlags,
    allowedMentions: { parse: [] },
  });
}

export const honeypotFeature: Feature = {
  components: [
    {
      prefix: "honeypot",
      async execute(interaction, [action = "", userId = ""]) {
        if (!/^\d{17,20}$/u.test(userId)) {
          return;
        }
        await decide(interaction, action, userId);
      },
    },
  ],
  register(client) {
    registerCard(warningCard);
    listen(client, Events.MessageCreate, (message) => trap(client, message));
    // post the warning box and make sure the channel stays a trap, even if someone changed it: everyone sees it, members can post.
    // someone who just joined and has no Member role yet can't post, a lost newcomer saying "hi?" there would be jailed
    client.once(Events.ClientReady, async () => {
      if (!(await refreshCard(client, "honeypot"))) {
        console.error("Honeypot warning box could not be posted");
      }
      const channel = await client.channels.fetch(channels.honeypot).catch(() => null);
      if (!channel || channel.isDMBased() || !("permissionOverwrites" in channel)) {
        console.error("Honeypot channel is not available");
        return;
      }
      // each edit on its own: if the first fails the second still runs, and staff hear about it, not only the console
      const failed: string[] = [];
      const note = (what: string) => (error: unknown) => {
        console.error(`Honeypot permission edit failed (${what})`, brief(error));
        failed.push(what);
      };
      await channel.permissionOverwrites.edit(
        channel.guild.roles.everyone,
        {
          ViewChannel: true,
          ReadMessageHistory: true,
          SendMessages: false,
          AddReactions: false,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
          SendMessagesInThreads: false,
        },
        { reason: "Honeypot ready" },
      ).catch(note("the everyone role"));
      await channel.permissionOverwrites
        .edit(roles.member, { SendMessages: true, AttachFiles: true, EmbedLinks: true }, { reason: "Honeypot ready" })
        .catch(note("Member role"));
      if (failed.length > 0) {
        await modLog(
          client,
          accents.gold,
          "Honeypot: channel permissions could not be set",
          `The bot could not set who may post in <#${channel.id}> (${failed.join(", ")}). Give it Manage Channels and Manage Permissions there, then restart it.`,
        );
        return;
      }
      console.log("Honeypot ready");
    });
    client.once(Events.ClientReady, () => {
      every(24 * hour, "honeypot decision prune", async () => pruneDecisions(Date.now()));
    });
  },
};
