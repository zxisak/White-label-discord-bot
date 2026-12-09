// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Events,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  RESTJSONErrorCodes,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThreadAutoArchiveDuration,
  UserSelectMenuBuilder,
  type BaseMessageOptions,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
  type ModalSubmitInteraction,
  type ThreadChannel,
} from "discord.js";
import { accents, card, cardFlags, cardText, divider, text, timestamp, truncate } from "../cards.ts";
import { config } from "../config.ts";
import { theme } from "../theme.ts";
import { all, changes, getValue, one, run, setValue } from "../db.ts";
import { gulagRecord } from "../gulagStore.ts";
import { fetchOrGone } from "./gulag.ts";
import { membersLoaded } from "./join.ts";
import { isRaidMember } from "../raidGuard.ts";
import { brief, every, listen } from "../events.ts";
import { channels, isOn, rankNames, roles } from "../guild.ts";
import { assetFile, headerGallery, registerCard, type ManagedCard } from "../managedCards.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isAdmin, isOwner, onTeam, staffRanks } from "../permissions.ts";
import { maskText } from "../pii.ts";
import { timeSpan } from "../duration.ts";
import { askAnswered, componentText, graceMs, lostTicketAccess, noMentions, quietMs, reopenMs, staffReportProblem, stillCreating, ticketStep, ticketStrays } from "../ticketRules.ts";
import { transcriptHtml, transcriptText, type TranscriptLine } from "../transcript.ts";
import { UserError, type Feature } from "../types.ts";

// the timers keep their state in the row, so a restart picks them up where they were
// accused_id: the staff member a complaint is about, never added to it. shown: the number members and staff see
for (const [column, type] of [["last_message_at", "INTEGER"], ["quiet_warned_at", "INTEGER"], ["close_asked_at", "INTEGER"], ["reopened_at", "INTEGER"], ["accused_id", "TEXT"], ["shown", "INTEGER"]] as const) {
  if (!one("SELECT 1 FROM pragma_table_info('tickets') WHERE name = ?", column)) {
    run(`ALTER TABLE tickets ADD COLUMN ${column} ${type}`);
  }
}

// staff complaints are private: only Owner and Developer are added, and staff-logs gets no details.
const PRIVATE_KIND = "staff";
const isTop = (member: GuildMember): boolean =>
  isOwner(member) || member.roles.cache.has(roles.owner) || member.roles.cache.has(roles.developer);

// AGENT-ASK(ticket-topics)
// Ask: what do members open tickets for (up to 6)? A shop needs "Order problem", a school "Question about a grade".
//   Is one of them private, seen only by the top ranks (complaints about staff)?
// Then: edit the labels below and the "What tickets are for" list on the tickets card to match. Keep the keys staff
//   (the private one) and other (the fallback), rename or drop the rest. "prize" only shows with giveaways on, and
//   the giveaway win text names it.
const kinds = {
  report: "Report a member",
  question: "Question for staff",
  appeal: "Appeal a warning",
  staff: "Report a staff member",
  prize: "Claim a giveaway prize",
  other: "Something else",
} as const;
/** the giveaway prize topic's label, if the owner kept it */
export const prizeTopic: string | undefined = (kinds as Partial<Record<string, string>>).prize;

type Kind = keyof typeof kinds;

interface Ticket {
  id: number;
  user_id: string;
  thread_id: string | null;
  kind: Kind;
  subject: string;
  status: string;
  created_at: number;
  claimed_by: string | null;
  closed_at: number | null;
  closed_by: string | null;
  last_message_at: number | null;
  quiet_warned_at: number | null;
  close_asked_at: number | null;
  reopened_at: number | null;
  accused_id: string | null;
  shown: number | null;
}

// staff complaints count on their own: a gap in the normal numbers would tell staff a complaint came in, and when
const shown = (ticket: Pick<Ticket, "id" | "shown">): number => ticket.shown ?? ticket.id;
export function nextShown(kind: string): { key: string; next: number } {
  const key = kind === PRIVATE_KIND ? "tickets.shown.staff" : "tickets.shown.member";
  // older databases numbered everything by id, so the normal count carries on from there
  const last = getValue(key) ?? (kind === PRIVATE_KIND ? "0" : String(one<{ last: number | null }>("SELECT MAX(id) AS last FROM tickets")?.last ?? 0));
  return { key, next: Number(last) + 1 };
}

// the team for a ticket: owner and developer for staff complaints (minus the one its about), the whole staff team otherwise
const canHandle = (ticket: Pick<Ticket, "kind" | "accused_id">, member: GuildMember): boolean =>
  ticket.kind === PRIVATE_KIND ? isTop(member) && member.id !== ticket.accused_id : onTeam(member);

function ticketButtons(id: number, claimedBy?: string): ActionRowBuilder<ButtonBuilder> {
  const claim = claimedBy
    ? [
        new ButtonBuilder().setCustomId(`ticket-claimed:${id}`).setStyle(ButtonStyle.Success).setLabel(truncate(`Claimed by ${claimedBy}`, 80)).setDisabled(true),
        new ButtonBuilder().setCustomId(`ticket-unclaim:${id}`).setStyle(ButtonStyle.Secondary).setLabel("Unclaim"),
      ]
    : [new ButtonBuilder().setCustomId(`ticket-claim:${id}`).setStyle(ButtonStyle.Primary).setLabel("Claim")];
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...claim,
    new ButtonBuilder().setCustomId(`ticket-ask:${id}`).setStyle(ButtonStyle.Secondary).setLabel("Ask to close"),
    new ButtonBuilder().setCustomId(`ticket-close:${id}`).setStyle(ButtonStyle.Secondary).setLabel("Close ticket"),
  );
}

const reopenRow = (id: number): ActionRowBuilder<ButtonBuilder> =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`ticket-reopen:${id}`).setStyle(ButtonStyle.Secondary).setLabel("Reopen"),
  );

