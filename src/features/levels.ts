// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  AttachmentBuilder,
  Events,
  InteractionContextType,
  MessageFlags,
  SectionBuilder,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  SlashCommandBuilder,
  ThumbnailBuilder,
  type Client,
  type GuildMember,
} from "discord.js";
import { accents, card, cardFlags, divider, text } from "../cards.ts";
import { config } from "../config.ts";
import { all, getValue, inTransaction, one, run, setValue } from "../db.ts";
import { recentWeekKeys, weekKey as localWeek } from "../dailyDay.ts";
import { every, listen, brief } from "../events.ts";
import {
  accounts, channels, levelRoles, locale, memberDividers, moderationMode, noXpChannels, optionalIds, rankNames, roleMenus, roles, streams, xpBoosters,
} from "../guild.ts";
import { allGulagRecords, dropGulagRoles, gulagRecord } from "../gulagStore.ts";
import { isRaidMember, raidActive } from "../raidGuard.ts";
import { drawLevelUp } from "../levelCard.ts";
import { levelOf, progressBar, rewardLevel, voiceFactor, wordXp } from "../levelMath.ts";
import { refreshCard, registerCard, type ManagedCard } from "../managedCards.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, requireAdmin } from "../permissions.ts";
import { theme } from "../theme.ts";
import { membersLoaded } from "./join.ts";
import { UserError, type Feature } from "../types.ts";
import { isVerified, linkButtonRow, sendLinkDm } from "../verifyPrompt.ts";

// chat = xp per word, once a minute; reactions = 25 xp every 5 minutes (giving and
// getting share one wait); voice = 5 xp a minute when unmuted, undeafened, not alone, not in AFK, slowing down after
// 2 hours of one call. boosters multiply all of it.
const WORD_XP = 3;
const MESSAGE_CAP = 60;
const TEXT_COOLDOWN_MS = 60_000;
const REACTION_XP = 25;
const REACTION_COOLDOWN_MS = 5 * 60_000;
const VOICE_XP = 5;
const VOICE_BREAK_MS = 30 * 60_000; // leaving for less than this doesn't start a fresh session
const PAGE = 10;

run(`CREATE TABLE IF NOT EXISTS levels (
  user_id TEXT PRIMARY KEY,
  text_xp INTEGER NOT NULL DEFAULT 0,
  voice_xp INTEGER NOT NULL DEFAULT 0,
  last_text_at INTEGER NOT NULL DEFAULT 0
)`);
if (!one("SELECT 1 FROM pragma_table_info('levels') WHERE name = 'last_reaction_at'")) {
  run("ALTER TABLE levels ADD COLUMN last_reaction_at INTEGER NOT NULL DEFAULT 0");
}

interface Row {
  user_id: string;
  text_xp: number;
  voice_xp: number;
  last_text_at: number;
  last_reaction_at: number;
}

/** highest role booster times the channel booster */
function boost(member: GuildMember, channelId?: string): number {
  const role = Math.max(
    1,
    member.premiumSince ? xpBoosters.boosting : 1,
    ...[...xpBoosters.roles].filter(([id]) => member.roles.cache.has(id)).map(([, x]) => x),
  );
  return role * (channelId ? (xpBoosters.channels.get(channelId) ?? 1) : 1);
}

type Board = "all" | "chat" | "voice";
const orderBy: Record<Board, string> = { all: "text_xp + voice_xp", chat: "text_xp", voice: "voice_xp" };

const row = (userId: string): Row =>
  one<Row>("SELECT * FROM levels WHERE user_id = ?", userId) ?? { user_id: userId, text_xp: 0, voice_xp: 0, last_text_at: 0, last_reaction_at: 0 };
type Scores = Pick<Row, "user_id" | "text_xp" | "voice_xp">;
const total = (r: Scores): number => r.text_xp + r.voice_xp;
export const levelFor = (userId: string): number => levelOf(total(row(userId))).level;

// weekly XP for the Sunday top chatters post.
run("CREATE TABLE IF NOT EXISTS levels_week (user_id TEXT NOT NULL, week TEXT NOT NULL, xp INTEGER NOT NULL, PRIMARY KEY (user_id, week))");
// a week ends with its last count day (dayStartHour and timeZone), when the top chatters are posted. xp after that counts for the next week
export const weekKey = (now = new Date()): string => localWeek(now.getTime());

// old weeks are only needed for the sunday post, 8 weeks back is plenty
function pruneWeeks(): void {
  const keep = recentWeekKeys(Date.now(), 9);
  run(`DELETE FROM levels_week WHERE week NOT IN (${keep.map(() => "?").join(", ")})`, ...keep);
}
export const weeklyTop = (week: string, limit: number): { user_id: string; xp: number }[] =>
  all<{ user_id: string; xp: number }>("SELECT user_id, xp FROM levels_week WHERE week = ? ORDER BY xp DESC LIMIT ?", week, limit);

