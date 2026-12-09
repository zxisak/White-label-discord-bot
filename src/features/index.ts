// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { addonProblems } from "../addonCheck.ts";
import { isOn, optionalFeatures, type OptionalFeature } from "../guild.ts";
import type { Feature } from "../types.ts";
import { applicationsFeature } from "./applications.ts";
import { automodFeature } from "./automod.ts";
import { backupFeature } from "./backup.ts";
import { bugReportsFeature } from "./bugReports.ts";
import { channelToolsFeature } from "./channelTools.ts";
import { honeypotFeature } from "./honeypot.ts";
import { staffWatchFeature } from "./staffWatch.ts";
import { cardsFeature } from "./commandsCard.ts";
import { doxxFeature } from "./doxx.ts";
import { forumFeature } from "./forum.ts";
import { forgetFeature } from "./forget.ts";
import { gulagFeature } from "./gulag.ts";
import { invitesFeature } from "./invites.ts";
import { joinFeature } from "./join.ts";
import { messageGuardFeature } from "./messageGuard.ts";
import { modLogFeature } from "./modLog.ts";
import { nameGuardFeature } from "./nameGuard.ts";
import { namelistFeature } from "./namelist.ts";
import { pingFeature } from "./ping.ts";
import { boostFeature } from "./boost.ts";
import { eventPostsFeature } from "./eventPosts.ts";
import { dailyCountFeature } from "./dailyCount.ts";
import { funFeature } from "./fun.ts";
import { giveawaysFeature } from "./giveaways.ts";
import { levelsFeature } from "./levels.ts";
import { pollsFeature } from "./polls.ts";
import { promoFeature } from "./promo.ts";
import { raidFeature } from "./raid.ts";
import { ticketsFeature } from "./tickets.ts";
import { warnFeature } from "./warn.ts";
import { casesFeature } from "./cases.ts";
import { linksFeature } from "./links.ts";
import { remindersFeature } from "./reminders.ts";
import { repliesFeature } from "./replies.ts";
import { roleMenusFeature } from "./roleMenus.ts";
import { streamsFeature } from "./streams.ts";

// every feature is one file in this folder. the optional ones (see optionalFeatures in guild.ts) can be turned off
// with "off" in guild.json; the rest is the core. order matters: the help card comes last, so it sees every card
export const allFeatures = {
  ping: pingFeature,
  backup: backupFeature,
  modLog: modLogFeature,
  join: joinFeature,
  raid: raidFeature,
  gulag: gulagFeature,
  forum: forumFeature,
  applications: applicationsFeature,
  promo: promoFeature,
  levels: levelsFeature,
  boost: boostFeature,
  giveaways: giveawaysFeature,
  eventPosts: eventPostsFeature,
  fun: funFeature,
  dailyCount: dailyCountFeature,
  polls: pollsFeature,
  bugReports: bugReportsFeature,
  tickets: ticketsFeature,
  automod: automodFeature,
  honeypot: honeypotFeature,
  staffWatch: staffWatchFeature,
  messageGuard: messageGuardFeature,
  doxx: doxxFeature,
  nameGuard: nameGuardFeature,
  namelist: namelistFeature,
  warn: warnFeature,
  cases: casesFeature,
  links: linksFeature,
  reminders: remindersFeature,
  replies: repliesFeature,
  roleMenus: roleMenusFeature,
  streams: streamsFeature,
  channelTools: channelToolsFeature,
  forget: forgetFeature,
  invites: invitesFeature,
  cards: cardsFeature,
} satisfies Record<string, Feature>;

const addonDir = new URL("../../addons/", import.meta.url);

/** the owner's own features: every addons/*.ts not starting with _ (ADDONS.md). one that breaks a rule stops the start */
async function loadAddons(): Promise<Feature[]> {
  const files = existsSync(addonDir) ? readdirSync(addonDir).filter((file) => file.endsWith(".ts") && !file.startsWith("_")).sort() : [];
  const loaded: Feature[] = [];
  for (const file of files) {
    const problems = addonProblems(readFileSync(new URL(file, addonDir), "utf8"));
    if (problems.length > 0) throw new Error(`addons/${file} breaks the add-on rules (ADDONS.md):\n- ${problems.join("\n- ")}`);
    const module = (await import(new URL(file, addonDir).href)) as { addon?: Feature };
    if (!module.addon) throw new Error(`addons/${file} has no "export const addon: Feature"`);
    loaded.push(module.addon);
    featureName.set(module.addon, `addons/${file}`);
  }
  return loaded;
}

/** what each feature is called in the start-up log */
export const featureName = new Map<Feature, string>(Object.entries(allFeatures).map(([name, feature]): [Feature, string] => [feature, name]));

/** a second command or button prefix with the same name would quietly take over the first one */
export function nameClashes(list: readonly Feature[]): string[] {
  const seen = new Set<string>();
  const clashes: string[] = [];
  for (const name of list.flatMap((feature) => [
    ...[...(feature.chatCommands ?? []), ...(feature.userCommands ?? [])].map((command) => `command ${command.data.name}`),
    ...(feature.components ?? []).map((handler) => `button prefix ${handler.prefix}`),
  ])) {
    if (seen.has(name)) clashes.push(name);
    seen.add(name);
  }
  return clashes;
}

const optional: readonly string[] = optionalFeatures;
const core = Object.entries(allFeatures)
  .filter(([name]) => !optional.includes(name) || isOn(name as OptionalFeature))
  .map(([, feature]) => feature);
// add-ons go before the help card, which comes last
export const features: Feature[] = [...core.slice(0, -1), ...(await loadAddons()), ...core.slice(-1)];
const clashes = nameClashes(features);
if (clashes.length > 0) throw new Error(`Used twice: ${clashes.join(", ")}. Rename the one in addons/.`);
