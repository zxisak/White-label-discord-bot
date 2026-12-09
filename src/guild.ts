// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync, readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isSupportedCountry, type CountryCode } from "libphonenumber-js/max";

// every server-specific value (channel and role IDs, names, links) lives in guild.json.
// || and not ??: a host panel often sets an empty field to ""
const file = process.env.BOT_GUILD_FILE || resolve(dirname(fileURLToPath(import.meta.url)), "..", "guild.json");
if (!existsSync(file)) throw new Error("No guild.json yet: copy guild.example.json to guild.json and fill it in. See SETUP.md.");
const plainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
// notepad may save a byte order mark, JSON.parse refuses it
let parsed: unknown;
try {
  parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));
} catch (error) {
  throw new Error(
    `guild.json is not valid JSON (often a missing or extra comma, or the file isn't saved as UTF-8): ${error instanceof Error ? error.message : error}`,
  );
}
if (!plainObject(parsed)) throw new Error("guild.json must be one { ... } block, like guild.example.json.");
const raw = parsed;

const channelKeys = [
  "welcome", "rules", "general", "help", "bugReports", "feedback",
  "modLog", "modChat", "teamChat", "recruiting", "recruitingReview", "jail", "tickets", "polls", "commands", "levels", "giveaways", "events", "messageLogs", "memberLogs", "starboard", "counting", "honeypot", "staffChangelog", "media", "partnerships",
] as const;
const roleKeys = [
  "owner", "developer", "headAdmin", "admin", "headMod", "srMod", "moderator", "helper", "builder", "media", "staff", "member", "jail", "polls", "giveawayPing", "eventPing", "trialHelper", "trialBuilder", "staffDivider", "trialMod",
] as const;

/** features the owner can turn off with "off": [...]. the rest is the core (logs, jail, guards, help card) */
export const optionalFeatures = [
  "applications", "automod", "boost", "bugReports", "dailyCount", "eventPosts", "forum", "fun", "giveaways", "honeypot", "invites", "levels", "links", "polls", "promo", "reminders", "replies", "roleMenus", "streams", "tickets",
] as const;
export type OptionalFeature = (typeof optionalFeatures)[number];
// keys only these features use: may be left empty once all of them are off. [] = always optional
const channelOwners: Partial<Record<(typeof channelKeys)[number], readonly OptionalFeature[]>> = {
  bugReports: ["bugReports", "forum"], feedback: ["forum"], polls: ["polls"], levels: ["levels"], giveaways: ["giveaways"], events: ["eventPosts"],
  starboard: ["fun"], counting: ["dailyCount"], honeypot: ["honeypot"], tickets: ["tickets"], media: ["applications"], partnerships: [],
};
// ranks a server may not have are always optional: owner, admin and moderator are the ones every server needs
const roleOwners: Partial<Record<(typeof roleKeys)[number], readonly OptionalFeature[]>> = {
  polls: ["polls"], giveawayPing: ["giveaways"], eventPing: ["eventPosts"], media: ["applications"],
  developer: [], headAdmin: [], headMod: [], srMod: [], trialMod: [], helper: [], trialHelper: [], builder: [], trialBuilder: [],
};

const problems: string[] = [];
const snowflake = (value: unknown): value is string => typeof value === "string" && /^\d{17,20}$/u.test(value);

// a typo in a key name must stop the start too ("doxMode" would quietly mean the default). keys starting with _ are notes
function knownKeys(where: string, group: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of Object.keys(group)) {
    if (!key.startsWith("_") && !keys.includes(key)) problems.push(`${where}${key} (unknown name)`);
  }
}
knownKeys("", raw, [
  "guildId", "timeZone", "phoneRegion", "brand", "links", "accounts", "allowedIps", "inviteUrl", "websiteUrl", "moderation",
  "off", "channels", "roles", "noXpChannels", "levelRoles", "xpBoosters", "memberDividers", "roleMenus", "streams",
  "dayStartHour", "locale", "forumTags", "rankNames", "newsOnlyDm",
]);
function section(key: string, keys: readonly string[]): Record<string, unknown> {
  const value = raw[key];
  if (value === undefined) return {};
  if (!plainObject(value)) {
    problems.push(`${key} (must be a { ... } block)`);
    return {};
  }
  knownKeys(`${key}.`, value, keys);
  return value;
}