const scoreOf = (r: Scores, board: Board): number => (board === "chat" ? r.text_xp : board === "voice" ? r.voice_xp : total(r));

// built at most once a minute: /rank and /leaderboard read the whole table, and anyone can spam them
const boards = new Map<Board, { at: number; rows: Scores[] }>();
function sortedBoard(client: Client, board: Board): Scores[] {
  const cached = boards.get(board);
  if (cached && Date.now() - cached.at < 60_000) {
    return cached.rows;
  }
  const rows = all<Scores>(`SELECT user_id, text_xp, voice_xp FROM levels WHERE ${orderBy[board]} > 0 ORDER BY ${orderBy[board]} DESC`).filter((r) => stillHere(client, r.user_id));
  boards.set(board, { at: Date.now(), rows });
  return rows;
}

/** rank among members still here, so /rank and the board agree */
function place(client: Client, userId: string, board: Board): number {
  const score = scoreOf(row(userId), board);
  return sortedBoard(client, board).filter((r) => r.user_id !== userId && scoreOf(r, board) > score).length + 1;
}

// people who left keep their xp (it's back if they return) but leave the board; until the member list is loaded
// nobody is hidden
function stillHere(client: Client, userId: string): boolean {
  const guild = client.guilds.cache.get(config.guildId);
  return !guild || !membersLoaded() || guild.members.cache.has(userId);
}

async function syncReward(member: GuildMember, level: number): Promise<string | undefined> {
  const reached = rewardLevel(level, [...levelRoles.keys()]);
  if (reached === undefined) {
    return undefined;
  }
  const target = levelRoles.get(reached)!;
  // only lower reward roles go; higher ones people already had stay.
  const lower = [...levelRoles].filter(([lvl, role]) => lvl < reached && member.roles.cache.has(role)).map(([, role]) => role);
  await swapRoles(member, lower, member.roles.cache.has(target) ? undefined : target, `Reached level ${level}`);
  return target;
}

/** level roles other than the one for this level that must go: lower ones, and the ones in moved at any level */
// a reward role that can't be given (skip: above the bot) leaves the lower ones, or they'd end up with nothing
const otherRoles = (reached: number | undefined, moved: ReadonlySet<string>, skip: ReadonlySet<string> = new Set()): string[] => {
  const keepLower = reached !== undefined && skip.has(levelRoles.get(reached) ?? "");
  return [...levelRoles].filter(([lvl, role]) => (lvl < (reached ?? 0) ? !keepLower : moved.has(role) && lvl !== reached)).map(([, role]) => role);
};

/** the reward role this level should have: lower ones and roles that stopped being level roles go (role ids moved, or
 * they rejoined). higher ones stay like in syncReward: after a lost database a role earned before must not go. only
 * moved ones (a remap gave them another level) go at any level, held for their old level they'd stay otherwise */
async function fixReward(member: GuildMember, give = true, skip: ReadonlySet<string> = new Set(), dropped: readonly string[] = [], moved: ReadonlySet<string> = new Set()): Promise<boolean> {
  const reached = rewardLevel(levelFor(member.id), [...levelRoles.keys()]);
  const want = reached === undefined ? undefined : levelRoles.get(reached);
  const extra = [...otherRoles(reached, moved, skip), ...dropped].filter((role) => role !== want && member.roles.cache.has(role) && !skip.has(role));
  const missing = give && want !== undefined && !member.roles.cache.has(want) && !skip.has(want) ? want : undefined;
  await swapRoles(member, extra, missing, "Level roles fixed to match the level");
  return extra.length > 0 || missing !== undefined;
}

/** the jail record gives its roles back on release, so it follows the same rules as a free member (moved: every level
 * role for /xp remove and reset, the remapped ones for a resync) */
function fitJailRoles(userId: string, dropped: readonly string[], moved: ReadonlySet<string> = new Set(), skip: ReadonlySet<string> = new Set()): void {
  const reached = rewardLevel(levelFor(userId), [...levelRoles.keys()]);
  dropGulagRoles(userId, new Set([...otherRoles(reached, moved, skip), ...dropped]));
}

/** level roles the last map had at another level: members may hold them for that old level */
export function movedLevelRoles(stored: string | undefined, now: ReadonlyMap<number, string>): Set<string> {
  try {
    const old = JSON.parse(stored ?? "[]") as unknown;
    // tried maps pile up, so one role can be stored at several levels
    const before: unknown[][] = Array.isArray(old) ? old.filter((pair) => Array.isArray(pair)) : [];
    return new Set([...now].filter(([lvl, role]) => before.some((pair) => String(pair[1]) === role && Number(pair[0]) !== lvl)).map(([, role]) => role));
  } catch {
    return new Set();
  }
}

