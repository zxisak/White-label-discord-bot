// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { randomInt } from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Events,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type Client,
  type Guild,
  type GuildMember,
} from "discord.js";
import { accents, card, cardFlags, text, timestamp, truncate } from "../cards.ts";
import { config } from "../config.ts";
import { all, changes, one, run } from "../db.ts";
import { parseDuration } from "../duration.ts";
import { every, brief } from "../events.ts";
import { accounts, channels, isOn, rankNames, roles } from "../guild.ts";
import { gulagRecord } from "../gulagStore.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isStaff, onTeam } from "../permissions.ts";
import { firstPress } from "../pressGuard.ts";
import { isRaidMember } from "../raidGuard.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";
import { isVerified, linkButtonRow } from "../verifyPrompt.ts";
import { membersLoaded } from "./join.ts";
import { levelFor } from "./levels.ts";
import { prizeTopic } from "./tickets.ts";

// moderator and up host giveaways. Entries are a button; winners are drawn at random when the time is up.
run(`CREATE TABLE IF NOT EXISTS giveaways (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT,
  prize TEXT NOT NULL,
  note TEXT NOT NULL,
  winners INTEGER NOT NULL,
  host_id TEXT NOT NULL,
  ends_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  must_link INTEGER NOT NULL,
  min_level INTEGER NOT NULL,
  no_staff INTEGER NOT NULL,
  winner_ids TEXT NOT NULL DEFAULT ''
)`);
run(`CREATE TABLE IF NOT EXISTS giveaway_entries (
  giveaway_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (giveaway_id, user_id)
)`);

interface Giveaway {
  id: number;
  message_id: string | null;
  prize: string;
  note: string;
  winners: number;
  host_id: string;
  ends_at: number;
  status: "running" | "ended" | "cancelled";
  must_link: number;
  min_level: number;
  no_staff: number;
  winner_ids: string;
}

const get = (id: number): Giveaway | undefined => one<Giveaway>("SELECT * FROM giveaways WHERE id = ?", id);
const entryCount = (id: number): number => one<{ n: number }>("SELECT COUNT(*) AS n FROM giveaway_entries WHERE giveaway_id = ?", id)?.n ?? 0;
const entries = (id: number): string[] => all<{ user_id: string }>("SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?", id).map((r) => r.user_id);
const mentionList = (ids: string[]): string => ids.map((id) => `<@${id}>`).join(", ");
const claimLine = (): string =>
  isOn("tickets") && prizeTopic ? `Open a ticket in <#${channels.tickets}> and pick **${prizeTopic}**.` : "Message a staff member to get your prize.";

function rules(g: Giveaway): string[] {
  return [
    g.must_link ? `Linked ${accounts.platform} account` : "",
    isOn("levels") && g.min_level > 0 ? `Level ${g.min_level} or higher (\`/rank\`)` : "",
    g.no_staff ? "No staff" : "",
  ].filter(Boolean);
}

function render(g: Giveaway): { components: (ReturnType<typeof card> | ActionRowBuilder<ButtonBuilder>)[] } {
  const count = entryCount(g.id);
  const done = g.status !== "running";
  const winners = g.winner_ids ? g.winner_ids.split(",") : [];
  const lines = [
    `## 🎉 ${g.prize}`,
    g.note,
    "",
    g.status === "cancelled"
      ? "**Cancelled.**"
      : done
        ? `**Ended** ${timestamp(g.ends_at)} · Winner${winners.length === 1 ? "" : "s"}: ${winners.length ? mentionList(winners) : "nobody entered"}`
        : `Ends ${timestamp(g.ends_at)} (${timestamp(g.ends_at, "f")})`,
    `${g.winners} ${g.winners === 1 ? "winner" : "winners"} · ${count} ${count === 1 ? "entry" : "entries"} · Hosted by <@${g.host_id}>`,
    ...(rules(g).length ? ["", "**To enter you need**", ...rules(g).map((r) => `- ${r}`)] : []),
  ].filter((line, i) => !(i === 1 && line === ""));
  const container = card(done ? accents.grey : theme.color).addTextDisplayComponents(text(lines.join("\n")));
  if (done) {
    return { components: [container] };
  }
  const button = new ButtonBuilder().setCustomId(`giveaway-enter:${g.id}`).setStyle(ButtonStyle.Primary).setLabel("🎉 Enter");
  return { components: [container, new ActionRowBuilder<ButtonBuilder>().addComponents(button)] };
}