// discord refuses a link button over 512 characters or one it can't parse, and the whole card with it
const urlOk = (value: unknown): value is string => typeof value === "string" && value.length <= 512 && /^https:\/\/\S+$/u.test(value) && URL.canParse(value);

function optionalUrl(key: string): string {
  const value = raw[key];
  if (value === undefined || value === "") {
    return "";
  }
  if (urlOk(value)) {
    return value;
  }
  problems.push(key);
  return "";
}

// read first: which channel and role keys are required depends on it
const offRaw = raw.off ?? [];
if (!Array.isArray(offRaw) || !offRaw.every((name) => optionalFeatures.includes(name as OptionalFeature))) {
  problems.push(`off (names: ${optionalFeatures.join(", ")})`);
}
const off = new Set<unknown>(Array.isArray(offRaw) ? offRaw : []);
/** false when guild.json turns this feature off */
export const isOn = (feature: OptionalFeature): boolean => !off.has(feature);

function ids<const K extends string>(name: string, keys: readonly K[], extra: readonly string[], owners: Partial<Record<K, readonly OptionalFeature[]>>): Record<K, string> {
  const group = section(name, [...keys, ...extra]);
  const result = {} as Record<K, string>;
  for (const key of keys) {
    const value = group[key];
    const unused = owners[key]?.every((feature) => !isOn(feature)) ?? false;
    if (snowflake(value)) {
      result[key] = value;
    } else if (unused && (value === undefined || value === "")) {
      result[key] = "";
    } else {
      problems.push(`${name}.${key}`);
    }
  }
  return result;
}

// the discord server this bot runs in (right click the server icon > Copy Server ID)
export const guildId = snowflake(raw.guildId) ? raw.guildId : "";
if (!guildId) problems.push("guildId");

export const channels = ids("channels", channelKeys, ["appeals"], channelOwners);
export const roles = ids("roles", roleKeys, ["weeklyYapper"], roleOwners);

// a typo in a list must stop the start, not quietly drop that entry (a dropped channel id turns a guard off without a word)
function list(key: string, ok: (value: string) => boolean): string[] {
  const value = raw[key];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string" && ok(item))) {
    problems.push(key);
    return [];
  }
  return value as string[];
}
// white-label: the names people see and the card color. "#e8743b" style hex
const brandRaw = section("brand", ["serverName", "botName", "color"]);
const brandText = (key: string, fallback: string): string => {
  const value = brandRaw[key];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "string" && value.trim() !== "" && value.trim().length <= 32) {
    return value.trim();
  }
  problems.push(`brand.${key} (1 to 32 characters)`);
  return fallback;
};
const colorOk = typeof brandRaw.color === "string" && /^#[0-9a-f]{6}$/iu.test(brandRaw.color);
if (brandRaw.color !== undefined && !colorOk) problems.push("brand.color");
const brandColor = colorOk ? Number.parseInt((brandRaw.color as string).slice(1), 16) : 0xe8743b;
export const brand = { serverName: brandText("serverName", "Our Community"), botName: brandText("botName", "White Label Bot"), color: brandColor };

// the clock for daily count days, the weekly top chatters (both turn at dayStartHour there) and poll slots.
// an Area/City name ("America/New_York") or UTC: offsets like "+02:00" pass Intl but the process clock (TZ) ignores them
const zoneName = (zone: unknown): string => {
  try {
    const name = typeof zone === "string" ? new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone : "";
    return name === "UTC" || /^[A-Za-z]+\/[\w+\-/]+$/u.test(name) ? name : "";
  } catch {
    return "";
  }
};
if (raw.timeZone !== undefined && !zoneName(raw.timeZone)) problems.push("timeZone (a name like America/New_York, or UTC)");
// intl ignores case but TZ doesn't ("asia/tokyo" would leave polls on utc), so the clock gets the name intl resolves to
const resolvedZone = zoneName(raw.timeZone) || "UTC";
process.env.TZ = resolvedZone;
// members see the owner's spelling: intl resolves Europe/Kyiv to the old "Europe/Kiev", Asia/Kolkata to "Asia/Calcutta"
export const timeZone =
  typeof raw.timeZone === "string" && raw.timeZone.toLowerCase() !== resolvedZone.toLowerCase() && zoneName(raw.timeZone) ? raw.timeZone : resolvedZone;

