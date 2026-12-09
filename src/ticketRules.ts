// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { ComponentType } from "discord.js";

const zeroWidth = String.fromCharCode(0x200b);

interface Picked {
  bot: boolean;
  staff: boolean;
}

/** a staff report must name the staff member it's about, or that person could be added to it */
export function staffReportProblem(isStaffReport: boolean, picked: Picked | null): string | null {
  if (!isStaffReport) return null;
  if (!picked) return "A staff report needs **Who is it about?** filled in with someone other than you, so that person is kept out of it.";
  // a friend picked by mistake would keep the friend out and let the staff member it's really about in
  return picked.bot || !picked.staff ? "**Who is it about?** has to be the staff member you are reporting. To report someone else, pick another topic." : null;
}

/** breaks user, role and everyone mentions so a ticket's own text can't pull anyone into the private thread */
export function noMentions(value: string): string {
  return value.replaceAll("<@", `<@${zeroWidth}`).replace(/@(everyone|here)/gu, `@${zeroWidth}$1`);
}

// the form makes the thread right after saving the row, so a row this young without a thread is still being opened
const creatingMs = 60_000;

export const stillCreating = (threadId: string | null, createdAt: number, now: number): boolean =>
  threadId === null && now - createdAt < creatingMs;

interface Access {
  staff: boolean;
  top: boolean;
}

/** true when a role change drops someone out of a ticket team: lost the Staff role, or lost Owner/Developer */
export const lostTicketAccess = (before: Access, after: Access): boolean =>
  (before.staff && !after.staff) || (before.top && !after.top);

interface ComponentJson {
  type: number;
  content?: string;
  components?: readonly ComponentJson[];
}

/** the text of a components v2 message, it has no content of its own */
export function componentText(components: readonly ComponentJson[]): string[] {
  return components.flatMap((component) =>
    component.type === ComponentType.TextDisplay && component.content ? [component.content] : componentText(component.components ?? []),
  );
}

const dayMs = 86_400_000;
export const quietMs = 7 * dayMs;
export const graceMs = dayMs;
/** how long a closed ticket can be reopened */
export const reopenMs = 7 * dayMs;

interface TicketClock {
  lastMessageAt: number;
  warnedAt: number | null;
  askedAt: number | null;
}

/** what the ticket timer does now: a close request runs out after a day, a quiet week gets a warning, one more day closes */
export function ticketStep(clock: TicketClock, now: number): "warn" | "close-quiet" | "close-asked" | null {
  if (clock.askedAt !== null && now - clock.askedAt >= graceMs) {
    return "close-asked";
  }
  // a message after the warning cancels it, the next quiet week warns again
  if (clock.warnedAt !== null && clock.warnedAt >= clock.lastMessageAt) {
    return now - clock.warnedAt >= graceMs ? "close-quiet" : null;
  }
  return now - clock.lastMessageAt >= quietMs ? "warn" : null;
}

/** the ticket owner writing after a close request counts as keep open */
export const askAnswered = (askedAt: number | null, ownerMessageAt: number): boolean => askedAt !== null && ownerMessageAt > askedAt;

interface ThreadPerson {
  id: string;
  bot: boolean;
  onTicketTeam: boolean;
  jailed: boolean;
}

/** who has to leave an open ticket thread: people the bot added as its team who aren't on it any more. the opener, bots,
 * jailed staff (they get their roles back) and anyone staff added by hand stay */
export const ticketStrays = (people: readonly ThreadPerson[], openerId: string, addedByBot: ReadonlySet<string>): string[] =>
  people
    .filter((person) => person.id !== openerId && !person.bot && !person.onTicketTeam && !person.jailed && addedByBot.has(person.id))
    .map((person) => person.id);