// a server without a developer must not promise members one
const topRanks = rankNames.developer ? `the ${rankNames.owner} and the ${rankNames.developer}` : `the ${rankNames.owner}`;

export const ticketsCard: ManagedCard = {
  key: "tickets",
  channelId: channels.tickets,
  async render() {
    const header = assetFile("header_tickets.png");
    const container = card(theme.color);
    if (header) {
      container.addMediaGalleryComponents(headerGallery(header, `${theme.serverName} tickets`));
    }
    container
      .addTextDisplayComponents(
        text(
          "## Talk to staff in private\n" +
            "Press **Open a ticket** and fill in the form.\n" +
            "Only you and staff can see your ticket.\n" +
            "Staff answer inside your ticket.",
        ),
      )
      .addSeparatorComponents(divider(true))
      .addTextDisplayComponents(
        text(
          "## 🎫┃What tickets are for\n" +
            "- **Report a member**: rule breaks, scams, harassment. Add screenshots in the thread\n" +
            "- **Question for staff**: anything you do not want to ask in public\n" +
            "- **Appeal a warning**: tell us why a warning should be taken back\n" +
            `- **Report a staff member**: private, it goes only to ${topRanks}, never to the person you name in the form\n` +
            "- **Something else**: partnerships, ideas, private matters\n\n" +
            `General questions go in <#${channels.help}>.${isOn("bugReports") ? "\nFound a bug? Press **Report a bug**." : ""}`,
        ),
      )
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text("-# One open ticket at a time. Press **Close ticket** when you are done."),
      );
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("ticket-open").setStyle(ButtonStyle.Primary).setLabel("Open a ticket"),
      ...(isOn("bugReports") ? [new ButtonBuilder().setCustomId("bug").setStyle(ButtonStyle.Secondary).setLabel("Report a bug")] : []),
    );
    return { components: [container, buttons], files: header ? [header] : [] };
  },
};

async function openTicketOf(client: Client, userId: string): Promise<Ticket | null> {
  const ticket = one<Ticket>("SELECT * FROM tickets WHERE user_id = ? AND status = 'open'", userId);
  if (!ticket) {
    return null;
  }
  if (ticket.thread_id) {
    // only a deleted thread ends it: archived just means a quiet week and a new message opens it again
    const gone = await client.channels.fetch(ticket.thread_id).then(
      () => false,
      (error: { code?: number }) => error.code === RESTJSONErrorCodes.UnknownChannel,
    );
    if (!gone) {
      return ticket;
    }
  } else if (stillCreating(ticket.thread_id, ticket.created_at, Date.now())) {
    return ticket;
  }
  run("UPDATE tickets SET status = 'closed', closed_at = ? WHERE id = ?", Date.now(), ticket.id);
  return null;
}

export function ticketForm(): ModalBuilder {
  const select = new StringSelectMenuBuilder()
    .setCustomId("kind")
    .setPlaceholder("What is it about?")
    .addOptions(Object.entries(kinds).filter(([value]) => value !== "prize" || isOn("giveaways")).map(([value, label]) => ({ value, label })));
  return new ModalBuilder()
    .setCustomId("ticket-form")
    .setTitle("Open a ticket")
    .addLabelComponents(
      new LabelBuilder().setLabel("Topic").setStringSelectMenuComponent(select),
      new LabelBuilder()
        .setLabel("Subject")
        .setTextInputComponent(
          new TextInputBuilder().setCustomId("subject").setStyle(TextInputStyle.Short).setMaxLength(80).setRequired(true),
        ),
      // only used for a staff complaint: that person is kept out of it
      new LabelBuilder()
        .setLabel("Who is it about? (needed for staff reports)")
        .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId("about").setRequired(false).setMaxValues(1)),
      new LabelBuilder()
        .setLabel("Details")
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId("details")
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(1500)
            .setRequired(true)
            .setPlaceholder("Who, what, when. Screenshots can follow in the thread."),
        ),
    );
}

const uploadLimit = 9_000_000;

async function transcript(thread: ThreadChannel, ticketNumber: number): Promise<AttachmentBuilder[]> {
  // discord gives 100 messages per request: page back from the newest, a ticket past 2000 loses its oldest ones
  const collected: Message[] = [];
  let before: string | undefined;
  while (collected.length < 2000) {
    const page = await thread.messages.fetch({ limit: 100, before });
    collected.push(...page.values());
    if (page.size < 100) {
      break;
    }
    before = page.last()?.id;
  }
  const lines: TranscriptLine[] = collected.reverse().map((message) => ({
    author: message.author.tag,
    at: message.createdTimestamp,
    // the opening card is components v2 with no content, its subject and details sit in the card
    // staff-logs get the same masked personal info as every other log
    text: maskText([message.content, ...componentText(message.components.map((component) => component.toJSON()))].filter(Boolean).join("\n")),
    files: [...message.attachments.values()].map((file) => ({ name: maskText(file.name), url: file.url })),
  }));
  const plain = Buffer.from(transcriptText(lines), "utf8");
  const page = Buffer.from(transcriptHtml(`Ticket ${ticketNumber}`, lines), "utf8");
  const name = `ticket_${thread.id}`;
  // a bot can upload about 10 MB per message, past that the send fails and takes the close log with it.
  // then the html goes and the text keeps its newest part
  if (plain.length + page.length > uploadLimit) {
    let start = Math.max(0, plain.length - uploadLimit);
    // never start halfway through a character
    while ((plain[start] ?? 0) >> 6 === 0b10) start += 1;
    return [new AttachmentBuilder(plain.subarray(start), { name: `${name}.txt` })];
  }
  return [new AttachmentBuilder(plain, { name: `${name}.txt` }), new AttachmentBuilder(page, { name: `${name}.html` })];
}

/**
 * the one way a ticket closes: the close button, a close request, the quiet timer and the owner leaving all end here.
 * closer is null when the bot closes it on its own, why then says what happened.
 */