// the hour a new day starts for the daily count, the weekly top chatters (sunday) and the question of the day. 0 = midnight
const hourOk = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23;
if (raw.dayStartHour !== undefined && !hourOk(raw.dayStartHour)) problems.push("dayStartHour (a whole hour from 0 to 23)");
export const dayStartHour = hourOk(raw.dayStartHour) ? raw.dayStartHour : 18;

// the news-only dm in join.ts hands out the Member role, so it stays off unless the owner turns it on
if (raw.newsOnlyDm !== undefined && typeof raw.newsOnlyDm !== "boolean") problems.push("newsOnlyDm (true or false)");
export const newsOnlyDm = raw.newsOnlyDm === true;

// how dates and numbers are written ("de" writes 1.234 and Dezember). the bot's texts stay as they are in the code
const localeOk = (value: unknown): value is string => {
  try {
    return typeof value === "string" && Intl.NumberFormat.supportedLocalesOf(value).length === 1;
  } catch {
    return false;
  }
};
if (raw.locale !== undefined && !localeOk(raw.locale)) problems.push("locale (a language code like en-GB, de, pt-BR, ja)");
export const locale = localeOk(raw.locale) ? raw.locale : "en-GB";

// words members see, so a server can use its own. 20 characters: discord's forum tag limit, and it keeps
// "<rank> and up: ..." command descriptions under discord's 100
function names<K extends string>(key: string, defaults: Record<K, string>, emptyOk: readonly NoInfer<K>[] = []): Record<K, string> {
  const raw = section(key, Object.keys(defaults));
  const out = { ...defaults };
  for (const name of Object.keys(defaults) as K[]) {
    const value = raw[name];
    if (value === undefined) continue;
    const empty = value === "" && emptyOk.includes(name);
    if (empty || (typeof value === "string" && value.trim() !== "" && value.trim().length <= 20)) out[name] = (value as string).trim();
    else problems.push(`${key}.${name} (1 to 20 characters${emptyOk.includes(name) ? `, or "" when there's no such rank` : ""})`);
  }
  return out;
}

// forum tag names the bot looks for
export const forumTags = names("forumTags", { solved: "Solved", open: "Open", fixed: "Fixed", planned: "Planned", done: "Done", declined: "Declined" });
// one tag can't stand for two statuses
if (new Set(Object.values(forumTags)).size < Object.keys(forumTags).length) problems.push("forumTags (each name only once)");

// rank names in the bot's texts ("Only Admin and up can..."). who can do what comes from the role ids, not these names.
// "" for a rank the server doesn't have: the texts leave it out. an empty role id means no such rank too
export const rankNames = names("rankNames", {
  owner: "Owner",
  developer: roles.developer ? "Developer" : "",
  admin: "Admin",
  headMod: roles.headMod ? "Head Mod" : "",
  srMod: roles.srMod ? "Sr Mod" : "",
  moderator: "Moderator",
  builder: roles.builder || roles.trialBuilder ? "Creator" : "",
}, ["developer", "headMod", "srMod", "builder"]);

// how the personal-info guard reads phone numbers written without a country code: "US", "GB", "JP"...
const regionRaw = raw.phoneRegion === undefined ? "US" : String(raw.phoneRegion).toUpperCase();
if (!isSupportedCountry(regionRaw)) problems.push("phoneRegion (a two-letter country code like US, GB, JP)");
export const phoneRegion: CountryCode = isSupportedCountry(regionRaw) ? regionRaw : "US";

// buttons on the welcome card, /links and the ad texts: the game, a group, a store, socials. up to 5, https only
export const links: { label: string; url: string }[] = [];
if (raw.links !== undefined && (!Array.isArray(raw.links) || raw.links.length > 5)) {
  problems.push("links");
} else {
  for (const [index, item] of ((raw.links ?? []) as unknown[]).entries()) {
    const { label, url } = plainObject(item) ? item : {};
    if (typeof label === "string" && label.trim() !== "" && label.length <= 80 && urlOk(url)) {
      links.push({ label: label.trim(), url });
    } else {
      problems.push(`links.${index}`);
    }
  }
}

// where members have an account outside discord ("Roblox", "Minecraft", "Steam"), empty = nowhere
const acc = section("accounts", ["platform", "linking"]);
if (acc.platform !== undefined && (typeof acc.platform !== "string" || acc.platform.length > 32)) problems.push("accounts.platform");
if (acc.linking !== undefined && typeof acc.linking !== "boolean") problems.push("accounts.linking");
export const accounts = {
  platform: typeof acc.platform === "string" ? acc.platform.trim() : "",
  // stays off until AGENT-ASK(account-linking) is built
  linking: acc.linking === true,
};
if (accounts.linking && !accounts.platform) problems.push("accounts.platform");
if (accounts.linking && !isOn("links")) problems.push("accounts.linking (account linking needs the links feature on)");
export const inviteUrl = optionalUrl("inviteUrl");
export const websiteUrl = optionalUrl("websiteUrl");

// a game server's own ipv4, so posting it isn't treated as doxxing (the guard only allows v4)
export const allowedIps: string[] = list("allowedIps", (value) => isIPv4(value));

// divider roles every member gets (looks only); the Staff divider is not in this list.
export const memberDividers: string[] = list("memberDividers", snowflake);

// optional ids: left out = that feature runs without it (no weekly role, appeals go to mod chat)
function optionalId(name: string, key: string): string {
  const group = raw[name];
  const value = plainObject(group) ? group[key] : undefined;
  if (value === undefined || value === "") {
    return "";
  }
  if (snowflake(value)) {
    return value;
  }
  problems.push(`${name}.${key}`);
  return "";
}
export const optionalIds = {
  weeklyYapperRole: optionalId("roles", "weeklyYapper"),
  appealsChannel: optionalId("channels", "appeals"),
};

export const noXpChannels = new Set<string>(list("noXpChannels", snowflake));

// optional level rewards: { "5": "<role id>", ... }. The role for the highest reached level is given.
export const levelRoles = new Map<number, string>();
const levelRaw = raw.levelRoles ?? {};
if (!plainObject(levelRaw)) problems.push('levelRoles (must be a { "5": "<role id>" } block)');
// with levels off nobody gets them, so the example's placeholder may stay
for (const [level, role] of Object.entries(plainObject(levelRaw) && isOn("levels") ? levelRaw : {}).filter(([key]) => !key.startsWith("_"))) {
  // "5" and "05" are one level, the second would quietly win
  // level 0 is everyone, that's what the Member role is for
  if (/^\d{1,6}$/u.test(level) && Number(level) >= 1 && snowflake(role) && !levelRoles.has(Number(level))) {
    levelRoles.set(Number(level), role);
  } else {
    problems.push(`levelRoles.${level}`);
  }
}

// optional XP boosters: { "roles": { "<role id>": 1.5 }, "channels": { "<channel id>": 2 } }. 1 to 5 times.
function boosterMap(value: unknown, key: string): Map<string, number> {
  const out = new Map<string, number>();
  if (value !== undefined && !plainObject(value)) problems.push(`xpBoosters.${key}`);
  for (const [id, times] of Object.entries(plainObject(value) ? value : {}).filter(([key]) => !key.startsWith("_"))) {
    if (snowflake(id) && typeof times === "number" && times >= 1 && times <= 5) {
      out.set(id, times);
    } else {
      problems.push(`xpBoosters.${key}.${id}`);
    }
  }
  return out;
}
const boosters = section("xpBoosters", ["boosting", "roles", "channels"]);
// "boosting": extra xp for everyone boosting the server (discord tracks that itself, no role id needed)
const boosting = boosters.boosting === undefined ? 1 : boosters.boosting;
if (typeof boosting !== "number" || boosting < 1 || boosting > 5) {
  problems.push("xpBoosters.boosting");
}
export const xpBoosters = {
  roles: boosterMap(boosters.roles, "roles"),
  channels: boosterMap(boosters.channels, "channels"),
  boosting: typeof boosting === "number" && boosting >= 1 && boosting <= 5 ? boosting : 1,
};

type Mode = "enforce" | "observe" | "off";
const moderation = section("moderation", ["mode", "doxxMode", "raidJoins"]);
// left out = observe; a typo like "enfroce" must stop the start, not quietly mean observe
function mode(key: string): Mode {
  const value = moderation[key];
  if (value === undefined) {
    return "observe";
  }
  if (value === "enforce" || value === "observe" || value === "off") {
    return value;
  }
  problems.push(`moderation.${key}`);
  return "observe";
}
export const moderationMode: Mode = mode("mode");
export const doxxMode: Mode = mode("doxxMode");
// joins in one minute that start raid mode. a stream shout-out can bring more real people than 8
const joinsOk = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 3 && value <= 100;
if (moderation.raidJoins !== undefined && !joinsOk(moderation.raidJoins)) problems.push("moderation.raidJoins (a whole number from 3 to 100)");
export const raidJoins = joinsOk(moderation.raidJoins) ? moderation.raidJoins : 8;

// mix-ups that start fine and then turn the bot against members
const staffRankKeys = ["owner", "developer", "headAdmin", "admin", "headMod", "srMod", "moderator", "trialMod", "helper", "trialHelper", "builder", "trialBuilder", "staff"] as const;
const staffIds = new Set<string>(staffRankKeys.map((key) => roles[key]));
// the server id is also the @everyone role: as a staff rank it makes every member staff
const everyRole: [string, string][] = [
  ...Object.entries(roles).map(([key, id]): [string, string] => [`roles.${key}`, id]),
  ["roles.weeklyYapper", optionalIds.weeklyYapperRole],
  ...[...levelRoles].map(([level, id]): [string, string] => [`levelRoles.${level}`, id]),
  ...memberDividers.map((id): [string, string] => ["memberDividers", id]),
];
for (const [where, id] of everyRole) {
  if (id && id === guildId) problems.push(`${where} (that's the @everyone role)`);
  const memberRole = !(staffRankKeys as readonly string[]).includes(where.replace("roles.", ""));
  // only staff get the staff divider, so sharing it with the Staff role is fine
  const dividerIsStaff = where === "roles.staffDivider" && id === roles.staff;
  if (id && memberRole && !dividerIsStaff && staffIds.has(id)) problems.push(`${where} (same role as a staff rank: everyone with it would count as staff)`);
}
// a lower rank on an admin's role would make every one of them an admin
const topRanks = ["owner", "developer", "headAdmin", "admin"] as const;
for (const low of staffRankKeys.filter((key) => !(topRanks as readonly string[]).includes(key))) {
  const top = topRanks.find((key) => roles[low] && roles[key] === roles[low]);
  if (top) problems.push(`roles.${low} (same role as roles.${top}: everyone with it would count as ${top})`);
}
// the bot takes level roles and the weekly role away again (lower levels, last week's winner), so they must be roles of their own.
// "level 1 gives Member" would take Member from everyone else
const otherRoles = new Map<string, string>([
  ...Object.entries(roles)
    .filter(([key]) => key !== "jail" && !(staffRankKeys as readonly string[]).includes(key))
    .map(([key, id]): [string, string] => [id, `roles.${key}`]),
  ...memberDividers.map((id): [string, string] => [id, "memberDividers"]),
]);
const rewardSeen = new Map<string, string>();
for (const [where, id] of everyRole.filter(([where]) => where.startsWith("levelRoles.") || where === "roles.weeklyYapper")) {
  if (!id) continue;
  const clash = otherRoles.get(id) ?? rewardSeen.get(id);
  if (clash) problems.push(`${where} (same role as ${clash}: the bot takes this role away again, so it needs a role of its own)`);
  rewardSeen.set(id, where);
}
// the jail role anywhere else would jail people (every member, for a divider)
for (const [where, id] of everyRole) {
  if (id && id === roles.jail && where !== "roles.jail") problems.push(`${where} (same role as Jail)`);
}
if (optionalIds.appealsChannel && optionalIds.appealsChannel === channels.honeypot) problems.push("channels.appeals (same channel as the honeypot)");
// the honeypot jails whoever posts in it, and staff channels hold private logs: neither may share an id with a members' channel
const staffChannelKeys: readonly string[] = ["modLog", "modChat", "teamChat", "recruitingReview", "messageLogs", "memberLogs"];
const staffChannelIds = new Set<string>([...staffChannelKeys.map((key) => channels[key as (typeof channelKeys)[number]]), optionalIds.appealsChannel].filter(Boolean));
// staff welcome posts are fine in a staff channel
const staffOk: readonly string[] = [...staffChannelKeys, "staffChangelog"];
// an off feature's old id does nothing, so it can share a channel with anything
const offKey = (key: (typeof channelKeys)[number]): boolean => channelOwners[key]?.every((feature) => !isOn(feature)) ?? false;
for (const key of channelKeys) {
  const id = channels[key];
  if (!id || key === "honeypot" || offKey(key)) continue;
  if (isOn("honeypot") && id === channels.honeypot) problems.push(`channels.${key} (same channel as the honeypot: everyone who posts there would be jailed)`);
  if (!staffOk.includes(key) && staffChannelIds.has(id)) problems.push(`channels.${key} (same channel as a staff channel: members would see staff logs)`);
}
// the bot clears its own posts in message logs after 30 days, staff logs there would go with them
for (const key of ["modLog", "memberLogs"] as const) {
  if (channels.messageLogs && channels.messageLogs === channels[key] && !offKey("messageLogs") && !offKey(key)) {
    problems.push(`channels.messageLogs (same channel as channels.${key}: the bot deletes its posts there after 30 days, so it needs a channel of its own)`);
  }
}
// the guards skip the jail and ticket channels, and the counting channel removes every other post: each needs its own channel
const ownChannel = { jail: "the guards skip it", tickets: "the guards skip its threads", counting: "the bot removes everything else posted there" } as const;
for (const [key, why] of Object.entries(ownChannel) as [keyof typeof ownChannel, string][]) {
  const id = channels[key];
  const shared = id && !offKey(key) ? channelKeys.filter((other) => other !== key && !offKey(other) && channels[other] === id) : [];
  if (shared.length > 0) problems.push(`channels.${key} (same channel as channels.${shared.join(", channels.")}: ${why}, so it needs a channel of its own)`);
}

// a channel for one of the newer features: not the honeypot (posting jails), not a staff channel (members must see it)
function featureChannel(where: string, value: unknown, needed: boolean): string {
  if (value === undefined || value === "") {
    if (needed) problems.push(`${where} (a channel id, the feature has something to post)`);
    return "";
  }
  if (!snowflake(value)) {
    problems.push(where);
    return "";
  }
  if (isOn("honeypot") && value === channels.honeypot) problems.push(`${where} (same channel as the honeypot)`);
  if (staffChannelIds.has(value)) problems.push(`${where} (same channel as a staff channel: members must see it)`);
  return value;
}
const textOk = (value: unknown, max: number, min = 1): value is string => typeof value === "string" && value.trim().length >= min && value.trim().length <= max;

// role menus: members press a button to take or drop a role. a staff, jail or level role here would hand it to anyone,
// so only roles the bot doesn't use for anything else are allowed (the three ping roles are fine, that's what menus are for)
export interface RoleMenu {
  title: string;
  text: string;
  pickOne: boolean;
  roles: { id: string; label: string; emoji: string }[];
}
export const roleMenus: RoleMenu[] = [];
const menuBlock = isOn("roleMenus") ? section("roleMenus", ["channel", "menus"]) : {};
const pingRoleKeys: readonly string[] = ["polls", "eventPing", "giveawayPing"];
const takenRoles = new Map<string, string>([
  ...everyRole.filter(([where]) => !pingRoleKeys.includes(where.replace("roles.", ""))).map(([where, id]): [string, string] => [id, where]),
  [guildId, "@everyone"],
  ...[...xpBoosters.roles.keys()].map((id): [string, string] => [id, "xpBoosters.roles"]),
]);
const menusRaw = menuBlock.menus ?? [];
if (!Array.isArray(menusRaw) || menusRaw.length > 5) problems.push("roleMenus.menus (a list of up to 5 menus)");
for (const [index, item] of (Array.isArray(menusRaw) ? menusRaw.slice(0, 5) : []).entries()) {
  const where = `roleMenus.menus.${index}`;
  const menu: Record<string, unknown> = plainObject(item) ? item : {};
  if (!plainObject(item)) problems.push(where);
  knownKeys(`${where}.`, menu, ["title", "text", "pickOne", "roles"]);
  if (!textOk(menu.title, 100)) problems.push(`${where}.title (1 to 100 characters)`);
  if (menu.text !== undefined && !textOk(menu.text, 1000, 0)) problems.push(`${where}.text (up to 1000 characters)`);
  if (menu.pickOne !== undefined && typeof menu.pickOne !== "boolean") problems.push(`${where}.pickOne (true or false)`);
  const list = Array.isArray(menu.roles) && menu.roles.length >= 1 && menu.roles.length <= 10 ? menu.roles : [];
  if (list.length === 0) problems.push(`${where}.roles (a list of 1 to 10 roles)`);
  const picked: RoleMenu["roles"] = [];
  for (const [at, entry] of (list as unknown[]).entries()) {
    const { id, label, emoji } = plainObject(entry) ? entry : {};
    const spot = `${where}.roles.${at}`;
    if (!snowflake(id) || !textOk(label, 80)) {
      problems.push(`${spot} (needs an id and a label of 1 to 80 characters)`);
      continue;
    }
    // one emoji, or a server emoji like <:name:123...>; discord refuses the whole card for anything else
    if (emoji !== undefined && emoji !== "" && !(typeof emoji === "string" && (/^\p{RGI_Emoji}$/v.test(emoji) || /^<a?:\w{2,32}:\d{17,20}>$/u.test(emoji)))) {
      problems.push(`${spot}.emoji (one emoji, or a server emoji like <:name:id>)`);
    }
    const clash = takenRoles.get(id);
    if (clash) problems.push(`${spot} (same role as ${clash}: anyone could give it to themselves)`);
    takenRoles.set(id, spot);
    picked.push({ id, label: label.trim(), emoji: typeof emoji === "string" ? emoji : "" });
  }
  roleMenus.push({ title: textOk(menu.title, 100) ? menu.title.trim() : "", text: typeof menu.text === "string" ? menu.text.trim() : "", pickOne: menu.pickOne === true, roles: picked });
}
export const roleMenuChannel = featureChannel("roleMenus.channel", menuBlock.channel, roleMenus.length > 0);

// stream alerts: new videos on youtube channels (UC... ids) and twitch channels going live
const streamBlock = isOn("streams") ? section("streams", ["channel", "pingRole", "youtube", "twitch"]) : {};
function streamList(key: string, ok: (value: string) => boolean, hint: string): string[] {
  const value = streamBlock[key] ?? [];
  if (!Array.isArray(value) || value.length > 20 || !value.every((item) => typeof item === "string" && ok(item))) {
    problems.push(`streams.${key} (up to 20, ${hint})`);
    return [];
  }
  return [...new Set(value as string[])];
}
export const streams = {
  youtube: streamList("youtube", (id) => /^UC[\w-]{22}$/u.test(id), "channel ids that start with UC"),
  twitch: streamList("twitch", (name) => /^\w{3,25}$/u.test(name), "twitch names").map((name) => name.toLowerCase()),
  pingRole: "",
  channel: "",
};
streams.channel = featureChannel("streams.channel", streamBlock.channel, streams.youtube.length + streams.twitch.length > 0);
if (streamBlock.pingRole !== undefined && streamBlock.pingRole !== "") {
  // a member, divider, staff or jail role would ping a big part of the server for every video
  const taken = takenRoles.get(String(streamBlock.pingRole));
  if (!snowflake(streamBlock.pingRole) || streamBlock.pingRole === guildId) problems.push("streams.pingRole (a role id, not @everyone)");
  else if (taken && (taken.startsWith("roles.") || taken === "memberDividers")) problems.push(`streams.pingRole (same role as ${taken}: use a ping role members pick)`);
  else streams.pingRole = streamBlock.pingRole;
}

if (problems.length > 0) {
  throw new Error(`guild.json is missing or has an invalid value for: ${problems.join(", ")}.`);
}
