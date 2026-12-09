// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ApplicationCommandType,
  AuditLogEvent,
  ContextMenuCommandBuilder,
  Events,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Client,
  type Guild,
  type GuildMember,
} from "discord.js";
import { accents, card, cardFlags, cardText, text, timestamp } from "../cards.ts";
import { addCase, appealRow, appealWithin } from "../cases.ts";
import { config } from "../config.ts";
import { every, listen, brief, sleep } from "../events.ts";
import { channels, rankNames, roles } from "../guild.ts";
import {
  allGulagRecords,
  deleteGulagRecord,
  dueGulagRecords,
  gulagRecord,
  jailEntry,
  saveGulagRecord,
  type GulagRecord,
} from "../gulagStore.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isAdmin, isOwner, isStaff, outranks, outranksRole, staffRanks } from "../permissions.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";
import { membersLoaded } from "./join.ts";

const busy = new Set<string>();

const durations = [
  { value: "1h", label: "1 hour", ms: 60 * 60 * 1000 },
  { value: "24h", label: "24 hours", ms: 24 * 60 * 60 * 1000 },
  { value: "7d", label: "7 days", ms: 7 * 24 * 60 * 60 * 1000 },
  { value: "release", label: "Until released", ms: null },
] as const;

function durationMs(value: string): number | null {
  const duration = durations.find((item) => item.value === value);
  if (!duration) {
    throw new UserError("Unknown duration.");
  }
  return duration.ms;
}

function releaseText(until: number | null): string {
  return until === null ? "when staff release you" : timestamp(until);
}

function checkTarget(actor: GuildMember | null, target: GuildMember, byHand = false): void {
  // discord's timeout power isn't enough: trial mods have it but no bot mod tools
  if (actor && !isStaff(actor)) {
    throw new UserError(`Jail is for ${rankNames.moderator} and up.`);
  }
  if (target.user.bot) {
    throw new UserError("Bots cannot be sent to Jail.");
  }
  if (target.id === target.guild.ownerId) {
    throw new UserError("The owner cannot be sent to Jail.");
  }
  if (actor && actor.id === target.id) {
    throw new UserError("You cannot send yourself to Jail.");
  }
  // a jail by hand: the target already has the jail role, which can sit above Moderator, so it doesn't count
  const top = byHand
    ? target.roles.cache.filter((role) => role.id !== roles.jail).reduce((a, b) => (b.comparePositionTo(a) > 0 ? b : a), target.guild.roles.everyone)
    : target.roles.highest;
  if (actor && !isOwner(actor) && actor.roles.highest.comparePositionTo(top) <= 0) {
    throw new UserError("You can only send members below your own highest role to Jail.");
  }
  if (!target.manageable) {
    throw new UserError(`${theme.botName}'s role is below this member's top role, so it can't change their roles. Ask the owner.`);
  }
}

export async function imprison(
  client: Client,
  target: GuildMember,
  moderatorId: string | null,
  reason: string,
  duration: number | null,
  // the dm and the jail channel card. the honeypot skips both: a raid of spam bots would be two posts per bot
  tell = true,
): Promise<GulagRecord> {
  if (gulagRecord(target.id) || busy.has(target.id)) {
    throw new UserError(`${target.user.tag} is already in Jail.`);
  }
  busy.add(target.id);
  try {
    return await lockUp(client, target, moderatorId, reason, duration, tell);
  } finally {
    busy.delete(target.id);
  }
}