async function closeTicket(
  client: Client,
  ticket: Ticket,
  thread: ThreadChannel,
  closer: GuildMember | null,
  why: string,
  announce: (message: BaseMessageOptions) => Promise<unknown>,
): Promise<boolean> {
  // saved before the first await, so a double click or the timer racing a button can't close twice
  if (changes("UPDATE tickets SET status = 'closed', closed_by = ?, closed_at = ? WHERE id = ? AND status = 'open'", closer?.id ?? null, Date.now(), ticket.id) === 0) {
    return false;
  }
  // a staff complaint's audit log reason must not show who closed it or why
  const reason = ticket.kind === PRIVATE_KIND ? `Ticket ${shown(ticket)} closed` : closer ? `Ticket closed by ${closer.user.tag}` : `Ticket closed: ${why}`;
  // a failed message must not leave a closed ticket unlocked
  await announce({
    content: `${closer ? `Ticket closed by <@${closer.id}>` : `Ticket closed: ${why}`}. Still need help? Press **Reopen** within ${timeSpan(reopenMs)} or open a new ticket in <#${channels.tickets}>.`,
    components: [reopenRow(ticket.id)],
    allowedMentions: { parse: [] },
  }).catch((error: unknown) => console.error("Ticket close message failed", brief(error)));
  // lock first: a failed transcript or log must not leave a closed ticket open for good
  // a failed lock (missing permission) must not lose the log and transcript either
  // a reopen pressed while this runs wins: it must not end up open in the db but locked in discord
  const stillClosed = () => one<{ status: string }>("SELECT status FROM tickets WHERE id = ?", ticket.id)?.status === "closed";
  if (stillClosed()) {
    await thread.setLocked(true, reason).catch((error: unknown) => console.error("Ticket lock failed", brief(error)));
  }
  if (stillClosed()) {
    await thread.setArchived(true, reason).catch((error: unknown) => console.error("Ticket archive failed", brief(error)));
  }
  const closedLine = closer ? `Closed by: ${userLine(closer.id, closer.user.tag)}` : `Closed: ${why}`;
  // no log card at all: even its time can point the reported staff member at who reported them
  if (ticket.kind === PRIVATE_KIND) {
    return true;
  }
  // a transcript that can't be read must not cost the close log
  const files = await transcript(thread, shown(ticket)).catch((error: unknown) => {
    console.error("Ticket transcript failed", brief(error));
    return [];
  });
  await modLog(
    client,
    accents.grey,
    `Ticket ${shown(ticket)} closed`,
    `Member: ${userLine(ticket.user_id)}\nSubject: ${truncate(cardText(maskText(ticket.subject)), 200)}\n${closedLine}\n${files.length ? "Transcript attached" : "No transcript, the thread could not be read"}`,
    files,
  );
  return true;
}

/** the ticket's thread, or null when it was deleted (the row is closed then, nothing is left to post in) */
async function ticketThread(client: Client, ticket: Ticket): Promise<ThreadChannel | null> {
  const channel = await client.channels.fetch(ticket.thread_id ?? "").catch((error: { code?: number }) => {
    if (error.code === RESTJSONErrorCodes.UnknownChannel) {
      run("UPDATE tickets SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'open'", Date.now(), ticket.id);
      return null;
    }
    throw error;
  });
  return channel?.isThread() ? channel : null;
}

const noteMessage = (ticketId: number, at: number): void => {
  run("UPDATE tickets SET last_message_at = MAX(COALESCE(last_message_at, 0), ?) WHERE id = ?", at, ticketId);
};

const clockOf = (ticket: Ticket) => ({
  lastMessageAt: ticket.last_message_at ?? ticket.created_at,
  warnedAt: ticket.quiet_warned_at,
  askedAt: ticket.close_asked_at,
});

const autoReasons = {
  left: "the member who opened it left the server",
  "close-asked": `no answer to the close request in ${timeSpan(graceMs)}`,
  "close-quiet": `no messages for ${timeSpan(quietMs + graceMs)}`,
} as const;

async function checkTicket(client: Client, guild: Guild, ticket: Ticket): Promise<void> {
  // staff complaints never close on a leave: the close lining up with "member left" would show who reported
  const left =
    ticket.kind !== PRIVATE_KIND &&
    !guild.members.cache.has(ticket.user_id) &&
    (await guild.members.fetch(ticket.user_id).then(
      () => false,
      (error: { code?: number }) => error.code === RESTJSONErrorCodes.UnknownMember,
    ));
  // taken before the fetch below: a message sent while the warning goes out is newer and cancels it
  const now = Date.now();
  let step: keyof typeof autoReasons | "warn" | null = left ? "left" : ticketStep(clockOf(ticket), now);
  if (!step) {
    return;
  }
  const thread = await ticketThread(client, ticket);
  if (!thread) {
    return;
  }
  if (step !== "left") {
    // the bot may have been offline when someone wrote
    const recent = (await thread.messages.fetch({ limit: 25 })).filter((message) => !message.author.bot && !message.system);
    noteMessage(ticket.id, Math.max(0, ...recent.map((message) => message.createdTimestamp)));
    const ownerAt = Math.max(0, ...recent.filter((message) => message.author.id === ticket.user_id).map((message) => message.createdTimestamp));
    if (askAnswered(ticket.close_asked_at, ownerAt)) {
      run("UPDATE tickets SET close_asked_at = NULL WHERE id = ?", ticket.id);
    }
    const fresh = one<Ticket>("SELECT * FROM tickets WHERE id = ? AND status = 'open'", ticket.id);
    step = fresh ? ticketStep(clockOf(fresh), now) : null;
  }
  if (step === "warn") {
    await thread.send({ content: `This ticket closes in ${timeSpan(graceMs)} unless someone writes.`, allowedMentions: { parse: [] } });
    run("UPDATE tickets SET quiet_warned_at = ? WHERE id = ? AND status = 'open'", now, ticket.id);
  } else if (step) {
    await closeTicket(client, ticket, thread, null, autoReasons[step], (message) => thread.send(message));
  }
}