/** one role per call: a list remove sends the whole role list from the cache, which can still miss a role just added.
 * the new one goes first: if it fails (above the bot) the old one stays */
async function swapRoles(member: GuildMember, remove: string[], add: string | undefined, reason: string): Promise<void> {
  if (add) {
    await member.roles.add(add, reason);
  }
  for (const role of remove) {
    await member.roles.remove(role, reason);
  }
}

// an old level role that's now some other role in guild.json stays where it is
const inUseRoles = (): Set<string> =>
  new Set([
    ...Object.values(roles), ...levelRoles.values(), ...memberDividers, ...xpBoosters.roles.keys(),
    ...roleMenus.flatMap((menu) => menu.roles.map((role) => role.id)), streams.pingRole, optionalIds.weeklyYapperRole,
  ]);

/** level roles taken out of guild.json, from the last map or the last resync */
function droppedIds(): string[] {
  const inUse = inUseRoles();
  const keys = ["levels.roles", "levels.tried", "levels.dropped"];
  return [...new Set(keys.flatMap((key) => droppedLevelRoles(getValue(key), inUse)))];
}

/** the dropped level roles the bot can still take off */
export function droppedRoles(guild: { roles: { cache: Map<string, { editable: boolean }> } }): string[] {
  return droppedIds().filter((id) => guild.roles.cache.get(id)?.editable === true);
}

// runs once for every new levelRoles map in guild.json, then never again
const roleMapKey = JSON.stringify([...levelRoles].sort(([a], [b]) => a - b));

/** level roles of the last map that are gone from guild.json: members still hold them, so they're taken off too */
export function droppedLevelRoles(stored: string | undefined, inUse: ReadonlySet<string>): string[] {
  try {
    const old = JSON.parse(stored ?? "[]") as unknown;
    return Array.isArray(old) ? old.map((pair) => (Array.isArray(pair) ? String(pair[1]) : "")).filter((id) => /^\d{17,20}$/u.test(id) && !inUse.has(id)) : [];
  } catch {
    return [];
  }
}
/** every map tried since the last one that finished: each handed out roles members may still hold */
function addTried(tried: string | undefined): string {
  let old: unknown = [];
  try {
    old = JSON.parse(tried ?? "[]");
  } catch {
    // a broken value only loses the old tries, the current map still goes in
  }
  const pairs = new Set((Array.isArray(old) ? old : []).map((pair) => JSON.stringify(pair)));
  for (const pair of levelRoles) pairs.add(JSON.stringify(pair));
  return `[${[...pairs].join(",")}]`;
}

let resyncTries = 0;
async function resyncRewards(client: Client): Promise<void> {
  const guild = client.guilds.cache.get(config.guildId);
  // a map that never finished (a role was blocked) still handed out roles, so it counts until one finishes
  const tried = getValue("levels.tried");
  if ((tried === undefined && getValue("levels.roles") === roleMapKey) || resyncTries >= 3 || !guild || !membersLoaded()) {
    return;
  }
  resyncTries += 1;
  // a role above the bot (or deleted) would fail once per member, thousands of 403s get the bot's ip blocked for a while
  const dropped = droppedRoles(guild);
  // a dropped role still there but above the bot would be forgotten with members keeping it, so it blocks too
  const stuck = droppedIds().filter((id) => guild.roles.cache.get(id)?.editable === false);
  const blocked = new Set([...levelRoles.values(), ...stuck].filter((id) => guild.roles.cache.get(id)?.editable !== true));
  if (blocked.size > 0 && resyncTries === 1) {
    await modLog(
      client,
      accents.gold,
      "Level roles skipped",
      `${theme.botName} can't give or take ${[...blocked].map((id) => `<@&${id}>`).join(", ")} (deleted, or above ${theme.botName}'s role). Fix it and restart the bot.` +
        (stuck.length > 0 ? `\n${stuck.map((id) => `<@&${id}>`).join(", ")}: no longer level roles. Once they're below ${theme.botName}'s role, ${theme.botName} takes them off everyone.` : ""),
    );
  }
  // a new role or a lost database moves nothing, so roles earned before stay
  const moved = new Set([...movedLevelRoles(getValue("levels.roles"), levelRoles), ...movedLevelRoles(tried, levelRoles)]);
  setValue("levels.tried", addTried(tried));
  // jailed members are skipped below, their roles wait in the record (also for those who left)
  const fitRecords = () => {
    for (const record of allGulagRecords()) fitJailRoles(record.user_id, dropped, moved, blocked);
  };
  fitRecords();
  let fixed = 0;
  let failed = 0;
  let seen = 0;
  for (const member of guild.members.cache.values()) {
    // a member with nothing to fix never really waits, so 50k in a row would block every button for seconds
    if (++seen % 500 === 0) await new Promise((resolve) => setImmediate(resolve));
    // jail and raid hold keep their own role lists
    if (member.user.bot || gulagRecord(member.id) || isRaidMember(member.id)) {
      continue;
    }
    // news-only people lose roles that now mean a higher level, and get theirs when they take the Member role
    try {
      fixed += (await fixReward(member, member.roles.cache.has(roles.member), blocked, dropped, moved)) ? 1 : 0;
    } catch (error) {
      failed += 1;
      console.error(`Level roles for ${member.id} failed`, brief(error));
    }
  }
  // again: someone jailed while the loop ran was skipped with the old roles in their record
  fitRecords();
  // done only when nobody failed and nothing was skipped; 3 tries a start, then it waits for the next start
  if (failed === 0 && blocked.size === 0) {
    // members held by a raid were skipped: giveBack takes the dropped roles off when they're let in
    setValue("levels.dropped", JSON.stringify(dropped.map((id) => [0, id])));
    setValue("levels.roles", roleMapKey);
    run("DELETE FROM kv WHERE key = 'levels.tried'");
  }
  console.log(`Level roles checked against the new list (${fixed} member(s) fixed, ${failed} failed)`);
}

