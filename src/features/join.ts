// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  Events,
  GuildMemberFlags,
  type Client,
  type GuildMember,
} from "discord.js";
import { accents, card, cardFlags, divider, headerImage, text } from "../cards.ts";
import { config } from "../config.ts";
import { getValue, setValue } from "../db.ts";
import { every, listen, sleep, brief } from "../events.ts";
import { accounts, channels, isOn, links, locale, memberDividers, moderationMode, newsOnlyDm, roles, websiteUrl } from "../guild.ts";
import { gulagRecord } from "../gulagStore.ts";
import { pruneInviteJoins } from "../invites.ts";
import { joinLimits, pruneJoinSpam, trackJoin } from "../joinGuard.ts";
import { deleteMessagesOf } from "../messageCleanup.ts";
import { modLog, userLine } from "../modLog.ts";
import { addRaidMember, isRaidMember, raidActive, raidLimits, raidUntil, rememberCommunity, setInvitesPaused, trackRaidJoin } from "../raidGuard.ts";
import { onTeam } from "../permissions.ts";
import { deleteWelcome, pruneWelcomes, storeWelcome } from "../welcomeStore.ts";
import { isVerified, sendLinkDm } from "../verifyPrompt.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";

async function welcome(client: Client, member: GuildMember): Promise<void> {
  const channel = await client.channels.fetch(channels.welcome);
  if (!channel?.isSendable()) {
    console.error("Welcome channel is not available");
    return;
  }
  const header = headerImage("header_welcome.png", `Welcome to ${theme.serverName}`);
  const container = card(theme.color);
  if (header) {
    container.addMediaGalleryComponents(header.gallery);
  }
  // AGENT-ASK(welcome)
  // Ask: what should a new member do first? Anything to read, pick or say? Any channel they should know about?
  // Then: change the "Start here" lines below. Keep it to about 5 short lines; every channel in it must be in guild.json.
  container
    .addTextDisplayComponents(
      text(
        `## Welcome to ${theme.serverName}, <@${member.id}>\n` +
          `You are member **#${member.guild.memberCount.toLocaleString(locale)}**.`,
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        "### Start here\n" +
          `- Read the rules in <#${channels.rules}>\n` +
          "- Pick what you want to see and your pings in <id:customize>\n" +
          `- Questions? Ask in <#${channels.help}>.${isOn("bugReports") ? ` Bugs? <#${channels.bugReports}>` : ""}\n` +
          (isOn("applications") ? `- Want to be staff? Apply in <#${channels.recruiting}>\n` : "") +
          `- Say hi in <#${channels.general}>`,
      ),
    );
  // a row holds 5 buttons: the website plus the first links
  const buttons = [
    ...(websiteUrl ? [{ label: "Website", url: websiteUrl }] : []),
    ...links,
  ].slice(0, 5).map((link) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(link.label).setURL(link.url));
  if (buttons.length > 0) {
    container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));
  }
  const sent = await channel.send({
    components: [container],
    files: header ? [header.file] : [],
    flags: cardFlags,
    allowedMentions: { users: [member.id] },
  });
  storeWelcome(member.id, sent.id);
  const stillMember = await member.guild.members.fetch(member.id).catch(() => null);
  // a raid that started while this was sending held them back: holdBack found no card to delete yet
  if (!stillMember || isRaidMember(member.id)) {
    await deleteWelcome(client, member.id);
  }
}

function minutesLabel(ms: number): string {
  const minutes = ms / 60_000;
  return minutes >= 60 ? `${minutes / 60} hour(s)` : `${minutes} minute(s)`;
}

async function guardJoinSpam(client: Client, member: GuildMember): Promise<boolean> {
  if (moderationMode === "off" || onTeam(member)) {
    return false;
  }
  const hit = trackJoin(member.id, Date.now());
  if (!hit) {
    return false;
  }
  const lines = [
    `Member: ${userLine(member.id, member.user.tag)}`,
    `Joins: ${hit.joins} within ${joinLimits.windowMs / 60_000} minutes`,
    `Punishment: timeout ${minutesLabel(hit.timeoutMs)}${hit.repeat ? " (repeat within 24 hours)" : ""}`,
  ];
  if (moderationMode !== "enforce") {
    lines.push("Action: observe mode, no action");
    await modLog(client, accents.gold, "Join spam guard: rapid rejoin to review", lines.join("\n"));
    return false;
  }
  const done: string[] = [];
  if (isRaidMember(member.id)) {
    // the raid hold's 28 day timeout must not be swapped for this short one
    done.push("already held by the raid guard");
  } else if (member.moderatable) {
    await member
      .timeout(hit.timeoutMs, `Join spam guard: ${hit.joins} joins within ${joinLimits.windowMs / 60_000} minutes`)
      .then(() => {
        done.push("timed out");
        void waitDm(member, "### Please wait\nYou joined and left too many times. You can chat again soon.");
      })
      .catch((error: unknown) => done.push(`timeout failed (${error instanceof Error ? error.message : String(error)})`));
  } else {
    done.push("timeout not possible (role too high)");
  }
  const removed = await deleteWelcome(client, member.id);
  done.push(`${removed} welcome card(s) deleted`);
  lines.push(`Action: ${done.join(", ")}`);
  await modLog(client, accents.red, "Join spam guard: member timed out", lines.join("\n"));
  return true;
}