// a role change while the bot was off never reaches the listener at the bottom
async function removeStrays(client: Client, ticket: Ticket): Promise<void> {
  const thread = await ticketThread(client, ticket);
  if (!thread) {
    return;
  }
  const people = [];
  let after: string | undefined;
  for (;;) {
    const page = await thread.members.fetch({ withMember: true, limit: 100, after });
    for (const entry of page.values()) {
      // no guild member: they left the server, discord already took them out
      const member = entry.guildMember;
      if (member) {
        people.push({ id: member.id, bot: member.user.bot, onTicketTeam: canHandle(ticket, member), jailed: gulagRecord(member.id) !== undefined });
      }
    }
    if (page.size < 100) {
      break;
    }
    after = page.lastKey();
  }
  const strays = ticketStrays(people, ticket.user_id, addedByBot(thread.id));
  const inThread = new Set(people.map((person) => person.id));
  const left = new Set([...addedByBot(thread.id)].filter((id) => !inThread.has(id)));
  if (left.size > 0) dropFromTeam(thread.id, left);
  if (strays.length === 0) {
    return;
  }
  // discord refuses to remove members from an archived thread
  const archived = thread.archived === true;
  if (archived) {
    await thread.setArchived(false, "Removing ex-staff from a ticket");
  }
  try {
    for (const id of strays) {
      await thread.members.remove(id);
    }
    dropFromTeam(thread.id, new Set(strays));
  } finally {
    if (archived) {
      await thread.setArchived(true, "Removing ex-staff from a ticket");
    }
  }
}

let strayCheckDone = false;

async function ticketTimers(client: Client): Promise<void> {
  const guild = await client.guilds.fetch(config.guildId);
  if (!strayCheckDone) {
    // lists of threads that are gone (deleted, or the ticket was /forget-ed) are never needed again
    run("DELETE FROM kv WHERE key LIKE 'ticket-team:%' AND substr(key, 13) NOT IN (SELECT thread_id FROM tickets WHERE thread_id IS NOT NULL)");
    for (const ticket of all<Ticket>("SELECT * FROM tickets WHERE status = 'open' AND thread_id IS NOT NULL")) {
      await removeStrays(client, ticket).catch((error: unknown) => console.error(`Ticket ${ticket.id} member check failed`, brief(error)));
    }
    // closed threads stay readable to whoever is in them: someone demoted while the bot was off must leave those too.
    // only threads whose bot-added team holds someone off the team now are opened
    const people = new Map<string, GuildMember | null>();
    for (const ticket of all<Ticket>("SELECT * FROM tickets WHERE status = 'closed' AND thread_id IS NOT NULL")) {
      const team = [...addedByBot(ticket.thread_id ?? "")];
      for (const id of team.filter((id) => !people.has(id))) {
        people.set(id, guild.members.cache.get(id) ?? (await guild.members.fetch(id).catch(() => null)));
      }
      const gone = team.some((id) => {
        const person = people.get(id);
        return person && !canHandle(ticket, person) && !gulagRecord(id);
      });
      if (gone) await removeStrays(client, ticket).catch((error: unknown) => console.error(`Ticket ${ticket.id} member check failed`, brief(error)));
    }
    strayCheckDone = true;
  }
  for (const ticket of all<Ticket>("SELECT * FROM tickets WHERE status = 'open' AND thread_id IS NOT NULL")) {
    // one broken ticket must not stop the rest
    await checkTicket(client, guild, ticket).catch((error: unknown) => console.error(`Ticket ${ticket.id} timer failed`, brief(error)));
  }
  // a close whose lock failed (missing permission, discord down) must not stay writable, so try again for a week
  for (const ticket of all<Ticket>("SELECT * FROM tickets WHERE status = 'closed' AND thread_id IS NOT NULL AND closed_at > ?", Date.now() - 7 * 86_400_000)) {
    const thread = await client.channels.fetch(ticket.thread_id ?? "").catch(() => null);
    // read again after the fetch: a reopen pressed meanwhile wins
    const stillClosed = one<{ status: string }>("SELECT status FROM tickets WHERE id = ?", ticket.id)?.status === "closed";
    if (thread?.isThread() && !thread.locked && stillClosed) {
      const reason = ticket.kind === PRIVATE_KIND ? `Ticket ${shown(ticket)} closed` : "Ticket closed";
      // discord refuses most edits of an archived thread, so it's opened for a moment first
      try {
        if (thread.archived) {
          await thread.setArchived(false, reason);
        }
        await thread.edit({ locked: true, archived: true, reason });
      } catch (error) {
        console.error(`Ticket ${ticket.id} relock failed`, brief(error));
        // the lock didn't take: at least don't leave it open
        await thread.setArchived(true, reason).catch(() => undefined);
      }
    }
  }
}

/** the person picked in the form's "about" field, never the reporter. a form opened before an update has no such field */
async function pickedUser(interaction: ModalSubmitInteraction, reporter: GuildMember): Promise<{ id: string; bot: boolean; staff: boolean } | null> {
  let user;
  try {
    user = interaction.fields.getSelectedUsers("about")?.first();
  } catch {
    return null;
  }
  if (!user || user.id === reporter.id) {
    return null;
  }
  const picked = await reporter.guild.members.fetch(user.id).catch(() => null);
  // jail takes the staff roles for a while, the saved ones still count
  const saved = JSON.parse(gulagRecord(user.id)?.roles ?? "[]") as string[];
  const staff = (picked !== null && onTeam(picked)) || saved.some((role) => role === roles.staff || staffRanks.includes(role));
  return { id: user.id, bot: user.bot, staff };
}

// a claimer who left or lost the team can't answer any more, so the rest of the team may take the ticket over
async function claimerGone(guild: Guild, ticket: Ticket, claimerId: string): Promise<boolean> {
  const claimer = await fetchOrGone(guild, claimerId);
  // jailed staff get their roles back on release, so their claim stays
  return !claimer || (!canHandle(ticket, claimer) && !gulagRecord(claimerId));
}