async function refresh(client: Client, g: Giveaway): Promise<void> {
  const channel = await client.channels.fetch(channels.giveaways);
  if (!channel?.isTextBased() || !g.message_id) {
    return;
  }
  const message = await channel.messages.fetch(g.message_id).catch(() => null);
  await message?.edit({ ...render(g), flags: cardFlags, allowedMentions: { parse: [] } });
}

// count updates are throttled so a rush of entries does not hit Discord's edit limit.
const pending = new Map<number, NodeJS.Timeout>();
function refreshSoon(client: Client, id: number): void {
  if (pending.has(id)) {
    return;
  }
  pending.set(id, setTimeout(() => {
    pending.delete(id);
    const g = get(id);
    if (g) {
      refresh(client, g).catch((error: unknown) => console.error("Giveaway update failed", brief(error)));
    }
  }, 5_000));
}

export function draw(pool: string[], count: number): string[] {
  const left = [...pool];
  const picked: string[] = [];
  while (picked.length < count && left.length > 0) {
    picked.push(left.splice(randomInt(left.length), 1)[0]!);
  }
  return picked;
}

const presses = new Map<string, number>();

const linkNeeded = `You need a linked ${accounts.platform} account. Press **Link my ${accounts.platform} account** below.`;

// why someone can't be in this giveaway, or null. Checked on Enter and again at the draw.
export function blocked(g: Giveaway, member: GuildMember): string | null {
  // someone who just joined (or is held back by raid mode) has no Member role: a raid of new accounts can't fill the draw
  if (gulagRecord(member.id) || isRaidMember(member.id)) {
    return "You can't enter right now.";
  }
  if (!member.roles.cache.has(roles.member)) {
    return "You need the **Member** role to enter.";
  }
  if (member.id === g.host_id) {
    return "You're hosting this giveaway, so you can't enter it.";
  }
  // the whole team: trial ranks and some others don't always hold the staff role
  if (g.no_staff && (onTeam(member) || member.roles.cache.has(roles.staff))) {
    return "Staff can't enter this giveaway.";
  }
  if (g.must_link && !isVerified(member)) {
    return linkNeeded;
  }
  if (isOn("levels") && g.min_level > 0 && levelFor(member.id) < g.min_level) {
    return `You need level ${g.min_level} to enter. You are level ${levelFor(member.id)}.\nChat or talk in voice to level up.`;
  }
  return null;
}

// entries who are still here and still meet the rules (unlinked, became staff or lost XP since entering = out).
function eligibleEntries(guild: Guild, g: Giveaway, exclude: string[] = []): string[] {
  return entries(g.id).filter((id) => {
    const member = guild.members.cache.get(id);
    return member !== undefined && !exclude.includes(id) && blocked(g, member) === null;
  });
}

/** the winners, or null when a tick, /giveaway end or /giveaway cancel got there first */
async function finish(client: Client, g: Giveaway, by?: string): Promise<string[] | null> {
  const guild = await client.guilds.fetch(config.guildId);
  // right after startup the member cache is still filling; once loaded, discord keeps it complete
  if (!membersLoaded()) await guild.members.fetch();
  // re-read right before drawing: another tick, /giveaway end or /giveaway cancel may have got here first.
  if (get(g.id)?.status !== "running") {
    return null;
  }
  const pool = eligibleEntries(guild, g);
  const winners = draw(pool, g.winners);
  run("UPDATE giveaways SET status = 'ended', winner_ids = ?, ends_at = ? WHERE id = ?", winners.join(","), Math.min(g.ends_at, Date.now()), g.id);
  const ended = get(g.id)!;
  // the winners are told even if the card can't be edited (deleted message, missing permission).
  await refresh(client, ended).catch((error: unknown) => console.error("Giveaway card update failed", brief(error)));
  await announce(client, ended, winners, false);
  await modLog(client, accents.gold, `Giveaway ${g.id} ended`, `Prize: ${truncate(g.prize, 200)}\nEligible entries: ${pool.length}\nWinners: ${winners.length ? mentionList(winners) : "none"}${by ? `\nEnded early by ${userLine(by)}` : ""}`);
  return winners;
}

