// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
/**
 * how setup looks at and changes the discord server, with the bot's own token (never printed)
 *   node tools/discord.ts servers        the servers the bot is in, with their ids
 *   node tools/discord.ts layout [id]    roles and channels: ids, types, permissions, forum tags. no members, no messages
 * for changes write a small script that imports { api } from this file, see AGENTS.md "Talking to Discord".
 * BOT_DRY_RUN=1 prints every change (method, path, body) instead of sending it, the "show" step before "do"
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { PermissionsBitField } from "discord.js";
import { readToken } from "../src/login.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// read when needed, so importing this file (tests) works without a token
const token = (): string => readToken(root);

// the only reads setup needs. everything else (messages, member lists, bans, audit log, poll voters, event users,
// private threads) is refused: setup never reads members' data. one member = only the bot itself
const allowedReads: readonly RegExp[] = [
  /^\/users\/@me(?:\/guilds)?$/u,
  /^\/guilds\/\d+(?:\/(?:roles|channels|auto-moderation\/rules|scheduled-events|onboarding|welcome-screen))?$/u,
  /^\/guilds\/\d+\/auto-moderation\/rules\/\d+$/u,
  /^\/channels\/\d+$/u,
  /^\/applications\/(?:@me|\d+(?:\/guilds\/\d+)?\/commands)$/u,
];

/** the route without query or trailing slash. null when it can't be trusted (a # part, dots, odd characters) */
export function route(path: string): string | null {
  if (!path.startsWith("/") || /[#\\]|\/\.\.?(?:\/|$)|%2e|%2f/iu.test(path)) return null;
  return (path.split("?")[0] ?? "").replace(/\/+$/u, "") || null;
}

/** false for reads setup doesn't need (AGENTS.md, rules). botId: the bot's own member entry may be read */
export function readAllowed(method: string, path: string, botId = ""): boolean {
  if (method.toUpperCase() !== "GET") return true;
  const r = route(path);
  if (r === null) return false;
  return allowedReads.some((pattern) => pattern.test(r)) || (/^\d+$/u.test(botId) && r.endsWith(`/members/${botId}`) && /^\/guilds\/\d+\/members\/\d+$/u.test(r));
}

// a message sent while setting up must not ping the whole server unless the body says so
const messageRoute = /^\/(?:channels\/\d+\/messages(?:\/\d+)?|webhooks\/\d+\/[^/]+(?:\/messages\/\d+)?)$/u;
// a forum post's first message sits inside the body
const threadRoute = /^\/channels\/\d+\/threads$/u;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const quiet = (message: Record<string, unknown>) => ("allowed_mentions" in message ? message : { ...message, allowed_mentions: { parse: [] } });
export function withSafeMentions(method: string, path: string, body: unknown): unknown {
  const r = route(path);
  if (!r || !["POST", "PATCH"].includes(method.toUpperCase()) || !isObject(body)) return body;
  if (messageRoute.test(r)) return quiet(body);
  if (threadRoute.test(r) && isObject(body.message)) return { ...body, message: quiet(body.message) };
  return body;
}

let botIdCache = "";
async function botId(): Promise<string> {
  if (!botIdCache) botIdCache = (await send<{ id: string }>("GET", "/users/@me")).id;
  return botIdCache;
}

/** one discord api call. reason shows in the server's audit log, so the owner can see what the setup changed */
export async function api<T = unknown>(method: string, path: string, body?: unknown, reason?: string): Promise<T> {
  if (route(path) === null) throw new Error(`path must start with / and have no #, .. or backslashes: ${path}`);
  const isMember = /^\/guilds\/\d+\/members\/\d+$/u.test(route(path) ?? "");
  if (!readAllowed(method, path, isMember ? await botId() : "")) {
    throw new Error(`${method} ${path}: setup only reads the server's layout, never members' messages, lists or other data.`);
  }
  const safeBody = withSafeMentions(method, path, body);
  if (process.env.BOT_DRY_RUN === "1" && method.toUpperCase() !== "GET") {
    console.log(`DRY RUN, not sent: ${method.toUpperCase()} ${path}${reason ? `  (audit log: ${reason})` : ""}`);
    if (safeBody !== undefined) console.log(JSON.stringify(safeBody, null, 2));
    return null as T;
  }
  const result = await send<T>(method, path, safeBody, reason);
  return method.toUpperCase() === "GET" ? refusePrivateThread(path, result) : result;
}

/** a channel id can be a private thread (a ticket): its name and owner are members' data */
export function refusePrivateThread<T>(path: string, result: T): T {
  if (/^\/channels\/\d+$/u.test(route(path) ?? "") && (result as { type?: unknown } | null)?.type === 12) {
    throw new Error(`GET ${path}: that's a private thread, setup doesn't read those.`);
  }
  return result;
}

async function send<T>(method: string, path: string, body?: unknown, reason?: string): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    // discord asks every client for a DiscordBot user agent
    const headers: Record<string, string> = { Authorization: `Bot ${token()}`, "User-Agent": "DiscordBot (https://discord.com/developers/docs, 1.0)" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (reason) headers["X-Audit-Log-Reason"] = encodeURIComponent(reason);
    const res = await fetch(`https://discord.com/api/v10${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    // rate limited: discord says how long to wait
    if (res.status === 429 && attempt < 3) {
      // the header, not the body: a cloudflare 429 is html
      await sleep(Math.ceil(Number(res.headers.get("retry-after") ?? 1) * 1000));
      continue;
    }
    // 403 is nearly always role order or a missing bot permission, not a broken script
    const hint = res.status === 403 ? " (the bot lacks a permission here, or the role or member sits at or above the bot's role)" : "";
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}${hint}`);
    return (res.status === 204 ? null : await res.json()) as T;
  }
}

export interface Role { id: string; name: string; position: number; managed: boolean }
export interface Overwrite { id: string; type: number; allow: string; deny: string }
export interface Channel {
  id: string;
  name: string;
  type: number;
  position: number;
  parent_id: string | null;
  permission_overwrites?: Overwrite[];
  available_tags?: { name: string }[];
}

const types: Record<number, string> = { 0: "text", 2: "voice", 4: "category", 5: "announcement", 13: "stage", 15: "forum", 16: "media" };
const perms = (bits: string): string => new PermissionsBitField(BigInt(bits)).toArray().join(",");

/** the layout as plain lines anyone can read. botTop = position of the bot's highest role */
export function formatLayout(roles: Role[], channels: Channel[], botTop: number): string {
  const roleName = new Map(roles.map((role) => [role.id, role.name]));
  const out = ["ROLES (top first)"];
  for (const role of [...roles].sort((a, b) => b.position - a.position)) {
    const note = role.managed ? " (bot or integration)" : role.position >= botTop && role.name !== "@everyone" ? " (at or above the bot: it can't give or take this)" : "";
    out.push(`  ${role.id}  ${role.name}${note}`);
  }
  out.push("CHANNELS");
  const categories = channels.filter((c) => c.type === 4).sort((a, b) => a.position - b.position);
  for (const category of [{ id: null, name: "(no category)" }, ...categories]) {
    const inside = channels.filter((c) => c.type !== 4 && c.parent_id === category.id).sort((a, b) => a.position - b.position);
    if (category.id === null && inside.length === 0) continue;
    out.push(`  [${category.name}]${category.id ? `  ${category.id}` : ""}`);
    for (const c of inside) {
      const tags = c.available_tags?.length ? `  tags: ${c.available_tags.map((t) => t.name).join(", ")}` : "";
      out.push(`    ${c.id}  ${types[c.type] ?? `type ${c.type}`}  ${c.name}${tags}`);
      for (const o of c.permission_overwrites ?? []) {
        // setup shows no members, so a member's own overwrite stays nameless
        const who = o.type === 0 ? (roleName.get(o.id) ?? o.id) : "one member";
        const parts = [o.allow !== "0" ? `allow ${perms(o.allow)}` : "", o.deny !== "0" ? `deny ${perms(o.deny)}` : ""].filter(Boolean);
        out.push(`        ${who}: ${parts.join("; ")}`);
      }
    }
  }
  return out.join("\n");
}

function guildIdFromFile(): string {
  // a test copy reads its own file, the same as the bot
  const file = process.env.BOT_GUILD_FILE || resolve(root, "guild.json");
  if (!existsSync(file)) return "";
  const id = (JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, "")) as { guildId?: unknown }).guildId;
  return typeof id === "string" && /^\d{17,20}$/u.test(id) ? id : "";
}

if (import.meta.main) {
  const [command, arg] = process.argv.slice(2);
  if (command === "servers") {
    for (const guild of await api<{ id: string; name: string }[]>("GET", "/users/@me/guilds")) console.log(`${guild.id}  ${guild.name}`);
  } else if (command === "layout") {
    const guildId = arg ?? guildIdFromFile();
    if (!/^\d{17,20}$/u.test(guildId)) throw new Error("Which server? node tools/discord.ts layout <server id> (see: node tools/discord.ts servers)");
    const me = await api<{ id: string }>("GET", "/users/@me");
    const [roles, channels, member] = await Promise.all([
      api<Role[]>("GET", `/guilds/${guildId}/roles`),
      api<Channel[]>("GET", `/guilds/${guildId}/channels`),
      api<{ roles: string[] }>("GET", `/guilds/${guildId}/members/${me.id}`),
    ]);
    const botTop = Math.max(0, ...roles.filter((role) => member.roles.includes(role.id)).map((role) => role.position));
    console.log(formatLayout(roles, channels, botTop));
  } else {
    console.log("Use: node tools/discord.ts servers | layout [server id]");
  }
}