async function lockUp(
  client: Client,
  target: GuildMember,
  moderatorId: string | null,
  reason: string,
  duration: number | null,
  tell: boolean,
): Promise<GulagRecord> {
  const removed = target.roles.cache.filter(
    (role) => role.id !== target.guild.id && !role.managed && role.id !== roles.jail,
  );
  const kept = target.roles.cache.filter((role) => role.managed).map((role) => role.id);
  const now = Date.now();
  const record: GulagRecord = {
    user_id: target.id,
    roles: JSON.stringify([...removed.keys()]),
    reason,
    moderator_id: moderatorId,
    since: now,
    until: duration === null ? null : now + duration,
  };
  saveGulagRecord(record);
  try {
    await target.roles.set([...kept, roles.jail], `Jail: ${reason}`);
  } catch (error) {
    deleteGulagRecord(target.id);
    throw error;
  }
  // same time as the record, so an appeal can tell this jail from a later one
  const caseId = addCase("jail", target.id, moderatorId, reason, null, now);
  const delivered = !tell || await target
    .send({
      components: [
        card(accents.red)
          .addTextDisplayComponents(
            text(
              `### You were sent to Jail\nYou were sent to Jail on the ${theme.serverName} Discord.\nReason: ${cardText(reason)}\n` +
                `Release: ${releaseText(record.until)}\nCase #${caseId}\nThink it is wrong? Press **Appeal** ${appealWithin}.`,
            ),
          )
          .addActionRowComponents(appealRow(caseId)),
      ],
      flags: cardFlags,
      allowedMentions: { parse: [] },
    })
    .then(() => true, () => false);
  const channel = tell ? await client.channels.fetch(channels.jail).catch(() => null) : null;
  if (channel?.isSendable()) {
    // isSendable doesn't check permissions: a failed post must not turn a jail that worked into an error
    await channel.send({
      components: [
        card(accents.red).addTextDisplayComponents(
          text(
            `### <@${target.id}>, you have been sent to Jail\n` +
              `Reason: ${cardText(reason)}\nRelease: ${releaseText(record.until)}\nCase #${caseId}\n\n` +
              "You can only chat here for now.\nA mistake? Tell staff here.",
          ),
        ),
      ],
      flags: cardFlags,
      allowedMentions: { users: [target.id] },
    }).catch((error: unknown) => console.error("Jail channel post failed", brief(error)));
  }
  const removedRoles = [...removed.keys()].map((id) => `<@&${id}>`).join(", ") || "none";
  // discord won't let a bot take these (booster, app roles), and their channel access still works in jail
  const keptRoles = kept.length > 0 ? `\nRoles that stay (discord manages them): ${kept.map((id) => `<@&${id}>`).join(", ")}` : "";
  await modLog(
    client,
    accents.red,
    `Sent to Jail (case #${caseId})`,
    `Member: ${userLine(target.id, target.user.tag)}\nBy: ${moderatorId ? userLine(moderatorId) : theme.botName}\n` +
      `Reason: ${cardText(reason)}\nRelease: ${record.until === null ? "until released" : timestamp(record.until, "f")}\nRoles stored: ${removedRoles}${keptRoles}` +
      (delivered ? "" : "\nDM could not be delivered"),
  );
  return record;
}

/** like outranks, but a jailed member's top role is Jail, so the roles they had before Jail count too. */
export function outranksMember(actor: GuildMember, target: GuildMember): boolean {
  const record = gulagRecord(target.id);
  return (
    outranks(actor, target) &&
    (!record || (JSON.parse(record.roles) as string[]).every((id) => !actor.guild.roles.cache.has(id) || outranksRole(actor, id)))
  );
}

/** the member, or null only when they really left: a discord hiccup must not skip a rank check */
export async function fetchOrGone(guild: Guild, userId: string): Promise<GuildMember | null> {
  return guild.members.fetch(userId).catch((error: { code?: number }) => {
    if (error.code === RESTJSONErrorCodes.UnknownMember) {
      return null;
    }
    throw error;
  });
}

/** a punishment by a higher rank can only be undone by that rank or an Admin (the bot's own and a maker who left don't count) */
export async function madeByHigherRank(actor: GuildMember, makerId: string | null | undefined): Promise<boolean> {
  if (!makerId || makerId === actor.client.user.id || isAdmin(actor)) {
    return false;
  }
  const maker = await fetchOrGone(actor.guild, makerId);
  return maker !== null && maker.roles.highest.comparePositionTo(actor.roles.highest) > 0;
}

// the rules for /release and the honeypot Release button.
export async function checkRelease(actor: GuildMember, userId: string): Promise<void> {
  if (!isStaff(actor)) {
    throw new UserError(`Release is for ${rankNames.moderator} and up.`);
  }
  const record = gulagRecord(userId);
  const jailer = record?.moderator_id;
  if (await madeByHigherRank(actor, jailer)) {
    throw new UserError(`They were jailed by a higher rank (<@${jailer}>). Ask them or ${rankNames.admin} and up to release.`);
  }
  // also covers a jailer who left or a jail without one: release must not hand back roles above the actor.
  // admins only for staff ranks above their own (a decorative role up high must not lock them out), the owner never
  const ranks = new Set<string>([...staffRanks, roles.staff]);
  const above = (id: string) => actor.guild.roles.cache.has(id) && !outranksRole(actor, id) && (!isAdmin(actor) || ranks.has(id));
  if (record && !isOwner(actor) && (JSON.parse(record.roles) as string[]).some(above)) {
    throw new UserError(`They had ${isAdmin(actor) ? "a staff rank" : "roles"} at or above yours before Jail. Ask a higher rank to release.`);
  }
}