async function announce(client: Client, g: Giveaway, winners: string[], reroll: boolean): Promise<void> {
  const fetched = await client.channels.fetch(channels.giveaways).catch(() => null);
  const channel = fetched?.isSendable() ? fetched : null;
  if (winners.length === 0) {
    await channel?.send({
      components: [card(theme.color).addTextDisplayComponents(text(`Nobody won **${g.prize}**.`))],
      flags: cardFlags,
      allowedMentions: { parse: [] },
    }).catch((error: unknown) => console.error("Giveaway result post failed", brief(error)));
    return;
  }
  // a failed post must not cost the winners their dm or the mod log
  await channel?.send({
    components: [
      card(accents.gold).addTextDisplayComponents(
        text(`## ${reroll ? (winners.length === 1 ? "New winner!" : "New winners!") : "Congratulations!"}\n${mentionList(winners)} won **${g.prize}**!\n${claimLine()}`),
      ),
    ],
    flags: cardFlags,
    allowedMentions: { users: winners },
  }).catch((error: unknown) => console.error("Giveaway winner post failed", brief(error)));
  for (const id of winners) {
    const user = await client.users.fetch(id).catch(() => null);
    const body = `🎉 You won **${g.prize}** in a ${theme.serverName} giveaway!\n${claimLine()}`;
    await user?.send({ components: [card(theme.color).addTextDisplayComponents(text(body))], flags: cardFlags, allowedMentions: { parse: [] } }).catch(() => undefined);
  }
}

const notRunning = (g: Giveaway): string => (g.status === "cancelled" ? `Giveaway #${g.id} was cancelled.` : `Giveaway #${g.id} already ended.`);

function requireGiveaway(id: number): Giveaway {
  const g = get(id);
  if (!g) {
    throw new UserError(`There is no giveaway #${id}. \`/giveaway list\` shows the running ones.`);
  }
  return g;
}