// load every member once at start: tickets, giveaways, levels and logs read the member list from memory.
let membersReady = false;
/** true once the full member list is in memory (the left-member checks trust it only then). */
export const membersLoaded = (): boolean => membersReady;
async function loadMembers(client: Client): Promise<void> {
  const guild = await client.guilds.fetch(config.guildId);
  const members = await guild.members.fetch();
  membersReady = true;
  let given = 0;
  for (const member of members.values()) {
    // held members get theirs on /raid approve, same as at join
    if (!isRaidMember(member.id)) {
      given += await giveDividers(member);
    }
  }
  console.log(`Loaded ${members.size} members, gave dividers to ${given}`);
}

// the look-only divider roles (memberDividers) for every member, jailed people get none
export async function giveDividers(member: GuildMember): Promise<number> {
  const missing = memberDividers.filter((role) => !member.roles.cache.has(role));
  if (member.user.bot || gulagRecord(member.id) || missing.length === 0) {
    return 0;
  }
  // one role per call: a list add rewrites the whole role list from the cache, which can be behind and drop a role
  for (const role of missing) {
    await member.roles.add(role, "Divider roles").catch((error: unknown) => console.error(`Dividers for ${member.id} failed`, brief(error)));
  }
  return 1;
}

// held members otherwise sit in a silent timeout; failures (closed DMs) are ignored
async function waitDm(
  member: GuildMember,
  body = "### Please wait\nMany people joined at once, so we are checking new members. Staff will let you in soon.",
): Promise<void> {
  await member.send({ components: [card(theme.color).addTextDisplayComponents(text(body))], flags: cardFlags, allowedMentions: { parse: [] } }).catch(() => undefined);
}

const holdDms = {
  raid: 0,
  sent: 0,
  allow(raid: number): boolean {
    if (raid !== this.raid) {
      this.raid = raid;
      this.sent = 0;
    }
    this.sent += 1;
    return this.sent <= 25;
  },
};

// no dividers for held members, during a raid every call per joiner counts. the one dm stays: a real person held
// back for days needs to know why
async function holdBack(client: Client, member: GuildMember, now: number): Promise<void> {
  const firstHold = !isRaidMember(member.id);
  addRaidMember(member.id, now);
  if (member.roles.cache.has(roles.member)) {
    rememberCommunity(member.id);
    await member.roles.remove(roles.member, "Raid guard: held back").catch(() => undefined);
  }
  if (member.moderatable) {
    await member.timeout(raidLimits.holdTimeoutMs, "Raid guard: held back for review").catch(() => undefined);
  }
  // only the first ones of a raid: almost all later joiners are bots, and mass dms get a bot flagged by discord
  if (firstHold && holdDms.allow(raidUntil())) {
    await waitDm(member);
  }
  await deleteWelcome(client, member.id);
}

async function guardRaid(client: Client, member: GuildMember): Promise<boolean> {
  if (moderationMode === "off") {
    return false;
  }
  const now = Date.now();
  const trigger = trackRaidJoin(member.id, now, moderationMode === "enforce");
  if (trigger) {
    const lines = [`Joins: ${trigger.userIds.length} within ${raidLimits.windowMs / 1000} seconds (limit ${raidLimits.maxJoins})`];
    if (moderationMode === "enforce") {
      lines.push(`Raid mode: ${raidLimits.raidMs / 60_000} minutes, new members get no member role, no welcome card and a timeout`);
      await setInvitesPaused(client, member.guild.id, true)
        .then(() => lines.push(`Invites paused for ${raidLimits.invitePauseMs / 60_000} minutes`))
        .catch((error: unknown) => lines.push(`Invite pause failed (${error instanceof Error ? error.message : String(error)})`));
      for (const userId of trigger.userIds) {
        const earlier = member.guild.members.cache.get(userId) ?? (await member.guild.members.fetch(userId).catch(() => null));
        if (earlier) {
          await holdBack(client, earlier, now);
        }
      }
      const removed = await deleteMessagesOf(member.guild, trigger.userIds, raidLimits.cleanupMs);
      lines.push(`${removed} message(s) of the last hour deleted`);
      lines.push("Held back and timed out: `/raid status`, then `/raid approve`, `/raid kick` or `/raid end`");
    } else {
      lines.push(`Observe mode: nothing was done. Enforce mode would start ${raidLimits.raidMs / 60_000} minutes of raid mode and hold new members back.`);
    }
    await modLog(client, moderationMode === "enforce" ? accents.red : accents.gold, "Raid guard: join flood detected", lines.join("\n"));
    return moderationMode === "enforce";
  }
  // still held from an earlier raid (left and came back): held again, not welcomed
  if (moderationMode === "enforce" && (raidActive(now) || isRaidMember(member.id, now))) {
    await holdBack(client, member, now);
    return true;
  }
  return false;
}

const newsFullMaxAgeMs = 7 * 24 * 60 * 60_000;