export async function release(
  client: Client,
  guild: Guild,
  userId: string,
  moderatorId: string | null,
  note: string,
  byHand = false,
): Promise<void> {
  const record = gulagRecord(userId);
  if (!record || busy.has(userId)) {
    throw new UserError("This member is not in Jail.");
  }
  busy.add(userId);
  try {
    await setFree(client, guild, userId, moderatorId, note, record, byHand);
  } finally {
    busy.delete(userId);
  }
}

async function setFree(
  client: Client,
  guild: Guild,
  userId: string,
  moderatorId: string | null,
  note: string,
  record: GulagRecord,
  byHand: boolean,
): Promise<void> {
  // only "unknown member" means they left; any other error (Discord hiccup) must keep the record and their roles.
  const member = await fetchOrGone(guild, userId);
  // read again after the fetch: /xp can have taken a level role out of the record meanwhile
  const stored = JSON.parse((gulagRecord(userId) ?? record).roles) as string[];
  let restored: string[] = [];
  let lost: string[] = [];
  if (member) {
    restored = stored.filter((id) => guild.roles.cache.get(id)?.editable === true);
    // roles deleted or now above the bot: staff must see what didn't come back
    lost = stored.filter((id) => !restored.includes(id));
    // a role the bot can't touch (moved above it while they sat in jail) must stay in the list, or discord refuses the whole set
    const kept = member.roles.cache.filter((role) => role.id !== guild.id && role.id !== roles.jail && (role.managed || !role.editable)).map((role) => role.id);
    await member.roles.set([...new Set([...kept, ...restored])], `Released from Jail: ${note}`);
  }
  // only after the roles are back: a restart in between would lose their stored roles for good
  deleteGulagRecord(userId);
  const by = moderatorId ? userLine(moderatorId) : byHand ? "Jail role removed by hand" : theme.botName;
  await modLog(
    client,
    accents.green,
    "Released from Jail",
    `Member: ${userLine(userId, member?.user.tag)}\nBy: ${by}\nNote: ${cardText(note)}\n` +
      (member
        ? `Roles restored: ${restored.map((id) => `<@&${id}>`).join(", ") || "none"}` +
          (lost.length ? `\nRoles that could not be given back: ${lost.map((id) => `<@&${id}>`).join(", ")}` : "")
        : // the record goes, so this line is the only place staff can still see what they had
          `The member is not on the server, the record was removed.\nRoles they had: ${stored.map((id) => `<@&${id}>`).join(", ") || "none"}`),
  );
}

async function memberOf(guild: Guild, userId: string): Promise<GuildMember> {
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) {
    throw new UserError("This user is not on the server.");
  }
  return member;
}

const offline = "while the bot was offline";

// discord's clock and ours can be a few seconds apart, and the event reaches us after the change
const auditSlackMs = 10_000;

/** who gave or took the Jail role, from the audit log; since = null reads older entries too (changes while offline) */
async function jailChanger(
  member: GuildMember,
  added: boolean,
  since: number | null,
): Promise<{ id: string; member: GuildMember | null } | "unreadable" | "not found"> {
  // the audit entry often lands seconds after the role update, so a live change looks twice
  const waits = since === null ? [0] : [1500, 3000];
  let readable = false;
  for (const wait of waits) {
    await sleep(wait);
    // offline the bot's own level-role changes can bury the entry, so that path reads a full page
    const logs = await member.guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: since === null ? 100 : 25 }).catch(() => null);
    if (!logs) {
      continue;
    }
    readable = true;
    const entry = jailEntry(logs.entries.values(), member.id, roles.jail, added, member.client.user.id, since ?? 0);
    if (entry?.executorId) {
      return { id: entry.executorId, member: await member.guild.members.fetch(entry.executorId).catch(() => null) };
    }
  }
  return readable ? "not found" : "unreadable";
}

/** why a Jail role given or taken by hand breaks the /jail or /release rank rules (refused), or who did it when it's fine */
async function handChangeRefused(member: GuildMember, added: boolean, how: string, seenAt: number): Promise<{ refused: string } | { by: string }> {
  // a removal is from this jail on: an admin's removal of an earlier jail, still inside the slack, must not count
  const jailedAt = added ? 0 : (gulagRecord(member.id)?.since ?? 0);
  const changer = await jailChanger(member, added, how === offline ? (jailedAt || null) : Math.max(seenAt - auditSlackMs, jailedAt));
  // not knowing who did it must not let a trial mod skip the rank rules
  if (changer === "unreadable") {
    return { refused: `the audit log could not be read, so the rank rules of ${added ? "/jail" : "/release"} could not be checked` };
  }
  if (changer === "not found") {
    return { refused: `the audit log does not show who did it, so the rank rules of ${added ? "/jail" : "/release"} could not be checked` };
  }
  if (!changer.member) {
    return { refused: `<@${changer.id}> is not on the server anymore` };
  }
  try {
    if (added) {
      checkTarget(changer.member, member, true);
    } else {
      await checkRelease(changer.member, member.id);
    }
  } catch (error) {
    if (error instanceof UserError) {
      return { refused: `<@${changer.id}>: ${error.message}` };
    }
    // discord hiccup mid check: put it back as it was instead of leaving them half released
    return { refused: `the rank rules of ${added ? "/jail" : "/release"} could not be checked (${brief(error)})` };
  }
  return { by: changer.id };
}