export const giveawaysFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("giveaway")
        .setDescription(`${rankNames.moderator} and up: run giveaways`)
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand((s) =>
          s.setName("start").setDescription("Start a giveaway in the giveaways channel")
            .addStringOption((o) => o.setName("prize").setDescription("What they win, e.g. a gift card").setRequired(true).setMaxLength(100))
            .addStringOption((o) => o.setName("time").setDescription("How long: 30m, 2h, 1d, 1d12h, 1w").setRequired(true))
            .addIntegerOption((o) => o.setName("winners").setDescription("How many winners (default 1)").setMinValue(1).setMaxValue(20))
            .addStringOption((o) => o.setName("note").setDescription("Extra text under the prize").setMaxLength(500))
            .addBooleanOption((o) => o.setName("must_link").setDescription("Only people who linked their account (needs account linking)"))
            .addIntegerOption((o) => o.setName("min_level").setDescription("Only people at this level or higher").setMinValue(1).setMaxValue(100))
            .addBooleanOption((o) => o.setName("no_staff").setDescription("Staff can't enter"))
            .addBooleanOption((o) => o.setName("ping").setDescription("Ping the Giveaway Ping role (default yes)")),
        )
        .addSubcommand((s) => s.setName("end").setDescription("End a giveaway now and draw winners").addIntegerOption((o) => o.setName("id").setDescription("Giveaway number").setRequired(true)))
        .addSubcommand((s) =>
          s.setName("reroll").setDescription("Draw new winners for an ended giveaway")
            .addIntegerOption((o) => o.setName("id").setDescription("Giveaway number").setRequired(true))
            .addIntegerOption((o) => o.setName("count").setDescription("How many new winners (default 1)").setMinValue(1).setMaxValue(20)),
        )
        .addSubcommand((s) => s.setName("cancel").setDescription("Cancel a giveaway, nobody wins").addIntegerOption((o) => o.setName("id").setDescription("Giveaway number").setRequired(true)))
        .addSubcommand((s) => s.setName("list").setDescription("Show running giveaways"))
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        if (!isStaff(actor)) {
          throw new UserError(`Giveaways are for ${rankNames.moderator} and up.`);
        }
        const sub = interaction.options.getSubcommand();
        if (sub === "list") {
          const running = all<Giveaway>("SELECT * FROM giveaways WHERE status = 'running' ORDER BY ends_at");
          await interaction.reply({
            content: running.length
              ? running.map((g) => `**#${g.id}** ${g.prize}: ${entryCount(g.id)} entries, ends ${timestamp(g.ends_at)}`).join("\n")
              : "No giveaways running.",
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        if (sub === "start") {
          const ms = parseDuration(interaction.options.getString("time", true));
          if (!ms || ms > 30 * 86_400_000) {
            throw new UserError("Time must look like 30m, 2h, 1d, 1d12h or 1w, and be at most 30 days.");
          }
          // with linking off everyone counts as linked, so the rule would show but check nothing
          if (interaction.options.getBoolean("must_link") && !accounts.linking) {
            throw new UserError("Account linking isn't set up yet, so must_link can't be used.");
          }
          // same with levels off: the rule would be stored but never checked
          if (interaction.options.getInteger("min_level") && !isOn("levels")) {
            throw new UserError("Levels are off, so min_level can't be used.");
          }
          // posting, the ping and the mod log can take longer than discord's 3 seconds
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const channel = await interaction.client.channels.fetch(channels.giveaways);
          if (!channel?.isSendable()) {
            throw new UserError("The giveaways channel is not available.");
          }
          const id = run(
            "INSERT INTO giveaways (prize, note, winners, host_id, ends_at, status, must_link, min_level, no_staff) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)",
            interaction.options.getString("prize", true),
            interaction.options.getString("note") ?? "",
            interaction.options.getInteger("winners") ?? 1,
            actor.id,
            Date.now() + ms,
            interaction.options.getBoolean("must_link") ? 1 : 0,
            interaction.options.getInteger("min_level") ?? 0,
            interaction.options.getBoolean("no_staff") ? 1 : 0,
          );
          const g = get(id)!;
          // post first; if that fails the giveaway is removed again, so nobody gets a "nobody won" for a post nobody saw.
          const message = await channel.send({ ...render(g), flags: cardFlags, allowedMentions: { parse: [] } }).catch((error: unknown) => {
            run("DELETE FROM giveaways WHERE id = ?", id);
            throw error;
          });
          run("UPDATE giveaways SET message_id = ? WHERE id = ?", message.id, id);
          if (interaction.options.getBoolean("ping") ?? true) {
            await channel.send({ content: `<@&${roles.giveawayPing}> new giveaway: **${g.prize}**`, allowedMentions: { roles: [roles.giveawayPing] } }).catch(() => undefined);
          }
          await modLog(interaction.client, accents.blue, `Giveaway ${id} started`, `Prize: ${truncate(g.prize, 200)}\nBy: ${userLine(actor.id, actor.user.tag)}\nEnds: ${timestamp(g.ends_at, "f")}`);
          await interaction.editReply(`Giveaway #${id} is live: ${message.url}`);
          return;
        }
        const g = requireGiveaway(interaction.options.getInteger("id", true));
        if (sub === "end") {
          if (g.status !== "running") {
            throw new UserError(notRunning(g));
          }
          // dming the winners can take longer than discord's 3 seconds, so answer "working on it" first
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const winners = await finish(interaction.client, g, actor.id);
          if (winners === null) {
            await interaction.editReply(notRunning(get(g.id) ?? g));
            return;
          }
          await interaction.editReply({ content: `Ended. Winners: ${winners.length ? mentionList(winners) : "nobody"}`, allowedMentions: { parse: [] } });
        } else if (sub === "reroll") {
          if (g.status !== "ended") {
            throw new UserError(g.status === "cancelled" ? `Giveaway #${g.id} was cancelled, there are no winners to reroll.` : `Giveaway #${g.id} is not ended yet.`);
          }
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const guild = await interaction.client.guilds.fetch(config.guildId);
          if (!membersLoaded()) await guild.members.fetch();
          // re-read after the wait: a second reroll at the same time must not overwrite this one's winners
          const latest = get(g.id)!;
          const before = latest.winner_ids ? latest.winner_ids.split(",") : [];
          const fresh = draw(eligibleEntries(guild, latest, before), interaction.options.getInteger("count") ?? 1);
          run("UPDATE giveaways SET winner_ids = ? WHERE id = ?", [...before, ...fresh].join(","), g.id);
          await refresh(interaction.client, get(g.id)!).catch((error: unknown) => console.error("Giveaway card update failed", brief(error)));
          // nobody left: only the staff member hears it (the reply below), not the whole channel
          if (fresh.length > 0) {
            await announce(interaction.client, g, fresh, true);
          }
          await modLog(interaction.client, accents.gold, `Giveaway ${g.id} rerolled`, `By: ${userLine(actor.id, actor.user.tag)}\nNew: ${fresh.length ? mentionList(fresh) : "nobody left"}`);
          await interaction.editReply({ content: fresh.length ? `New winner(s): ${mentionList(fresh)}` : "Nobody left to draw.", allowedMentions: { parse: [] } });
        } else {
          if (g.status !== "running") {
            throw new UserError(notRunning(g));
          }
          // before the defer and only while running, so an end tick in between cant get overwritten
          if (changes("UPDATE giveaways SET status = 'cancelled' WHERE id = ? AND status = 'running'", g.id) === 0) {
            throw new UserError(notRunning(get(g.id) ?? g));
          }
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          // the cancel is saved: a failed card edit must not say "try again", that would only say "already cancelled"
          await refresh(interaction.client, get(g.id)!).catch((error: unknown) => console.error("Giveaway card update failed", brief(error)));
          await modLog(interaction.client, accents.grey, `Giveaway ${g.id} cancelled`, `By: ${userLine(actor.id, actor.user.tag)}`);
          await interaction.editReply(`Giveaway #${g.id} cancelled.`);
        }
      },
    },
  ],
  components: [
    {
      prefix: "giveaway-enter",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const g = get(Number(rawId));
        if (!g || g.status !== "running" || g.ends_at <= Date.now()) {
          throw new UserError("This giveaway is over.");
        }
        // a fast double click would enter and leave again right away
        if (!firstPress(presses, `${g.id}:${member.id}`, Date.now(), 2_000)) {
          await interaction.deferUpdate();
          return;
        }
        const inIt = one("SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?", g.id, member.id);
        if (inIt) {
          run("DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?", g.id, member.id);
          refreshSoon(interaction.client, g.id);
          await interaction.reply({ content: `You left the giveaway for **${g.prize}**.`, flags: MessageFlags.Ephemeral });
          return;
        }
        const why = blocked(g, member);
        if (why === linkNeeded) {
          await interaction.reply({
            components: [card(theme.color).addTextDisplayComponents(text(why)), linkButtonRow()],
            flags: cardFlags | MessageFlags.Ephemeral,
          });
          return;
        }
        if (why) {
          throw new UserError(why);
        }
        run("INSERT OR IGNORE INTO giveaway_entries (giveaway_id, user_id) VALUES (?, ?)", g.id, member.id);
        refreshSoon(interaction.client, g.id);
        await interaction.reply({ content: `You're in for **${g.prize}**! Good luck. Press the button again to leave.`, flags: MessageFlags.Ephemeral });
      },
    },
  ],
  register(client) {
    client.once(Events.ClientReady, () => {
      every(30_000, "giveaways", async () => {
        for (const g of all<Giveaway>("SELECT * FROM giveaways WHERE status = 'running' AND ends_at <= ?", Date.now())) {
          await finish(client, g);
        }
      });
    });
  },
};