const noXp = (channelId: string, parentId?: string | null): boolean =>
  [channelId, parentId].some((id) => !!id && (id === channels.commands || noXpChannels.has(id)));

/** the database part of addXp, with the level before and after */
function writeXp(member: GuildMember, kind: "text" | "voice", amount: number, now = 0, weekly = true): [before: number, after: number] {
  const before = levelOf(total(row(member.id))).level;
  const column = kind === "text" ? "text_xp" : "voice_xp";
  run(
    `INSERT INTO levels (user_id, ${column}, last_text_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET ${column} = ${column} + excluded.${column}, last_text_at = MAX(last_text_at, excluded.last_text_at)`,
    member.id,
    amount,
    now,
  );
  if (weekly) {
    run(
      "INSERT INTO levels_week (user_id, week, xp) VALUES (?, ?, ?) ON CONFLICT(user_id, week) DO UPDATE SET xp = xp + excluded.xp",
      member.id,
      weekKey(),
      amount,
    );
  }
  return [before, levelOf(total(row(member.id))).level];
}

async function addXp(member: GuildMember, kind: "text" | "voice", amount: number, now = 0, weekly = true): Promise<void> {
  await announce(member, ...writeXp(member, kind, amount, now, weekly));
}

async function announce(member: GuildMember, before: number, after: number): Promise<void> {
  if (after > before) {
    // a failed post must not stop the voice tick for everyone after this member
    await levelUp(member, before, after).catch((error: unknown) => console.error("Level-up post failed", brief(error)));
  }
}

async function levelUp(member: GuildMember, from: number, level: number): Promise<void> {
  // /xp can reach someone in jail, held by the raid guard or news-only: no role and no public post for them, release
  // or taking the Member role gives it
  if (gulagRecord(member.id) || isRaidMember(member.id) || !member.roles.cache.has(roles.member)) {
    return;
  }
  const reward = await syncReward(member, level).catch((error: unknown) => {
    console.error("Level reward failed", brief(error));
    return undefined;
  });
  // once, at level 5: a private nudge to link the account.
  if (level >= 5 && !isVerified(member) && !getValue(`levelnudge:${member.id}`)) {
    setValue(`levelnudge:${member.id}`, "1");
    await sendLinkDm(member, "You're on a roll!", `You just reached **level ${level}** on the ${theme.serverName} Discord. Link your ${accounts.platform} account so staff know who you are.`);
  }
  const channel = await member.client.channels.fetch(channels.levels);
  if (!channel?.isSendable()) {
    return;
  }
  // a new role, also when a jump skipped past the reward level (4 -> 6)
  const before = rewardLevel(from, [...levelRoles.keys()]);
  const unlocked = reward && (before === undefined || levelRoles.get(before) !== reward) ? reward : undefined;
  const avatar = await fetch(member.displayAvatarURL({ extension: "png", size: 128 }), { signal: AbortSignal.timeout(5_000) })
    .then(async (response) => (response.ok ? Buffer.from(await response.arrayBuffer()) : null))
    .catch(() => null);
  const picture = await drawLevelUp(avatar, from, level);
  if (picture) {
    const sent = await channel
      .send({
        content: `<@${member.id}> reached level **${level}**!${unlocked ? `\n-# New role unlocked: <@&${unlocked}>` : ""}`,
        files: [new AttachmentBuilder(picture, { name: "level-up.png" })],
        allowedMentions: { users: pings(member.id) },
      })
      .then(
        () => true,
        (error: unknown) => {
          console.error("Level-up picture failed, sending the card", brief(error));
          return false;
        },
      );
    if (sent) {
      return;
    }
  }
  // canvas cant run here or the picture didnt go out: the small card instead
  const box = card(theme.color).addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(text(`## Level-up!\n## ${from} • ${level}`))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(member.displayAvatarURL({ extension: "png", size: 128 }))),
  );
  if (unlocked) {
    box.addTextDisplayComponents(text(`-# New role unlocked: <@&${unlocked}>`));
  }
  await channel.send({
    components: [text(`<@${member.id}> reached level **${level}**!`), box],
    flags: cardFlags,
    allowedMentions: { users: pings(member.id) },
  });
}