async function settle(client: Client, member: GuildMember, how: string, wasJailed = true): Promise<void> {
  const seenAt = Date.now();
  if (member.user.bot || busy.has(member.id)) {
    return;
  }
  const jailed = member.roles.cache.has(roles.jail);
  const record = gulagRecord(member.id);
  // the bot's own imprison/release never get here: they hold `busy` and write the record before/after the role change.
  // a hand-given/removed Jail role skips the rank checks of /jail and /release, so staff are never jailed or freed that way.
  const staffIds = [...staffRanks, roles.staff];
  if (jailed && !record && staffIds.some((id) => member.roles.cache.has(id))) {
    await member.roles.remove(roles.jail, "Staff must be jailed with /jail");
    await modLog(client, accents.gold, "Jail role removed again: staff must be jailed with /jail", `Member: ${userLine(member.id, member.user.tag)}`);
  } else if (jailed && !record && member.manageable) {
    // busy while the audit log is read, so a second update for them waits it out
    busy.add(member.id);
    const check = await handChangeRefused(member, true, how, seenAt).finally(() => busy.delete(member.id));
    if ("refused" in check) {
      await member.roles.remove(roles.jail, "Jail by hand breaks the /jail rank rules");
      await modLog(client, accents.gold, "Jail role removed again: use /jail", `Member: ${userLine(member.id, member.user.tag)}\nReason: ${check.refused}`);
      return;
    }
    // whoever gave the role is the jailer, so /release and appeals apply their rank rules
    await imprison(client, member, check.by, "Sent to Jail by staff", null);
  } else if (!jailed && record && wasJailed && (JSON.parse(record.roles) as string[]).some((id) => staffIds.includes(id))) {
    await member.roles.add(roles.jail, "Use /release to free staff");
    await modLog(client, accents.gold, "Jail role put back: use /release to free staff", `Member: ${userLine(member.id, member.user.tag)}`);
  } else if (!jailed && record && wasJailed) {
    busy.add(member.id);
    const check = await handChangeRefused(member, false, how, seenAt).finally(() => busy.delete(member.id));
    if ("refused" in check) {
      await member.roles.add(roles.jail, "Release by hand breaks the /release rank rules");
      await modLog(client, accents.gold, "Jail role put back: use /release", `Member: ${userLine(member.id, member.user.tag)}\nReason: ${check.refused}`);
      return;
    }
    await release(client, member.guild, member.id, check.by, `Jail role removed ${how}`, true);
  } else if (record && member.manageable) {
    // still jailed: anything else that shows up (onboarding after a rejoin, a role given by hand) is taken off again.
    const extra = member.roles.cache.filter((role) => !role.managed && role.id !== member.guild.id && role.id !== roles.jail);
    if (!jailed || extra.size > 0) {
      const keep = member.roles.cache.filter((role) => role.managed).map((role) => role.id);
      await member.roles.set([...keep, roles.jail], "Still in Jail");
      if (!jailed && how === offline) {
        await modLog(client, accents.gold, "Jail role put back: it was removed while the bot was offline", `Member: ${userLine(member.id, member.user.tag)}\nUse /release to free them.`);
      }
    }
  }
}

export async function reconcile(client: Client): Promise<void> {
  const guild = await client.guilds.fetch(config.guildId);
  for (const record of allGulagRecords()) {
    // records of people who left or got banned stay for a rejoin; once the full list is loaded they cost no rest call
    const member = guild.members.cache.get(record.user_id) ?? (membersLoaded() ? null : await guild.members.fetch(record.user_id).catch(() => null));
    if (member) {
      await settle(client, member, offline, false).catch((error: unknown) =>
        console.error(`Jail reconcile for ${member.id} failed`, brief(error)),
      );
    }
  }
  const jailed = guild.roles.cache.get(roles.jail);
  for (const member of jailed?.members.values() ?? []) {
    await settle(client, member, offline, false).catch((error: unknown) =>
      console.error(`Jail reconcile for ${member.id} failed`, brief(error)),
    );
  }
}