// a member who left and came back is no longer in their private thread, so put them back before pointing at it
async function rejoin(client: Client, threadId: string, userId: string): Promise<void> {
  const thread = await client.channels.fetch(threadId).catch(() => null);
  if (!thread?.isThread()) {
    return;
  }
  // discord can't add members to an archived thread, and an open ticket only archives after a quiet week
  if (thread.archived) {
    await thread.setArchived(false, "Member back for their ticket").catch(() => undefined);
  }
  await thread.members.add(userId).catch(() => undefined);
}

// who the bot put in a ticket as its team, so the start-up sweep never takes out someone staff added by hand
const teamKey = (threadId: string) => `ticket-team:${threadId}`;
const addedByBot = (threadId: string) => new Set<string>(JSON.parse(getValue(teamKey(threadId)) ?? "[]") as string[]);
// someone out of the thread is off the list too, or every start would open that old thread again for nothing
const dropFromTeam = (threadId: string, gone: ReadonlySet<string>) =>
  setValue(teamKey(threadId), JSON.stringify([...addedByBot(threadId)].filter((id) => !gone.has(id))));

/** adds the ticket's team (normal tickets: the whole staff team, staff complaints: only owner and developer),
 * returns how many people on it are in the thread now */
async function addTeam(thread: ThreadChannel, ticket: Pick<Ticket, "kind" | "accused_id">, owner: { id: string; guild: Guild }): Promise<number> {
  // one list call instead of one add per person already in it (a reopen has most of them)
  const inThread = await thread.members.fetch().catch(() => null);
  // right after a start the cache can still be empty, then a staff complaint would get nobody
  if (!membersLoaded()) await owner.guild.members.fetch().catch(() => undefined);
  const team = [...owner.guild.members.cache.values()].filter(
    (m) => !m.user.bot && m.id !== owner.id && !inThread?.has(m.id) && canHandle(ticket, m),
  );
  const added = addedByBot(thread.id);
  let failed = 0;
  for (const m of team) {
    await thread.members.add(m.id).then(() => added.add(m.id), () => (failed += 1));
  }
  setValue(teamKey(thread.id), JSON.stringify([...added]));
  const already = [...(inThread?.values() ?? [])].filter((entry) => entry.guildMember && !entry.guildMember.user.bot && entry.id !== owner.id && canHandle(ticket, entry.guildMember)).length;
  return already + team.length - failed;
}

// open/close loops would make a new private thread and add every staff member each time: one new ticket per 10 minutes.
const ticketGapMs = 10 * 60_000;
function ticketCooldown(userId: string): void {
  const last = one<{ at: number | null }>("SELECT MAX(created_at) AS at FROM tickets WHERE user_id = ?", userId)?.at;
  if (last && Date.now() - last < ticketGapMs) {
    throw new UserError(`You can open a new ticket ${timestamp(last + ticketGapMs)}.`);
  }
}