// /levelping off: the post still names them, just without the ping
export const pings = (userId: string): string[] => (getValue(`levelping:off:${userId}`) ? [] : [userId]);

/** 25 xp for giving or getting a reaction, at most once every 5 minutes (one shared wait) */
async function reactionXp(member: GuildMember | null, channelId: string): Promise<void> {
  const now = Date.now();
  if (!eligible(member) || now - row(member.id).last_reaction_at < REACTION_COOLDOWN_MS) {
    return;
  }
  run(
    "INSERT INTO levels (user_id, last_reaction_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_reaction_at = excluded.last_reaction_at",
    member.id,
    now,
  );
  await addXp(member, "text", Math.round(REACTION_XP * boost(member, channelId)));
}

/** only people who can really chat: news-only and raid-held members earn nothing (the news-only dm says so) */
function eligible(member: GuildMember | null): member is GuildMember {
  return (
    member !== null &&
    !member.user.bot &&
    member.guild.id === config.guildId &&
    member.roles.cache.has(roles.member) &&
    !gulagRecord(member.id) &&
    !isRaidMember(member.id)
  );
}

// voice sessions live in memory: a bot restart gives everyone a fresh 2 hours, which is fine
const sessions = new Map<string, { start: number; last: number }>();

// last rewarded message per member, for the repeat check; dropped after an hour so the map stays small
const lastText = new Map<string, { text: string; at: number }>();
const LAST_TEXT_KEEP_MS = 60 * 60_000;

/** how long this member's current call has gone on (breaks under 30 minutes don't count as leaving) */
function voiceSession(userId: string, now: number): number {
  const s = sessions.get(userId);
  if (!s || now - s.last > VOICE_BREAK_MS) {
    sessions.set(userId, { start: now, last: now });
    return 0;
  }
  s.last = now;
  return now - s.start;
}

async function voiceTick(client: Client): Promise<void> {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) {
    return;
  }
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.last > VOICE_BREAK_MS) {
      sessions.delete(id);
    }
  }
  for (const [id, last] of lastText) {
    if (now - last.at > LAST_TEXT_KEEP_MS) {
      lastText.delete(id);
    }
  }
  // only people who are really talking count, also as company: a deafened alt or idle friend doesn't make you "not alone".
  const byChannel = new Map<string, GuildMember[]>();
  for (const state of guild.voiceStates.cache.values()) {
    const member = state.member;
    if (!state.channelId || state.channelId === guild.afkChannelId || noXp(state.channelId) || !member || !eligible(member)) {
      continue;
    }
    // suppress = stage audience, listening only
    if (state.selfMute || state.selfDeaf || state.serverMute || state.serverDeaf || state.suppress) {
      continue;
    }
    byChannel.set(state.channelId, [...(byChannel.get(state.channelId) ?? []), member]);
  }
  const talking = [...byChannel.values()].filter((members) => members.length >= 2).flat();
  const gains = talking
    .map((member) => ({ member, amount: Math.round(VOICE_XP * voiceFactor(voiceSession(member.id, now)) * boost(member, member.voice.channelId ?? undefined)) }))
    .filter(({ amount }) => amount > 0);
  // one transaction for everyone: a disk flush per write would hold up the whole bot with a full voice chat
  const levels = inTransaction(() => gains.map(({ member, amount }) => writeXp(member, "voice", amount)));
  for (const [i, { member }] of gains.entries()) {
    const [before, after] = levels[i] ?? [0, 0];
    await announce(member, before, after);
  }
}