function durationChoices() {
  return durations.map((item) => ({ name: item.label, value: item.value }));
}

export const gulagFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("jail")
        .setDescription("Send a member to Jail")
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption((option) => option.setName("member").setDescription("Member to send").setRequired(true))
        .addStringOption((option) =>
          option.setName("duration").setDescription("How long").setRequired(true).addChoices(...durationChoices()),
        )
        .addStringOption((option) =>
          option.setName("reason").setDescription("Why").setRequired(true).setMaxLength(400),
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        const target = await memberOf(actor.guild, interaction.options.getUser("member", true).id);
        checkTarget(actor, target);
        const duration = durationMs(interaction.options.getString("duration", true));
        // jailing (roles, jail card, log) can take longer than Discord's 3 s during a raid.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const record = await imprison(interaction.client, target, actor.id, interaction.options.getString("reason", true), duration);
        await interaction.editReply({
          content: `${target.user.tag} is in Jail ${record.until === null ? "until someone uses /release" : `until ${timestamp(record.until, "f")}`}.`,
        });
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("release")
        .setDescription("Release a member from Jail and restore their roles")
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption((option) => option.setName("member").setDescription("Member to release").setRequired(true))
        .addStringOption((option) => option.setName("note").setDescription("Optional note").setMaxLength(400))
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        const user = interaction.options.getUser("member", true);
        await checkRelease(actor, user.id);
        // release can take longer than Discord's 3 seconds during a raid.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        await release(
          interaction.client,
          actor.guild,
          user.id,
          actor.id,
          interaction.options.getString("note") ?? "Released by staff",
        );
        await interaction.editReply({ content: `${user.tag} is free again.` });
      },
    },
  ],
  userCommands: [
    {
      data: new ContextMenuCommandBuilder()
        .setName("Send to Jail")
        .setType(ApplicationCommandType.User)
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        const target = await memberOf(actor.guild, interaction.targetId);
        checkTarget(actor, target);
        await interaction.showModal(
          new ModalBuilder()
            .setCustomId(`gulag-form:${target.id}`)
            .setTitle(`Send ${target.user.username} to Jail`.slice(0, 45))
            .addLabelComponents(
              new LabelBuilder()
                .setLabel("Duration")
                .setStringSelectMenuComponent(
                  new StringSelectMenuBuilder()
                    .setCustomId("duration")
                    .addOptions(durations.map((item) => ({ label: item.label, value: item.value }))),
                ),
              new LabelBuilder()
                .setLabel("Reason")
                .setTextInputComponent(
                  new TextInputBuilder()
                    .setCustomId("reason")
                    .setStyle(TextInputStyle.Paragraph)
                    .setMaxLength(400)
                    .setRequired(true),
                ),
            ),
        );
      },
    },
  ],
  components: [
    {
      prefix: "gulag-form",
      async execute(interaction, [userId = ""]) {
        if (!interaction.isModalSubmit()) {
          return;
        }
        const actor = actingMember(interaction);
        const target = await memberOf(actor.guild, userId);
        checkTarget(actor, target);
        const [choice = "release"] = interaction.fields.getStringSelectValues("duration");
        const duration = durationMs(choice);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const record = await imprison(interaction.client, target, actor.id, interaction.fields.getTextInputValue("reason"), duration);
        await interaction.editReply({
          content: `${target.user.tag} is in Jail ${record.until === null ? "until someone uses /release" : `until ${timestamp(record.until, "f")}`}.`,
        });
      },
    },
  ],
  register(client) {
    listen(client, Events.GuildMemberUpdate, async (before, after) => {
      if (after.guild.id === config.guildId) {
        // only a removal staff can see (the role was there before) counts as a release; a rejoin never does.
        const wasJailed = !before.partial && before.roles.cache.has(roles.jail);
        await settle(client, after, "by hand", wasJailed);
      }
    });
    client.once(Events.ClientReady, () => {
      setTimeout(() => every(10 * 60 * 1000, "gulag reconcile", () => reconcile(client)), 90 * 1000).unref();
      every(30 * 1000, "gulag releases", async () => {
        const guild = await client.guilds.fetch(config.guildId);
        for (const record of dueGulagRecords(Date.now())) {
          await release(client, guild, record.user_id, null, "Sentence over").catch((error: unknown) =>
            console.error(`Jail release for ${record.user_id} failed: ${error instanceof Error ? error.message : String(error)}`),
          );
        }
      });
    });
  },
};