export const joinFeature: Feature = {
  register(client) {
    listen(client, Events.GuildMemberAdd, async (member) => {
      if (member.guild.id !== config.guildId || member.user.bot) {
        return;
      }
      const raid = await guardRaid(client, member);
      const spam = await guardJoinSpam(client, member);
      if (gulagRecord(member.id)) {
        await member.roles.add(roles.jail, "Rejoined while in Jail");
        return;
      }
      // held members get theirs on /raid approve or end. checked again: the 9th joiner can start a raid while
      // the first 8 are still in here
      const held = raid || isRaidMember(member.id);
      if (!held) {
        await giveDividers(member);
      }
      // the Member role comes from Discord onboarding ("see everything"), not from the bot.
      if (!spam && !held) {
        // a failed welcome post shouldn't cost them the link dm too
        await welcome(client, member).catch((error: unknown) => console.error(`Welcome for ${member.id} failed`, brief(error)));
        if (!isVerified(member)) {
          await sendLinkDm(member, `Welcome to ${theme.serverName}!`, `Link your ${accounts.platform} account so staff and the bot know who you are.`);
        }
      }
    });
    // raid-held members stay without the Member role even if onboarding hands it out.
    listen(client, Events.GuildMemberUpdate, async (_before, after) => {
      if (after.guild.id === config.guildId && isRaidMember(after.id) && after.roles.cache.has(roles.member)) {
        rememberCommunity(after.id);
        await after.roles.remove(roles.member, "Raid guard: held back").catch(() => undefined);
      }
    });
    // AGENT-ASK(onboarding)
    // Ask: can people join without the Member role and only read news (a "news only" choice in Discord's onboarding)?
    //   Or is the Member role a gate: rules to accept, a check, staff approval?
    // Then: only when Member is an open choice with no gate, set "newsOnlyDm": true in guild.json. The bot then DMs
    //   members who finished onboarding without it a button that gives them Member, so behind a gate it skips the gate.
    listen(client, Events.GuildMemberUpdate, async (before, after) => {
      const done = GuildMemberFlags.CompletedOnboarding;
      if (!newsOnlyDm || after.guild.id !== config.guildId || after.user.bot || before.partial || before.flags.has(done) || !after.flags.has(done)) {
        return;
      }
      await sleep(15_000); // onboarding roles can land in a second update
      const member = await after.guild.members.fetch(after.id).catch(() => null);
      if (!member || member.roles.cache.has(roles.member) || gulagRecord(member.id) || isRaidMember(member.id) || getValue(`newsdm:${member.id}`)) {
        return;
      }
      setValue(`newsdm:${member.id}`, "1");
      await member
        .send({
          components: [
            card(theme.color).addTextDisplayComponents(
              text(
                `## You can't chat yet\nYou joined ${theme.serverName} without the **Member** role.\n` +
                  "So you can't chat or talk in voice.\n\n" +
                  "Press **Show me everything** to get the full server. You can change it later in **Channels & Roles**.",
              ),
            ),
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId("news-full").setStyle(ButtonStyle.Primary).setLabel("Show me everything"),
            ),
          ],
          flags: cardFlags,
        })
        .catch(() => undefined);
    });
    client.once(Events.ClientReady, () => {
      // a failed load leaves the left-member checks off, so keep trying until it works
      const load = (): void => {
        loadMembers(client).catch((error: unknown) => {
          console.error("Loading members failed, trying again in a minute", brief(error));
          setTimeout(load, 60_000).unref();
        });
      };
      load();
      // here and not in the invites feature: rows from before it was turned off must still go
      every(24 * 60 * 60 * 1000, "join data prune", async () => {
        const now = Date.now();
        pruneJoinSpam(now);
        pruneWelcomes(now);
        pruneInviteJoins(now);
      });
    });
  },
  components: [
    {
      prefix: "news-full",
      async execute(interaction) {
        if (!interaction.isButton()) {
          return;
        }
        if (!newsOnlyDm) {
          throw new UserError("This button doesn't work any more.");
        }
        const guild = await interaction.client.guilds.fetch(config.guildId);
        const member = await guild.members.fetch(interaction.user.id).catch(() => null);
        if (!member) {
          throw new UserError(`You're not on the ${theme.serverName} Discord anymore.`);
        }
        if (gulagRecord(member.id) || isRaidMember(member.id)) {
          throw new UserError("You can't switch right now. If you are in Jail, talk to staff there.");
        }
        // once, and only for a week: an old dm must not give back a Member role staff took away by hand
        if (getValue(`newsfull:${member.id}`) || Date.now() - interaction.message.createdTimestamp > newsFullMaxAgeMs) {
          throw new UserError("This button doesn't work any more. To change what you see, open **Channels & Roles** in the server menu.");
        }
        if (!member.roles.cache.has(roles.member)) {
          await member.roles.add(roles.member, "Picked the full server from the news-only DM");
        }
        setValue(`newsfull:${member.id}`, "1");
        await interaction.update({
          components: [card(theme.color).addTextDisplayComponents(text(`## You're in!\nYou can now see and use the whole server. Say hi in <#${channels.general}>.`))],
        });
      },
    },
  ],
};