function boardLines(client: Client, board: Board, page: number): string {
  const rows = sortedBoard(client, board).slice(page * PAGE, (page + 1) * PAGE);
  if (rows.length === 0) {
    return "Nobody here yet. Chat or hang out in voice to get on the board.";
  }
  return rows
    .map((r, i) => {
      const xp = scoreOf(r, board);
      return `**${page * PAGE + i + 1}.** <@${r.user_id}> · level ${levelOf(total(r)).level} · ${xp.toLocaleString(locale)} XP`;
    })
    .join("\n");
}

const boardName: Record<Board, string> = { all: "All-time", chat: "Chat", voice: "Voice" };

const levelsCard: ManagedCard = {
  key: "levels",
  channelId: channels.levels,
  async render(client) {
    return {
      components: [
        card(theme.color)
          .addTextDisplayComponents(text(`## ${theme.serverName} leaderboard\n${boardLines(client, "all", 0)}`))
          .addSeparatorComponents(divider())
          .addTextDisplayComponents(
            text("-# Chat and voice both give XP. `/rank` shows your level, `/leaderboard` shows more. Updates every few minutes."),
          ),
      ],
      files: [],
    };
  },
};

export const levelsFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("rank")
        .setDescription("Show your level, or someone else's")
        .setContexts(InteractionContextType.Guild)
        .addUserOption((o) => o.setName("member").setDescription("Whose level"))
        .toJSON(),
      async execute(interaction) {
        const user = interaction.options.getUser("member") ?? interaction.user;
        const r = row(user.id);
        const lvl = levelOf(total(r));
        await interaction.reply({
          components: [
            card(theme.color).addTextDisplayComponents(
              text(
                `## <@${user.id}>: level ${lvl.level}\n` +
                  `\`${progressBar(lvl.into, lvl.need)}\` ${lvl.into.toLocaleString(locale)} / ${lvl.need.toLocaleString(locale)} XP\n\n` +
                  `**Rank:** #${place(interaction.client, user.id, "all")} · **Total:** ${total(r).toLocaleString(locale)} XP\n` +
                  `**Chat:** ${r.text_xp.toLocaleString(locale)} XP (#${place(interaction.client, user.id, "chat")}) · **Voice:** ${r.voice_xp.toLocaleString(locale)} XP (#${place(interaction.client, user.id, "voice")})`,
              ),
            ),
          ],
          // public only in the bot channels: a command reply skips slowmode and the spam guard, so it can't flood chat
          flags: [channels.commands, channels.levels].includes(interaction.channelId) ? cardFlags : cardFlags | MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
        // only the person themself sees the link button, under their own rank.
        const self = interaction.inCachedGuild() && user.id === interaction.user.id ? interaction.member : null;
        if (self && !isVerified(self)) {
          await interaction.followUp({
            components: [
              card(theme.color).addTextDisplayComponents(
                text(`Your ${accounts.platform} account isn't linked yet. Press **Link my ${accounts.platform} account** to link it.`),
              ),
              linkButtonRow(),
            ],
            flags: cardFlags | MessageFlags.Ephemeral,
          });
        }
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("levelping")
        .setDescription("Turn the ping on your level-up posts on or off")
        .setContexts(InteractionContextType.Guild)
        .addBooleanOption((o) => o.setName("ping").setDescription("Ping me when I level up").setRequired(true))
        .toJSON(),
      async execute(interaction) {
        const on = interaction.options.getBoolean("ping", true);
        if (on) {
          run("DELETE FROM kv WHERE key = ?", `levelping:off:${interaction.user.id}`);
        } else {
          setValue(`levelping:off:${interaction.user.id}`, "1");
        }
        await interaction.reply({
          content: on ? "Level-up posts will ping you again." : "Level-up posts will still show your name, but won't ping you.",
          flags: MessageFlags.Ephemeral,
        });
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("boosters")
        .setDescription("Roles and channels that give extra XP")
        .setContexts(InteractionContextType.Guild)
        .toJSON(),
      async execute(interaction) {
        const boosterRole = interaction.guild?.roles.premiumSubscriberRole;
        const lines = [
          ...(xpBoosters.boosting > 1 ? [`${boosterRole ? `<@&${boosterRole.id}>` : "Server boosters"} · ${xpBoosters.boosting.toLocaleString(locale)}x XP`] : []),
          ...[...xpBoosters.roles].map(([id, times]) => `<@&${id}> · ${times.toLocaleString(locale)}x XP`),
          ...[...xpBoosters.channels].map(([id, times]) => `<#${id}> · ${times.toLocaleString(locale)}x XP`),
        ];
        await interaction.reply({
          components: [card(theme.color).addTextDisplayComponents(text(`## XP boosters\n${lines.length > 0 ? lines.join("\n") : "No XP boosters right now."}`))],
          flags: cardFlags | MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("leaderboard")
        .setDescription("Top members by XP")
        .setContexts(InteractionContextType.Guild)
        .addStringOption((o) =>
          o.setName("type").setDescription("Which board").addChoices(
            { name: "All-time", value: "all" },
            { name: "Chat", value: "chat" },
            { name: "Voice", value: "voice" },
          ),
        )
        .addIntegerOption((o) => o.setName("page").setDescription("Page").setMinValue(1).setMaxValue(100))
        .toJSON(),
      async execute(interaction) {
        const board = (interaction.options.getString("type") ?? "all") as Board;
        const page = (interaction.options.getInteger("page") ?? 1) - 1;
        await interaction.reply({
          components: [card(theme.color).addTextDisplayComponents(text(`## ${boardName[board]} leaderboard · page ${page + 1}\n${boardLines(interaction.client, board, page)}`))],
          flags: cardFlags | MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("xp")
        .setDescription(`${rankNames.admin} and up: fix someone's XP`)
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addSubcommand((s) =>
          s.setName("add").setDescription("Give chat XP").addUserOption((o) => o.setName("member").setDescription("Member").setRequired(true))
            .addIntegerOption((o) => o.setName("amount").setDescription("XP").setRequired(true).setMinValue(1).setMaxValue(1_000_000)),
        )
        .addSubcommand((s) =>
          s.setName("remove").setDescription("Take XP").addUserOption((o) => o.setName("member").setDescription("Member").setRequired(true))
            .addIntegerOption((o) => o.setName("amount").setDescription("XP").setRequired(true).setMinValue(1).setMaxValue(1_000_000))
            .addStringOption((o) => o.setName("type").setDescription("Chat XP (default) or voice XP").addChoices({ name: "Chat", value: "text" }, { name: "Voice", value: "voice" })),
        )
        .addSubcommand((s) =>
          s.setName("reset").setDescription("Set all XP to 0").addUserOption((o) => o.setName("member").setDescription("Member").setRequired(true)),
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        requireAdmin(actor, "/xp");
        // a level-up dm can take longer than discord's 3 seconds, so answer "working on it" first
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const user = interaction.options.getUser("member", true);
        const sub = interaction.options.getSubcommand();
        const amount = interaction.options.getInteger("amount") ?? 0;
        let fetchFailed = false;
        // only "unknown member" means they left: after a discord hiccup the reply must say the role wasn't updated
        const member = await actor.guild.members.fetch(user.id).catch((error: { code?: number }) => {
          if (error.code !== RESTJSONErrorCodes.UnknownMember) fetchFailed = true;
          return null;
        });
        let roleFailed = fetchFailed;
        const blocked = new Set([...levelRoles.values()].filter((id) => actor.guild.roles.cache.get(id)?.editable !== true));
        if (sub === "add") {
          if (!member) {
            throw new UserError(fetchFailed ? "Couldn't reach Discord, try again in a minute." : "This user is not on the server.");
          }
          await addXp(member, "text", amount, 0, false); // staff fixes do not count for the weekly top
          fitJailRoles(user.id, droppedRoles(actor.guild), new Set(), blocked);
        } else {
          if (sub === "remove") {
            // farmed voice xp can be taken without a full reset
            const column = interaction.options.getString("type") === "voice" ? "voice_xp" : "text_xp";
            run(`UPDATE levels SET ${column} = MAX(0, ${column} - ?) WHERE user_id = ?`, amount, user.id);
            // farmed xp must not win this week's top chatter either
            run("UPDATE levels_week SET xp = MAX(0, xp - ?) WHERE user_id = ? AND week = ?", amount, user.id, weekKey());
          } else {
            run("DELETE FROM levels WHERE user_id = ?", user.id);
            run("DELETE FROM levels_week WHERE user_id = ?", user.id);
          }
          // reward roles above the new level go; the right one for the new level stays or comes back.
          const level = levelOf(total(row(user.id))).level;
          const above = [...levelRoles].filter(([lvl, role]) => lvl > level && member?.roles.cache.has(role)).map(([, role]) => role);
          fitJailRoles(user.id, droppedRoles(actor.guild), new Set(levelRoles.values()), blocked);
          // the xp already changed: an error here must not read as "try again", that would take it twice
          try {
            if (member && above.length > 0) {
              await swapRoles(member, above, undefined, `XP ${sub} by ${actor.user.tag}`);
            }
            if (member && !gulagRecord(member.id) && !isRaidMember(member.id) && member.roles.cache.has(roles.member)) {
              await syncReward(member, level);
            }
          } catch (error) {
            roleFailed = true;
            console.error(`Level role for ${user.id} after /xp ${sub} failed`, brief(error));
          }
        }
        const now = levelOf(total(row(user.id)));
        await modLog(
          interaction.client,
          accents.grey,
          `XP ${sub}`,
          `Member: ${userLine(user.id, user.tag)}\nBy: ${userLine(actor.id, actor.user.tag)}` +
            (sub === "reset" ? "" : `\nAmount: ${amount}`) +
            `\nNow: level ${now.level}` +
            (roleFailed ? "\nLevel role not updated" : ""),
        );
        await interaction.editReply(
          `${user.tag} is now level ${now.level}.` +
            (fetchFailed
              ? " XP changed, but Discord didn't answer, so the level role wasn't updated."
              : roleFailed
                ? ` XP changed, but the level role couldn't be updated (is it above ${theme.botName}'s role?).`
                : ""),
        );
      },
    },
  ],
  register(client) {
    registerCard(levelsCard);
    listen(client, Events.MessageCreate, async (message) => {
      if (!message.inGuild() || message.webhookId || message.author.bot || noXp(message.channelId, message.channel.isThread() ? message.channel.parentId : null)) {
        return;
      }
      const words = wordXp(message.content, WORD_XP, MESSAGE_CAP);
      const member = message.member;
      const now = Date.now();
      // a message with no real words doesn't use up the minute
      if (words === 0 || !eligible(member) || now - row(member.id).last_text_at < TEXT_COOLDOWN_MS) {
        return;
      }
      // the same text pasted again every minute earns nothing
      const said = message.content.trim().toLowerCase();
      if (lastText.get(member.id)?.text === said) {
        return;
      }
      lastText.set(member.id, { text: said, at: now });
      await addXp(member, "text", Math.round(words * boost(member, message.channelId)), now);
    });
    listen(client, Events.MessageReactionAdd, async (reaction, user) => {
      if (user.bot) {
        return;
      }
      // known without a fetch, so skip the api call when nothing can be earned
      if (reaction.message.guildId !== config.guildId || noXp(reaction.message.channelId)) {
        return;
      }
      // someone who can't earn xp (no Member role, jailed) skips the fetch too, the member list is in the cache
      if (membersLoaded() && !eligible(client.guilds.cache.get(config.guildId)?.members.cache.get(user.id) ?? null)) {
        return;
      }
      // reaction spam on old messages: a giver still waiting skips the fetch (the author of an uncached message misses out)
      if (reaction.message.partial && Date.now() - row(user.id).last_reaction_at < REACTION_COOLDOWN_MS) {
        return;
      }
      const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
      if (!message?.inGuild() || message.guildId !== config.guildId || message.webhookId || noXp(message.channelId, message.channel.isThread() ? message.channel.parentId : null)) {
        return;
      }
      if (message.author.id === user.id) {
        return;
      }
      const giver = await message.guild.members.fetch(user.id).catch(() => null);
      // an alt without the Member role (or in Jail) must not farm xp for someone else
      if (!eligible(giver)) {
        return;
      }
      const getter = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
      for (const member of [giver, getter]) {
        await reactionXp(member, message.channelId);
      }
    });
    // xp stays when someone leaves; their level role comes back once they are let in (the Member role), not while held.
    // the jail role, not the jail record: on release the roles come back before the record is gone
    const giveBack = async (member: GuildMember): Promise<void> => {
      if (!member.user.bot && !member.roles.cache.has(roles.jail) && !isRaidMember(member.id) && levelFor(member.id) > 0) {
        // only lower roles go: after a lost database the level only drops, so a role earned before stays
        await fixReward(member, true, new Set(), droppedRoles(member.guild));
      }
    };
    listen(client, Events.GuildMemberUpdate, async (before, after) => {
      if (after.guild.id === config.guildId && !before.partial && !before.roles.cache.has(roles.member) && after.roles.cache.has(roles.member)) {
        await giveBack(after);
      }
    });
    // onboarding can hand the Member role out with the join itself, then there's no update to catch
    // during an enforced raid every joiner gets held, approve hands the Member role back and the update above catches that
    listen(client, Events.GuildMemberAdd, async (member) => {
      // a jailed member who rejoins gets the jail role back right after this, so the record decides here
      if (member.guild.id === config.guildId && member.roles.cache.has(roles.member) && !gulagRecord(member.id) && !(moderationMode === "enforce" && raidActive())) {
        await giveBack(member);
      }
    });
    client.once(Events.ClientReady, () => {
      every(60_000, "level roles check", () => resyncRewards(client));
      every(60_000, "voice xp", () => voiceTick(client));
      every(5 * 60_000, "levels card", () => refreshCard(client, "levels").then(() => undefined));
      every(86_400_000, "levels week prune", async () => pruneWeeks());
    });
  },
};