export const ticketsFeature: Feature = {
  components: [
    {
      prefix: "ticket-open",
      async execute(interaction) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        // an open row means no form, and the thread checks below can pass discord's 3 s, so answer first
        if (one("SELECT 1 FROM tickets WHERE user_id = ? AND status = 'open'", member.id)) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const open = await openTicketOf(interaction.client, member.id);
          if (open?.thread_id) {
            await rejoin(interaction.client, open.thread_id, member.id);
            await interaction.editReply(`You already have an open ticket: <#${open.thread_id}>`);
            return;
          }
          // still being made, or its thread was deleted and the row just closed
          throw new UserError(open ? "Your ticket is still being made. Wait a moment." : "Your last ticket was deleted. Press **Open a ticket** again.");
        }
        // each ticket is a private thread with the whole team added: a raid could open hundreds
        if (isRaidMember(member.id)) throw new UserError("You can open a ticket once staff let you in.");
        ticketCooldown(member.id);
        await interaction.showModal(ticketForm());
      },
    },
    {
      prefix: "ticket-form",
      async execute(interaction) {
        if (!interaction.isModalSubmit()) {
          return;
        }
        const member = actingMember(interaction);
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const open = await openTicketOf(interaction.client, member.id);
        if (open) {
          if (open.thread_id) {
            await rejoin(interaction.client, open.thread_id, member.id);
          }
          throw new UserError("You already have an open ticket.");
        }
        ticketCooldown(member.id);
        const kindValue = interaction.fields.getStringSelectValues("kind")[0] ?? "other";
        const kind: Kind = Object.hasOwn(kinds, kindValue) ? (kindValue as Kind) : "other";
        const subject = interaction.fields.getTextInputValue("subject").trim();
        const details = interaction.fields.getTextInputValue("details").trim();
        const picked = kind === PRIVATE_KIND ? await pickedUser(interaction, member) : null;
        const missing = staffReportProblem(kind === PRIVATE_KIND, picked);
        if (missing) throw new UserError(`${missing}\nWhat you wrote, to copy:\n>>> ${details}`);
        const accused = picked?.id ?? null;
        // the staff-report pick waits on discord, and a second form sent meanwhile passed the checks above too
        if (picked && one("SELECT 1 FROM tickets WHERE user_id = ? AND status = 'open'", member.id)) throw new UserError("You already have an open ticket.");
        if (picked) ticketCooldown(member.id);
        const number = nextShown(kind);
        const id = run(
          "INSERT INTO tickets (user_id, kind, subject, status, created_at, accused_id, shown) VALUES (?, ?, ?, 'open', ?, ?, ?)",
          member.id,
          kind,
          subject,
          Date.now(),
          accused,
          number.next,
        );
        setValue(number.key, String(number.next));
        let thread: ThreadChannel;
        try {
          const channel = await interaction.client.channels.fetch(channels.tickets);
          if (channel?.type !== ChannelType.GuildText) {
            throw new Error("Tickets channel is not available");
          }
          thread = await channel.threads.create({
            // no names: a staff complaint's thread name and audit log reason would show the accused who reported them
            name: `ticket-${number.next}`,
            type: ChannelType.PrivateThread,
            invitable: false,
            autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
            reason: `Ticket ${number.next}`,
          });
        } catch (error) {
          // no thread means no ticket, and a failed try must not count for the cooldown
          run("DELETE FROM tickets WHERE id = ?", id);
          throw error;
        }
        run("UPDATE tickets SET thread_id = ? WHERE id = ?", thread.id, id);
        // a failed add can't stop the team below: the next press adds the member again
        await thread.members.add(member.id).catch((error: unknown) => console.error("Ticket member add failed", brief(error)));
        let boxed = true;
        // post the ticket box first: adding the team below is one slow call per person.
        await thread.send({
          components: [
            card(accents.blue).addTextDisplayComponents(
              text(
                [
                  // a mention in the text could add that person to the private thread
                  `## Ticket ${number.next}: ${truncate(cardText(noMentions(subject)), 150)}`,
                  `**${kinds[kind]}** from <@${member.id}>`,
                  "",
                  cardText(noMentions(details), true),
                ].join("\n"),
              ),
              // its own text block: an open code block or a >>> in the details can't take it along
              text(
                kind === PRIVATE_KIND
                  ? `-# Only you and ${topRanks} are added to this thread. Add screenshots or links here.`
                  : "-# Only you and staff can see this thread. Add screenshots or links here.",
              ),
            ),
            ticketButtons(id),
          ],
          flags: cardFlags,
          allowedMentions: { users: [member.id] },
        })
        // the thread is there: the link, the team and the log still follow. the buttons are tried once more on their own,
        // without them nobody could close it
        .catch(async (error: unknown) => {
          boxed = false;
          console.error("Ticket box failed", brief(error));
          // claim and unclaim keep the first component and swap the buttons, so it's a card too. the mention adds the
          // member if the add above failed as well
          await thread
            .send({
              components: [card(accents.blue).addTextDisplayComponents(text(`## Ticket ${number.next}\n<@${member.id}>`)), ticketButtons(id)],
              flags: cardFlags,
              allowedMentions: { users: [member.id] },
            })
            .catch(() => undefined);
        });
        const note = boxed ? "" : `\nThe ticket box couldn't be posted, so write your details in the thread. What you wrote, to copy:\n>>> ${truncate(details, 1500)}`;
        await interaction.editReply({ content: `Your ticket is open: ${thread.url}${note}`, allowedMentions: { parse: [] } }).catch(() => undefined);
        // added before the log, so a failed log can't leave the ticket with no staff in it
        const team = await addTeam(thread, { kind, accused_id: accused }, member);
        // a staff complaint gets no card in staff-logs, its time alone could out the reporter
        if (kind === PRIVATE_KIND) {
          if (team === 0) {
            await interaction.followUp({
              content: "Nobody on the team can take a report about that person, so nobody was added to your ticket yet.",
              flags: MessageFlags.Ephemeral,
            });
          }
          return;
        }
        await modLog(
          interaction.client,
          accents.blue,
          `Ticket ${number.next} opened`,
          `Member: ${userLine(member.id, member.user.tag)}\nTopic: ${kinds[kind]}\nSubject: ${truncate(cardText(maskText(subject)), 200)}\nThread: ${thread.url}`,
        );
      },
    },
    {
      prefix: "ticket-claim",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const ticket = one<Ticket>("SELECT * FROM tickets WHERE id = ?", Number(rawId));
        if (!ticket || ticket.status !== "open") {
          throw new UserError("This ticket is already closed.");
        }
        // the box gets rewritten below, so the button must sit in its own ticket thread
        if (interaction.channelId !== ticket.thread_id) {
          throw new UserError("Use this button inside the ticket thread.");
        }
        if (ticket.user_id === member.id) {
          throw new UserError("You can't claim your own ticket.");
        }
        if (!canHandle(ticket, member)) {
          throw new UserError("Only staff can claim a ticket.");
        }
        const [box] = interaction.message.components;
        if (!box) {
          throw new UserError("This ticket box is broken, close the ticket and open a new one.");
        }
        // checked and saved before any await, so two staff clicking together can't both claim.
        if (ticket.claimed_by && ticket.claimed_by !== member.id) {
          if (!(await claimerGone(member.guild, ticket, ticket.claimed_by))) {
            throw new UserError(`Already claimed by <@${ticket.claimed_by}>.`);
          }
          // taken over only if nobody else took it during the check
          if (changes("UPDATE tickets SET claimed_by = ? WHERE id = ? AND claimed_by = ?", member.id, ticket.id, ticket.claimed_by) === 0) {
            throw new UserError("Someone else just claimed this ticket.");
          }
        }
        run("UPDATE tickets SET claimed_by = ? WHERE id = ? AND claimed_by IS NULL", member.id, ticket.id);
        await interaction.update({ components: [box.toJSON(), ticketButtons(ticket.id, member.displayName)], flags: cardFlags });
        await interaction.followUp({ content: `<@${member.id}> is handling this ticket.`, allowedMentions: { parse: [] } });
      },
    },
    {
      prefix: "ticket-close",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const ticket = one<Ticket>("SELECT * FROM tickets WHERE id = ?", Number(rawId));
        if (!ticket || ticket.status !== "open") {
          throw new UserError("This ticket is already closed.");
        }
        const isPrivate = ticket.kind === PRIVATE_KIND;
        if (ticket.user_id !== member.id && !canHandle(ticket, member)) {
          throw new UserError(
            isPrivate
              ? `Only the member who opened it and ${topRanks} can close this ticket.`
              : "Only the member who opened the ticket and staff can close it.",
          );
        }
        const thread = interaction.channel;
        // the button must sit in its own ticket thread, never lock some other thread.
        if (!thread?.isThread() || thread.id !== ticket.thread_id) {
          throw new UserError("Use this button inside the ticket thread.");
        }
        if (!(await closeTicket(interaction.client, ticket, thread, member, "", (message) => interaction.reply(message)))) {
          throw new UserError("This ticket is already closed.");
        }
      },
    },
    {
      prefix: "ticket-unclaim",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const ticket = one<Ticket>("SELECT * FROM tickets WHERE id = ?", Number(rawId));
        if (!ticket || ticket.status !== "open") {
          throw new UserError("This ticket is already closed.");
        }
        // the box gets rewritten below, so the button must sit in its own ticket thread
        if (interaction.channelId !== ticket.thread_id) {
          throw new UserError("Use this button inside the ticket thread.");
        }
        const [box] = interaction.message.components;
        if (!box) {
          throw new UserError("This ticket box is broken, close the ticket and open a new one.");
        }
        // an old box can still say claimed after a reopen cleared it, so just show the claim button again
        if (ticket.claimed_by) {
          const allowed =
            ticket.claimed_by === member.id ||
            (canHandle(ticket, member) && (isAdmin(member) || (await claimerGone(member.guild, ticket, ticket.claimed_by))));
          if (!allowed) {
            throw new UserError("Only the staff member who claimed it or an admin can unclaim it.");
          }
          changes("UPDATE tickets SET claimed_by = NULL WHERE id = ? AND claimed_by = ?", ticket.id, ticket.claimed_by);
        }
        await interaction.update({ components: [box.toJSON(), ticketButtons(ticket.id)], flags: cardFlags });
        if (ticket.claimed_by) {
          await interaction.followUp({ content: `<@${member.id}> unclaimed this ticket.`, allowedMentions: { parse: [] } });
        }
      },
    },
    {
      prefix: "ticket-ask",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const ticket = one<Ticket>("SELECT * FROM tickets WHERE id = ?", Number(rawId));
        if (!ticket || ticket.status !== "open") {
          throw new UserError("This ticket is already closed.");
        }
        if (ticket.user_id === member.id) {
          throw new UserError("It's your own ticket: press **Close ticket** to close it.");
        }
        if (!canHandle(ticket, member)) {
          throw new UserError("Only staff can ask to close a ticket.");
        }
        if (interaction.channelId !== ticket.thread_id) {
          throw new UserError("Use this button inside the ticket thread.");
        }
        const at = Date.now();
        // saved before the first await, so two staff pressing together post one request
        if (changes("UPDATE tickets SET close_asked_at = ? WHERE id = ? AND status = 'open' AND close_asked_at IS NULL", at, ticket.id) === 0) {
          throw new UserError(`Already asked. It closes ${timestamp((ticket.close_asked_at ?? at) + graceMs)} unless someone presses **Keep open**.`);
        }
        try {
          await interaction.reply({
            content:
              `<@${ticket.user_id}>, <@${member.id}> asked to close this ticket. ` +
              `Press **Close** if you're done or **Keep open** if you still need help. With no answer it closes ${timestamp(at + graceMs)}.`,
            components: [
              new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder().setCustomId(`ticket-close:${ticket.id}`).setStyle(ButtonStyle.Secondary).setLabel("Close"),
                new ButtonBuilder().setCustomId(`ticket-keep:${ticket.id}`).setStyle(ButtonStyle.Primary).setLabel("Keep open"),
              ),
            ],
            allowedMentions: { users: [ticket.user_id] },
          });
        } catch (error) {
          // the owner never saw it, so it must not close their ticket in a day
          run("UPDATE tickets SET close_asked_at = NULL WHERE id = ? AND close_asked_at = ?", ticket.id, at);
          throw error;
        }
      },
    },
    {
      prefix: "ticket-keep",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const ticket = one<Ticket>("SELECT * FROM tickets WHERE id = ?", Number(rawId));
        if (!ticket || ticket.status !== "open") {
          throw new UserError("This ticket is already closed.");
        }
        if (ticket.user_id !== member.id && !canHandle(ticket, member)) {
          throw new UserError("Only the member who opened the ticket and staff can answer this.");
        }
        if (interaction.channelId !== ticket.thread_id) {
          throw new UserError("Use this button inside the ticket thread.");
        }
        run("UPDATE tickets SET close_asked_at = NULL WHERE id = ?", ticket.id);
        await interaction.update({ content: `<@${member.id}> kept this ticket open.`, components: [], allowedMentions: { parse: [] } });
      },
    },
    {
      prefix: "ticket-reopen",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const ticket = one<Ticket>("SELECT * FROM tickets WHERE id = ?", Number(rawId));
        const thread = interaction.channel;
        if (!ticket?.thread_id || !thread?.isThread() || thread.id !== ticket.thread_id) {
          throw new UserError("Use this button inside the ticket thread.");
        }
        if (ticket.status === "open") {
          throw new UserError("This ticket is already open.");
        }
        const owner = ticket.user_id === member.id;
        if (!canHandle(ticket, member) && !(owner && Date.now() - (ticket.closed_at ?? 0) < reopenMs)) {
          throw new UserError(
            owner
              ? `Tickets can only be reopened for ${timeSpan(reopenMs)}. Open a new one in <#${channels.tickets}>.`
              : "Only the member who opened the ticket and staff can reopen it.",
          );
        }
        // close/reopen loops would add the team and post a transcript every time, same gap as opening
        if (!canHandle(ticket, member) && ticket.reopened_at && Date.now() - ticket.reopened_at < ticketGapMs) {
          throw new UserError(`You can reopen this ticket ${timestamp(ticket.reopened_at + ticketGapMs)}.`);
        }
        // a locked thread may refuse a reply, this only acknowledges the press
        await interaction.deferUpdate();
        // one open ticket per member, and this also drops an old row whose thread was deleted
        const other = await openTicketOf(interaction.client, ticket.user_id);
        if (other) {
          throw new UserError(owner ? "You already have an open ticket." : "This member already has another open ticket.");
        }
        const now = Date.now();
        // the quiet week starts over and a reopened ticket goes back to the queue
        if (
          changes(
            "UPDATE tickets SET status = 'open', closed_by = NULL, closed_at = NULL, claimed_by = NULL, quiet_warned_at = NULL, close_asked_at = NULL, last_message_at = ?, reopened_at = ? " +
              "WHERE id = ? AND status = 'closed' AND NOT EXISTS (SELECT 1 FROM tickets other WHERE other.user_id = tickets.user_id AND other.status = 'open')",
            now,
            now,
            ticket.id,
          ) === 0
        ) {
          throw new UserError("This ticket is already open, or there is another open ticket.");
        }
        try {
          await thread.edit({ archived: false, locked: false, reason: ticket.kind === PRIVATE_KIND ? `Ticket ${shown(ticket)} reopened` : `Ticket reopened by ${member.user.tag}` });
        } catch (error) {
          // still locked, so it must not count as open. the row goes back to how it was, so the reopen window and the
          // ticket's state don't start over
          run(
            // only this reopen's row: a close and another reopen meanwhile are newer
            "UPDATE tickets SET status = 'closed', closed_by = ?, closed_at = ?, claimed_by = ?, quiet_warned_at = ?, close_asked_at = ?, last_message_at = ?, reopened_at = ? " +
              "WHERE id = ? AND status = 'open' AND reopened_at = ?",
            ticket.closed_by, ticket.closed_at, ticket.claimed_by, ticket.quiet_warned_at, ticket.close_asked_at, ticket.last_message_at, ticket.reopened_at, ticket.id, now,
          );
          throw error;
        }
        // they may have left and come back since
        await thread.members.add(ticket.user_id).catch(() => undefined);
        await interaction.editReply({ components: [] }).catch(() => undefined);
        // staff who joined the team since it opened must see it too
        await addTeam(thread, ticket, { id: ticket.user_id, guild: member.guild });
        await thread.send({
          components: [
            card(accents.blue).addTextDisplayComponents(text(`## Ticket ${shown(ticket)} reopened\n${owner ? "" : `<@${ticket.user_id}>, `}<@${member.id}> reopened this ticket.`)),
            ticketButtons(ticket.id),
          ],
          flags: cardFlags,
          allowedMentions: { users: [ticket.user_id] },
        });
        if (ticket.kind === PRIVATE_KIND) {
          return;
        }
        await modLog(
          interaction.client,
          accents.blue,
          `Ticket ${shown(ticket)} reopened`,
          `Member: ${userLine(ticket.user_id)}\nReopened by: ${userLine(member.id, member.user.tag)}\nThread: ${thread.url}`,
        );
      },
    },
  ],
  register(client) {
    registerCard(ticketsCard);
    // a minute in, so the member list is loaded before anyone counts as gone
    client.once(Events.ClientReady, () => {
      setTimeout(() => every(10 * 60_000, "ticket timers", () => ticketTimers(client)), 60_000).unref();
    });
    listen(client, Events.MessageCreate, async (message) => {
      if (message.author.bot || message.system || !message.channel.isThread() || message.channel.parentId !== channels.tickets) {
        return;
      }
      const at = message.createdTimestamp;
      // the owner writing back answers a close request, same rule as askAnswered
      run(
        "UPDATE tickets SET last_message_at = MAX(COALESCE(last_message_at, 0), ?), " +
          "close_asked_at = CASE WHEN user_id = ? AND close_asked_at < ? THEN NULL ELSE close_asked_at END WHERE thread_id = ? AND status = 'open'",
        at,
        message.author.id,
        at,
        message.channelId,
      );
    });
    // ex-staff keep access to ticket threads they were added to (the tickets channel is public), so remove them.
    // recently closed ones too: they stay readable to thread members.
    listen(client, Events.GuildMemberUpdate, async (before, after) => {
      // a demoted Owner or Developer can keep the Staff role, but must still leave the private staff complaints
      const access = (member: GuildMember) => ({ staff: onTeam(member), top: isTop(member) });
      if (before.partial || !lostTicketAccess(access(before), access(after))) {
        return;
      }
      // jail takes all roles for a while; /release gives them back, so jailed staff keep their tickets.
      if (gulagRecord(after.id)) {
        return;
      }
      // every ticket: old closed threads stay readable to their members. demotions are rare, so the fetches are fine
      for (const ticket of all<Ticket>("SELECT * FROM tickets WHERE thread_id IS NOT NULL")) {
        if (!ticket.thread_id || ticket.user_id === after.id || canHandle(ticket, after)) {
          continue;
        }
        // a closed thread the bot never added them to isn't opened (older tickets have no list, they're still checked)
        const listed = getValue(teamKey(ticket.thread_id));
        if (ticket.status !== "open" && listed !== undefined && !addedByBot(ticket.thread_id).has(after.id)) {
          continue;
        }
        try {
          const thread = await client.channels.fetch(ticket.thread_id).catch((error: { code?: number }) => {
            if (error.code === RESTJSONErrorCodes.UnknownChannel) {
              // deleted thread: forget it so it's never fetched again
              run("UPDATE tickets SET thread_id = NULL WHERE id = ?", ticket.id);
              return null;
            }
            throw error;
          });
          if (!thread?.isThread()) {
            continue;
          }
          await thread.members.fetch({ member: after.id }); // throws if they are not in it: skip the unarchive below
          // discord refuses to remove members from an archived thread. unarchiving keeps the lock so closed stays locked
          const archived = thread.archived === true;
          if (archived) {
            await thread.setArchived(false, "Removing ex-staff from a ticket");
          }
          try {
            await thread.members.remove(after.id);
            dropFromTeam(thread.id, new Set([after.id]));
          } finally {
            if (archived) {
              await thread.setArchived(true, "Removing ex-staff from a ticket");
            }
          }
        } catch {
          // thread gone or the member was never in it: nothing to remove.
        }
      }
    });
  },
};
