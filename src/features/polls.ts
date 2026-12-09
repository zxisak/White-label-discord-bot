// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  CheckboxGroupBuilder,
  CheckboxGroupOptionBuilder,
  Events,
  FileUploadBuilder,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
  RadioGroupBuilder,
  RadioGroupOptionBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  ThreadAutoArchiveDuration,
  type ButtonInteraction,
  type AnyThreadChannel,
  type Client,
  type ContainerBuilder,
  type GuildMember,
  type ModalSubmitInteraction,
} from "discord.js";
import { headerImage, accents, card, cardFlags, text, timestamp, truncate } from "../cards.ts";
import { config } from "../config.ts";
import { all, getValue, inTransaction, one, run, setValue } from "../db.ts";
import { every, brief } from "../events.ts";
import { hourLabel } from "../dailyDay.ts";
import { channels, locale, rankNames, roles, timeZone } from "../guild.ts";
import { gulagRecord } from "../gulagStore.ts";
import { actingMember, isStaff } from "../permissions.ts";
import { firstPress } from "../pressGuard.ts";
import { isRaidMember } from "../raidGuard.ts";
import {
  atLocalHour,
  castVote,
  clearVotes,
  createDraft,
  dailyQuestionHour,
  day,
  defaultDuration,
  durationKey,
  durationMs,
  durations,
  hour,
  freeSlots,
  letters,
  markArchived,
  markClosed,
  markDeleted,
  markOpen,
  monthStart,
  maxQuestionLength,
  parseAnswers,
  pollById,
  pollsWithStatus,
  schedule,
  setImage,
  slotHours,
  storedResults,
  threadsToArchive,
  triviaBoard,
  tally,
  updateDraft,
  markSeen,
  oldImages,
  clearImage,
  votesOf,
  type BoardEntry,
  type Poll,
  type PollFormat,
  type PollInput,
  type Tally,
} from "../polls.ts";
import { controlRow, headerFile, imageDir, manageRow, noticeCard, percent, renderPoll, type PollView, type TriviaReveal } from "../pollCards.ts";
import { theme } from "../theme.ts";
import { UserError, type ComponentInteraction, type Feature } from "../types.ts";

const refreshDelayMs = 30 * 1000;
const tickMs = 30 * 1000;
const maxImageBytes = 2 * 1024 * 1024;
const voteRetentionMs = 90 * day;
const draftRetentionMs = 2 * day;
const imageTypes: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const formatNames: Record<PollFormat, string> = { poll: "Poll", trivia: "Trivia", qotd: "Question of the day" };
const formTitles: Record<PollFormat, string> = { poll: "New poll", trivia: "New trivia question", qotd: "New question of the day" };
const answerLabels: Record<PollFormat, string> = {
  poll: "Answers, one per line",
  trivia: "Answers, a * before the correct one",
  qotd: "Quick answers (optional)",
};
const answerPlaceholders: Record<PollFormat, string> = {
  poll: "Pizza\nBurgers\nTacos",
  trivia: "Copper\n*Brass\nZinc",
  qotd: "Leave empty for a free answer thread",
};
const optionChoices: Record<string, { label: string; description: string }> = {
  multiple: { label: "Several answers allowed", description: "Members can pick more than one answer" },
  hidden: { label: "Hide results until it closes", description: "The card shows only the number of voters" },
  ping: { label: "Ping the Polls role", description: "Only members who picked the Polls ping in the onboarding" },
};
const formatOptions: Record<PollFormat, string[]> = { poll: ["multiple", "hidden", "ping"], trivia: ["ping"], qotd: ["ping"] };

const lastRefresh = new Map<number, number>();
const pendingRefresh = new Set<number>();
const retryAt = new Map<number, number>();

interface StoredResults extends Tally {
  reveal?: TriviaReveal;
}

function requireRunner(member: GuildMember): void {
  if (!isStaff(member)) {
    throw new UserError(`Polls are for ${rankNames.moderator} and up.`);
  }
}

function requirePoll(id: string | number | undefined): Poll {
  const poll = pollById(Number(id));
  if (!poll || poll.status === "deleted") {
    throw new UserError("This poll does not exist any more.");
  }
  return poll;
}

function requirePending(poll: Poll): void {
  if (poll.status !== "draft" && poll.status !== "scheduled" && poll.status !== "queued") {
    throw new UserError("This poll is already posted.");
  }
}

function parseFormat(value: string | undefined): PollFormat {
  if (value === "poll" || value === "trivia" || value === "qotd") {
    return value;
  }
  throw new UserError("Unknown poll format.");
}

function emptyTally(poll: Poll): Tally {
  return { counts: poll.answers.map(() => 0), voters: 0 };
}

function textField(id: string, label: string, style: TextInputStyle, max: number, required: boolean, placeholder: string, value: string): LabelBuilder {
  const input = new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(max).setRequired(required).setPlaceholder(placeholder);
  if (value) {
    input.setValue(value);
  }
  return new LabelBuilder().setLabel(label).setTextInputComponent(input);
}

function pollForm(format: PollFormat, draft?: Poll): ModalBuilder {
  const answersValue = draft
    ? draft.answers.map((answer, index) => (draft.format === "trivia" && draft.correct === index ? `*${answer}` : answer)).join("\n")
    : "";
  const labels = [
    textField("question", "Question", TextInputStyle.Short, maxQuestionLength, true, "What should the next event be?", draft?.question ?? ""),
    textField("answers", answerLabels[format], TextInputStyle.Paragraph, 1000, format !== "qotd", answerPlaceholders[format], answersValue),
  ];
  if (format === "trivia") {
    labels.push(
      textField("explanation", "Explanation at the reveal (optional)", TextInputStyle.Paragraph, 500, false, "Brass is made by mixing copper and zinc.", draft?.explanation ?? ""),
    );
  }
  const selected = draft ? durationKey(draft.durationMs) : defaultDuration;
  labels.push(
    new LabelBuilder()
      .setLabel("How long it runs")
      .setRadioGroupComponent(
        new RadioGroupBuilder()
          .setCustomId("duration")
          .setRequired(true)
          .addOptions(...durations.map((entry) => new RadioGroupOptionBuilder().setLabel(entry.label).setValue(entry.key).setDefault(entry.key === selected))),
      ),
  );
  const picked = draft ? [draft.multiple ? "multiple" : "", draft.hidden ? "hidden" : "", draft.ping ? "ping" : ""] : [];
  labels.push(
    new LabelBuilder()
      .setLabel("Options")
      .setCheckboxGroupComponent(
        new CheckboxGroupBuilder()
          .setCustomId("options")
          .setRequired(false)
          .setMinValues(0)
          .addOptions(
            ...formatOptions[format].map((key) =>
              new CheckboxGroupOptionBuilder()
                .setValue(key)
                .setLabel(optionChoices[key]?.label ?? key)
                .setDescription(optionChoices[key]?.description ?? key)
                .setDefault(picked.includes(key)),
            ),
          ),
      ),
  );
  if (format !== "trivia") {
    labels.push(
      new LabelBuilder()
        .setLabel("Image (optional)")
        .setDescription(draft?.image ? "Leave it empty to keep the current image" : "PNG, JPEG, GIF or WebP, up to 2 MB")
        .setFileUploadComponent(new FileUploadBuilder().setCustomId("image").setRequired(false).setMinValues(0).setMaxValues(1)),
    );
  }
  return new ModalBuilder()
    .setCustomId(`poll-form:${format}${draft ? `:${draft.id}` : ""}`)
    .setTitle(formTitles[format])
    .addLabelComponents(...labels);
}

async function saveImage(interaction: ModalSubmitInteraction, pollId: number): Promise<string | null> {
  const files = interaction.fields.getUploadedFiles("image");
  const file = files?.first();
  if (!file) {
    return null;
  }
  const extension = imageTypes[file.contentType ?? ""];
  if (!extension) {
    throw new UserError("The image must be a PNG, JPEG, GIF or WebP file.");
  }
  if (file.size > maxImageBytes) {
    throw new UserError("The image is larger than 2 MB.");
  }
  const response = await fetch(file.url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) {
    throw new Error(`Image download failed with HTTP ${response.status}`);
  }
  const data = Buffer.from(await response.arrayBuffer());
  mkdirSync(imageDir, { recursive: true });
  const name = `poll-${pollId}-${Date.now()}.${extension}`;
  writeFileSync(join(imageDir, name), data);
  return name;
}

// a replaced or deleted poll's image is not needed any more, it would just pile up on disk
function dropImage(name: string | null): void {
  if (!name) {
    return;
  }
  try {
    rmSync(join(imageDir, name), { force: true });
  } catch (error) {
    console.error(`Poll image ${name} could not be removed`, brief(error));
  }
}

function forgetPoll(poll: Poll): void {
  markDeleted(poll.id);
  dropImage(poll.image);
}

function statusLine(poll: Poll): string {
  if (poll.status === "scheduled" && poll.scheduledAt) {
    return `### Scheduled\nThis ${poll.format === "poll" ? "poll" : poll.format === "trivia" ? "trivia question" : "question"} goes out in <#${channels.polls}> ${timestamp(poll.scheduledAt, "F")} (${timestamp(poll.scheduledAt, "R")}). You can still post it now, pick another time, edit or discard it.`;
  }
  if (poll.status === "queued") {
    return `### In the queue\nThis question of the day waits in the queue and goes out at ${hourLabel(dailyQuestionHour)} in queue order. You can still post it now, edit or discard it.`;
  }
  return "### Preview\nOnly you see this. Post it now, schedule it, edit it or discard it.";
}

function previewPayload(poll: Poll, extra: ContainerBuilder | null = null, withControls = true) {
  const rendered = renderPoll(poll, emptyTally(poll), { mode: "preview", ping: poll.ping });
  const components: (ContainerBuilder | ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[] = [
    noticeCard(accents.blue, statusLine(poll)),
    rendered.container,
  ];
  if (extra) {
    components.push(extra);
  }
  if (withControls) {
    components.push(controlRow(poll));
  }
  return { components, files: rendered.files, attachments: [], flags: cardFlags, allowedMentions: { parse: [] } } as const;
}

function resultsOf(poll: Poll): StoredResults {
  const stored = storedResults(poll.id) as StoredResults | null;
  return stored ?? tally(poll);
}

function triviaReveal(poll: Poll): TriviaReveal {
  if (poll.correct === null) {
    return { correctVoters: 0, fastest: [] };
  }
  const rows = all<{ user_id: string; voted_at: number }>(
    "SELECT user_id, voted_at FROM poll_votes WHERE poll_id = ? AND answer = ? ORDER BY voted_at, user_id",
    poll.id,
    poll.correct,
  );
  return { correctVoters: rows.length, fastest: rows.slice(0, 3).map((row) => row.user_id) };
}

function threadUrl(poll: Poll): string | null {
  return poll.threadId ? `https://discord.com/channels/${config.guildId}/${poll.threadId}` : null;
}

function viewOf(poll: Poll, results: StoredResults): PollView {
  if (poll.status === "closed") {
    return { mode: "final", ping: poll.ping, reveal: results.reveal, threadUrl: threadUrl(poll) };
  }
  return { mode: "live", ping: poll.ping, threadUrl: threadUrl(poll) };
}

async function pollMessage(client: Client, poll: Poll) {
  if (!poll.channelId || !poll.messageId) {
    return null;
  }
  const channel = await client.channels.fetch(poll.channelId).catch(() => null);
  if (!channel?.isTextBased() || channel.isDMBased()) {
    return null;
  }
  return channel.messages.fetch(poll.messageId).catch(() => null);
}

async function refreshPoll(client: Client, id: number): Promise<void> {
  const poll = pollById(id);
  if (!poll || (poll.status !== "open" && poll.status !== "closed")) {
    return;
  }
  const message = await pollMessage(client, poll);
  if (!message) {
    return;
  }
  const results = poll.status === "closed" ? resultsOf(poll) : tally(poll);
  const rendered = renderPoll(poll, results, viewOf(poll, results));
  lastRefresh.set(id, Date.now());
  // the header and poll image are already on the message: keep them instead of uploading them again on every vote
  const kept = rendered.files.every((file) => message.attachments.some((attachment) => attachment.name === file.name));
  await message.edit({
    components: [rendered.container],
    ...(kept ? { attachments: [...message.attachments.values()] } : { files: rendered.files, attachments: [] }),
    allowedMentions: { parse: [] },
  });
}

function scheduleRefresh(client: Client, id: number): void {
  if (pendingRefresh.has(id)) {
    return;
  }
  pendingRefresh.add(id);
  const wait = Math.max(0, (lastRefresh.get(id) ?? 0) + refreshDelayMs - Date.now());
  setTimeout(() => {
    pendingRefresh.delete(id);
    refreshPoll(client, id).catch((error: unknown) => console.error(`Poll ${id} refresh failed`, brief(error)));
  }, wait).unref();
}

// polls being posted right now: status only turns "open" after the send, so a double click or the scheduler could post twice.
const posting = new Set<number>();

async function postPoll(client: Client, poll: Poll): Promise<Poll> {
  if (posting.has(poll.id)) {
    throw new UserError("This poll is already being posted.");
  }
  requirePending(requirePoll(poll.id));
  posting.add(poll.id);
  try {
    const channel = await client.channels.fetch(channels.polls);
    if (!channel?.isSendable() || !channel.isTextBased() || channel.isDMBased() || channel.isThread()) {
      throw new Error("The polls channel is not available");
    }
    const now = Date.now();
    const opened: Poll = { ...poll, status: "open", openedAt: now, closesAt: now + poll.durationMs };
    const rendered = renderPoll(opened, emptyTally(opened), { mode: "live", ping: poll.ping });
    const message = await channel.send({
      components: [rendered.container],
      files: rendered.files,
      flags: cardFlags,
      allowedMentions: { parse: [], roles: poll.ping ? [roles.polls] : [] },
    });
    // mark open right after the send: a failed thread must not leave it scheduled, or the tick re-posts it forever.
    if (!markOpen(poll.id, channel.id, message.id, null, now, now + poll.durationMs)) {
      // /poll delete got in while it was sending: take the post down again
      await message.delete().catch(() => undefined);
      throw new UserError("This poll was deleted.");
    }
    let threadId: string | null = null;
    if (poll.format === "qotd") {
      const thread = await message.startThread({
        name: truncate(`Answers: ${poll.question}`, 100),
        autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
      }).catch((error: unknown) => {
        console.error(`Poll ${poll.id} answer thread failed`, brief(error));
        return undefined;
      });
      if (thread) {
        threadId = thread.id;
        run("UPDATE polls SET thread_id = ? WHERE id = ?", threadId, poll.id);
      }
    }
    if (threadId) {
      await refreshPoll(client, poll.id);
    }
    console.log(`Poll ${poll.id} (${poll.format}) posted (${message.id})`);
    return requirePoll(poll.id);
  } finally {
    posting.delete(poll.id);
  }
}

async function closePoll(client: Client, poll: Poll): Promise<void> {
  const now = Date.now();
  const results: StoredResults = tally(poll);
  if (poll.format === "trivia") {
    results.reveal = triviaReveal(poll);
  }
  // closed and scored together: a crash in between would close a trivia question without its points
  const closed = inTransaction(() => {
    // deleted or closed by someone else while this one waited its turn
    if (!markClosed(poll.id, now, results)) return false;
    if (poll.format === "trivia") {
      for (const row of all<{ user_id: string }>("SELECT user_id FROM poll_votes WHERE poll_id = ? AND answer = ?", poll.id, poll.correct ?? -1)) {
        run("INSERT OR IGNORE INTO trivia_points (poll_id, user_id, points, earned_at) VALUES (?, ?, 1, ?)", poll.id, row.user_id, now);
      }
    }
    return true;
  });
  if (!closed) {
    return;
  }
  await refreshPoll(client, poll.id);
  console.log(`Poll ${poll.id} closed with ${results.voters} voter(s)`);
}

async function deletePoll(client: Client, poll: Poll): Promise<void> {
  const message = await pollMessage(client, poll);
  if (message?.thread) {
    await message.thread.delete().catch(() => undefined);
  }
  await message?.delete().catch(() => undefined);
  forgetPoll(poll);
}

function receipt(poll: Poll, mine: number[]): ContainerBuilder {
  const choice =
    mine.length === 0
      ? "You have no vote in this poll."
      : mine.length === 1
        ? `You voted **${letters[mine[0] ?? 0]}**  ${poll.answers[mine[0] ?? 0] ?? ""}`
        : `Your answers: ${mine.map((index) => `**${letters[index]}**`).join(", ")}`;
  const until = poll.closesAt ? `\nYou can change it until ${timestamp(poll.closesAt, "f")}.` : "";
  const container = card(mine.length === 0 ? accents.grey : accents.green).addTextDisplayComponents(
    text(`${choice}${mine.length > 0 ? until : ""}${poll.multiple && mine.length > 0 ? "\n-# Press an answer again to take it back." : ""}`),
  );
  if (mine.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`poll-unvote:${poll.id}`).setLabel("Remove my vote").setStyle(ButtonStyle.Secondary),
      ),
    );
  }
  return container;
}

function slotLabel(at: number): string {
  // same clock the slots are built on (guild.json timeZone), so the label always matches the slot
  return new Date(at).toLocaleString(locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function slotPicker(poll: Poll): ContainerBuilder {
  const select = new StringSelectMenuBuilder().setCustomId(`poll-slot:${poll.id}`).setPlaceholder(`Pick a time (${timeZone})`);
  if (poll.format === "qotd") {
    select.addOptions(new StringSelectMenuOptionBuilder().setLabel("Question of the day queue").setDescription(`Goes out at ${hourLabel(dailyQuestionHour)} in queue order`).setValue("queue"));
  }
  for (const at of freeSlots(Date.now(), poll.format === "qotd" ? 19 : 20)) {
    select.addOptions(new StringSelectMenuOptionBuilder().setLabel(slotLabel(at)).setValue(String(at)));
  }
  return card(accents.blue)
    .addTextDisplayComponents(text(`### When should it go out?\nFree slots at ${slotHours.map(hourLabel).join(", ").replace(/, (?=[^,]*$)/u, " and ")} of the next days.`))
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
}

async function submitForm(interaction: ModalSubmitInteraction, args: string[]): Promise<void> {
  const member = actingMember(interaction);
  requireRunner(member);
  const format = parseFormat(args[0]);
  const editing = args[1] ? requirePoll(args[1]) : null;
  if (editing) {
    requirePending(editing);
  }
  if (interaction.isFromMessage() && editing) {
    await interaction.deferUpdate();
  } else {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  }
  const question = interaction.fields.getTextInputValue("question").trim();
  if (!question) {
    throw new UserError("The question is empty.");
  }
  const { answers, correct } = parseAnswers(interaction.fields.getTextInputValue("answers"), format);
  const explanation = format === "trivia" ? interaction.fields.getTextInputValue("explanation").trim() || null : null;
  const options = interaction.fields.getCheckboxGroup("options");
  const input: PollInput = {
    format,
    authorId: editing?.authorId ?? member.id,
    question,
    answers,
    correct,
    explanation,
    multiple: format === "poll" && options.includes("multiple"),
    hidden: format === "poll" && options.includes("hidden"),
    ping: options.includes("ping"),
    durationMs: durationMs(interaction.fields.getRadioGroup("duration")),
  };
  // posting may be sending it right now: an edit then would change a poll members already see
  if (editing && (posting.has(editing.id) || !updateDraft(editing.id, input))) {
    throw new UserError("This poll was just posted, so it can't be changed any more.");
  }
  const id = editing ? editing.id : createDraft(input, Date.now());
  if (editing) markSeen(id, member.id);
  if (format !== "trivia") {
    const image = await saveImage(interaction, id);
    if (image) {
      // the upload takes a moment, the poll may have gone out meanwhile
      if (!setImage(id, image)) {
        dropImage(image);
        throw new UserError("This poll was just posted, so it can't be changed any more.");
      }
      dropImage(editing?.image ?? null);
    }
  }
  await interaction.editReply(previewPayload(requirePoll(id)));
}

const presses = new Map<string, number>();

async function vote(interaction: ButtonInteraction, args: string[]): Promise<void> {
  const member = actingMember(interaction);
  const poll = requirePoll(args[0]);
  const answer = Number(args[1]);
  // same as giveaways: a raid of new accounts must not decide a poll either
  if (!member.roles.cache.has(roles.member) || gulagRecord(member.id) || isRaidMember(member.id)) {
    throw new UserError("You cannot vote right now.");
  }
  if (!Number.isInteger(answer) || answer < 0 || answer >= poll.answers.length) {
    throw new UserError("This answer does not exist.");
  }
  // a fast double click on a pick-several poll would take the vote back right away
  if (!firstPress(presses, `${poll.id}:${member.id}:${answer}`, Date.now(), 1_500)) {
    await interaction.deferUpdate();
    return;
  }
  const mine = castVote(poll, member.id, answer, Date.now());
  scheduleRefresh(interaction.client, poll.id);
  await interaction.reply({ components: [receipt(poll, mine)], flags: cardFlags | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

async function managed(interaction: ComponentInteraction, prefix: string, args: string[]): Promise<void> {
  if (interaction.isModalSubmit()) {
    return;
  }
  const member = actingMember(interaction);
  const poll = requirePoll(args[0]);
  requireRunner(member);
  if (prefix === "poll-edit") {
    if (!interaction.isButton()) {
      return;
    }
    requirePending(poll);
    if (poll.format === "trivia") markSeen(poll.id, member.id);
    await interaction.showModal(pollForm(poll.format, poll));
    return;
  }
  if (prefix === "poll-discard") {
    requirePending(poll);
    forgetPoll(poll);
    await interaction.update({ components: [noticeCard(accents.grey, `Poll #${poll.id} is discarded.`)], files: [], attachments: [] });
    return;
  }
  if (prefix === "poll-schedule") {
    requirePending(poll);
    await interaction.update(previewPayload(poll, slotPicker(poll), false));
    return;
  }
  if (prefix === "poll-slot") {
    if (!interaction.isStringSelectMenu()) {
      return;
    }
    requirePending(poll);
    const value = interaction.values[0] ?? "";
    if (value === "queue" && poll.format === "qotd") {
      schedule(poll.id, "queued", null);
    } else {
      const at = Number(value);
      if (!Number.isFinite(at) || at <= Date.now()) {
        throw new UserError("This time has passed, pick another one.");
      }
      schedule(poll.id, "scheduled", at);
    }
    await interaction.update(previewPayload(requirePoll(poll.id)));
    return;
  }
  if (prefix === "poll-post") {
    requirePending(poll);
    await interaction.deferUpdate();
    const posted = await postPoll(interaction.client, poll);
    const link = `https://discord.com/channels/${interaction.guildId}/${posted.channelId}/${posted.messageId}`;
    await interaction.editReply({
      components: [
        noticeCard(accents.green, `### Posted\nPoll #${posted.id} is live in <#${channels.polls}>: [open it](${link}). It closes ${timestamp(posted.closesAt ?? Date.now(), "R")}.`),
        manageRow(posted),
      ],
      files: [],
      attachments: [],
    });
    return;
  }
  if (prefix === "poll-close") {
    if (poll.status !== "open") {
      throw new UserError("This poll is not open.");
    }
    await interaction.deferUpdate();
    await closePoll(interaction.client, poll);
    await interaction.editReply({ components: [noticeCard(accents.grey, `Poll #${poll.id} is closed.`)], files: [], attachments: [] });
    return;
  }
  if (prefix === "poll-delete") {
    await interaction.deferUpdate();
    await deletePoll(interaction.client, poll);
    await interaction.editReply({ components: [noticeCard(accents.grey, `Poll #${poll.id} is deleted.`)], files: [], attachments: [] });
  }
}

function dateKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function queuedSlot(now: number, position: number): number {
  const todayFree = now < atLocalHour(new Date(now), 0, dailyQuestionHour) && !getValue(`polls.daily.${dateKey(now)}`);
  return atLocalHour(new Date(now), (todayFree ? 0 : 1) + position, dailyQuestionHour);
}

let dailyRetryAt = 0;
let monthlyRetryAt = 0;

async function dailyQuestion(client: Client, now: number): Promise<void> {
  const key = `polls.daily.${dateKey(now)}`;
  if (now < atLocalHour(new Date(now), 0, dailyQuestionHour) || getValue(key) || now < dailyRetryAt) {
    return;
  }
  const next = pollsWithStatus("queued")[0];
  if (!next) {
    setValue(key, "none");
    return;
  }
  if (posting.has(next.id)) {
    // staff hit post now on it this very moment, so that one is today's
    setValue(key, String(next.id));
    return;
  }
  await postPoll(client, next).finally(() => {
    // the day is only used up once the question is really out, a failed send is tried again next tick
    const status = pollById(next.id)?.status;
    if (status === "open" || status === "closed") {
      setValue(key, String(next.id));
    } else {
      dailyRetryAt = now + 10 * 60_000; // not every 30 s while the channel is broken
    }
  });
}

/** discord refuses edits to an archived thread unless they unarchive it, so one archived by hand is opened, locked, archived */
async function lockAway(thread: AnyThreadChannel): Promise<void> {
  if (thread.archived && thread.locked) {
    return;
  }
  if (thread.archived) {
    await thread.setArchived(false);
  }
  await thread.edit({ locked: true, archived: true });
}

async function archiveThreads(client: Client, now: number): Promise<void> {
  for (const poll of threadsToArchive(now - day)) {
    let gone = false;
    const thread = await client.channels.fetch(poll.threadId ?? "").catch((error: { code?: number }) => {
      // gone or locked away for good: stop asking every 30 s; anything else is tried again next tick
      gone = [RESTJSONErrorCodes.UnknownChannel, RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions].includes(error.code ?? 0);
      return null;
    });
    const done = thread?.isThread()
      ? await lockAway(thread).then(
          () => true,
          (error: { code?: number }) => [RESTJSONErrorCodes.MissingAccess, RESTJSONErrorCodes.MissingPermissions].includes(error.code ?? 0),
        )
      : gone || thread !== null;
    if (done) {
      markArchived(poll.id, now);
    }
  }
}

function queueReply(now: number) {
  const scheduled = pollsWithStatus("scheduled").sort((a, b) => (a.scheduledAt ?? 0) - (b.scheduledAt ?? 0));
  const queued = pollsWithStatus("queued");
  const lines = [
    ...scheduled.map((poll) => `- **#${poll.id}** ${formatNames[poll.format]} · ${timestamp(poll.scheduledAt ?? now, "f")} · ${truncate(poll.question, 70)}`),
    ...queued.map(
      (poll, index) => `- **#${poll.id}** Question of the day · queue ${index + 1}, ${timestamp(queuedSlot(now, index), "f")} · ${truncate(poll.question, 70)}`,
    ),
  ];
  const container = card(accents.blue).addTextDisplayComponents(
    text(
      truncate(
        `## 🗓️┃Planned posts\n${lines.length > 0 ? lines.join("\n") : "Nothing is planned. Create a poll with `/poll create`, `/poll trivia` or `/poll qotd` and pick **Schedule**."}`,
        3800,
      ),
    ),
  );
  const planned = [...scheduled, ...queued].slice(0, 25);
  if (planned.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("poll-pick")
          .setPlaceholder("Open a planned post to post, move, edit or discard it")
          .addOptions(
            ...planned.map((poll) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`#${poll.id} ${formatNames[poll.format]}`)
                .setDescription(truncate(poll.question, 100))
                .setValue(String(poll.id)),
            ),
          ),
      ),
    );
  }
  return { components: [container], flags: cardFlags | MessageFlags.Ephemeral, allowedMentions: { parse: [] } } as const;
}

interface PostStat {
  poll: Poll;
  voters: number;
}

function average(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function postsBetween(since: number, until: number): { posts: PostStat[]; members: number } {
  const posts = all<{ id: number }>(
    "SELECT id FROM polls WHERE status IN ('open', 'closed') AND opened_at >= ? AND opened_at < ? ORDER BY opened_at DESC",
    since,
    until,
  )
    .map((row) => pollById(row.id))
    .filter((poll): poll is Poll => poll !== undefined)
    .map((poll) => ({ poll, voters: (poll.status === "closed" ? resultsOf(poll) : tally(poll)).voters }));
  const members =
    one<{ members: number }>(
      "SELECT COUNT(DISTINCT user_id) AS members FROM poll_votes WHERE poll_id IN (SELECT id FROM polls WHERE status IN ('open', 'closed') AND opened_at >= ? AND opened_at < ?)",
      since,
      until,
    )?.members ?? 0;
  return { posts, members };
}

function statsText(title: string, since: number, until: number, memberCount: number): string | null {
  const { posts, members } = postsBetween(since, until);
  if (posts.length === 0) {
    return null;
  }
  const votes = posts.reduce((sum, post) => sum + post.voters, 0);
  const lines = [
    `## 📈┃${title}`,
    `${posts.length} ${posts.length === 1 ? "post" : "posts"}, ${votes} votes from ${members} members (${percent(members, memberCount)}% of the server), ${average(posts.map((post) => post.voters)).toFixed(1)} voters per post on average.`,
    "### By format",
  ];
  for (const format of ["poll", "trivia", "qotd"] as const) {
    const ofFormat = posts.filter((post) => post.poll.format === format);
    if (ofFormat.length > 0) {
      lines.push(`- ${formatNames[format]}: ${ofFormat.length} ${ofFormat.length === 1 ? "post" : "posts"}, ${average(ofFormat.map((post) => post.voters)).toFixed(1)} voters on average`);
    }
  }
  const hours = new Map<number, number[]>();
  for (const post of posts) {
    const postedHour = new Date(post.poll.openedAt ?? since).getHours();
    hours.set(postedHour, [...(hours.get(postedHour) ?? []), post.voters]);
  }
  lines.push("### Best times");
  for (const [postedHour, voters] of [...hours.entries()].sort((a, b) => average(b[1]) - average(a[1])).slice(0, 3)) {
    lines.push(`- ${hourLabel(postedHour)}: ${average(voters).toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} voters on average (${voters.length} ${voters.length === 1 ? "post" : "posts"})`);
  }
  lines.push("### Latest posts");
  for (const post of posts.slice(0, 8)) {
    lines.push(`- **#${post.poll.id}** ${formatNames[post.poll.format]} · ${post.voters} voters · ${truncate(post.poll.question, 60)}`);
  }
  return truncate(lines.join("\n"), 3900);
}

async function memberCount(client: Client): Promise<number> {
  const guild = await client.guilds.fetch(config.guildId);
  return guild.memberCount;
}

function monthName(at: number): string {
  return new Date(at).toLocaleString(locale, { month: "long", year: "numeric" });
}

async function monthly(client: Client, now: number): Promise<void> {
  const thisMonth = monthStart(now);
  const key = `polls.monthly.${dateKey(thisMonth).slice(0, 7)}`;
  if (now < thisMonth + 12 * hour || getValue(key) || now < monthlyRetryAt) {
    return;
  }
  monthlyRetryAt = now + 10 * 60_000; // a broken channel is tried again every 10 minutes, not every tick
  const lastMonth = monthStart(thisMonth - 1);
  const winners = triviaBoard(lastMonth, thisMonth);
  if (winners.length > 0) {
    const channel = await client.channels.fetch(channels.polls);
    if (!channel?.isSendable()) {
      return;
    }
    const medals = ["🥇", "🥈", "🥉"];
    const board = winners
      .slice(0, 10)
      .map((entry, index) => `${medals[index] ?? `${index + 1}.`} <@${entry.userId}>  **${entry.points}** ${entry.points === 1 ? "point" : "points"}`)
      .join("\n");
    const header = headerImage(headerFile, `${theme.serverName} polls`);
    const container = card(accents.gold);
    if (header) {
      container.addMediaGalleryComponents(header.gallery);
    }
    await channel.send({
      components: [
        container.addTextDisplayComponents(text(`## 🧠┃Trivia of ${monthName(lastMonth)}\nThe sharpest minds of the month:\n${board}\n-# One point for every correct answer. \`/trivia\` shows the leaderboard.`)),
      ],
      files: header ? [header.file] : [],
      flags: cardFlags,
      allowedMentions: { parse: [] },
    });
  }
  // the month is only done once the trivia card is really out; the staff summary below isn't retried, so a
  // failure there can't post the trivia card twice
  setValue(key, String(now));
  const summary = statsText(`Polls in ${monthName(lastMonth)}`, lastMonth, thisMonth, await memberCount(client));
  if (summary) {
    const team = await client.channels.fetch(channels.teamChat);
    if (team?.isSendable()) {
      await team.send({ components: [card(accents.blue).addTextDisplayComponents(text(summary))], flags: cardFlags, allowedMentions: { parse: [] } });
    }
  }
}

// every() never runs two at once
async function tick(client: Client): Promise<void> {
  const now = Date.now();
  for (const poll of pollsWithStatus("open")) {
    if (poll.closesAt !== null && poll.closesAt <= now) {
      await closePoll(client, poll).catch((error: unknown) => console.error(`Poll ${poll.id} could not be closed`, brief(error)));
    }
  }
  for (const [id, at] of retryAt) {
    if (at <= now) {
      retryAt.delete(id);
    }
  }
  for (const poll of pollsWithStatus("scheduled")) {
    // a poll that keeps failing (bad picture, missing channel) tries again every 10 minutes, not every tick
    if (poll.scheduledAt !== null && poll.scheduledAt <= now && (retryAt.get(poll.id) ?? 0) <= now) {
      retryAt.set(poll.id, now + 10 * 60_000);
      // a UserError means "post now" got there first, nothing to do
      await postPoll(client, poll).catch((error: unknown) => error instanceof UserError || console.error(`Scheduled poll ${poll.id} could not be posted`, brief(error)));
    }
  }
  await dailyQuestion(client, now).catch((error: unknown) => error instanceof UserError || console.error("Question of the day could not be posted", brief(error)));
  await archiveThreads(client, now).catch((error: unknown) => console.error("Answer threads could not be archived", brief(error)));
  await monthly(client, now).catch((error: unknown) => console.error("Monthly poll cards failed", brief(error)));
  for (const poll of pollsWithStatus("draft")) {
    if (poll.createdAt < now - draftRetentionMs) {
      forgetPoll(poll);
    }
  }
  run(
    "DELETE FROM poll_votes WHERE poll_id IN (SELECT id FROM polls WHERE status = 'closed' AND closed_at < ?)",
    now - voteRetentionMs,
  );
  // an old poll's message keeps its own copy of the image, the file on disk is only needed for a new upload
  for (const poll of oldImages(now - voteRetentionMs)) {
    dropImage(poll.image);
    clearImage(poll.id);
  }
}

function ordinal(place: number): string {
  const tens = place % 100;
  if (tens >= 11 && tens <= 13) {
    return `${place}th`;
  }
  return `${place}${["th", "st", "nd", "rd"][place % 10] ?? "th"}`;
}

function boardLines(entries: BoardEntry[]): string {
  if (entries.length === 0) {
    return "No points yet.";
  }
  return entries
    .slice(0, 10)
    .map((entry, index) => `${index + 1}. <@${entry.userId}>  **${entry.points}** ${entry.points === 1 ? "point" : "points"}`)
    .join("\n");
}

function placeLine(entries: BoardEntry[], userId: string, label: string): string {
  const index = entries.findIndex((entry) => entry.userId === userId);
  if (index < 0) {
    return `${label}: no points yet`;
  }
  const points = entries[index]?.points ?? 0;
  return `${label}: ${ordinal(index + 1)} with ${points} ${points === 1 ? "point" : "points"}`;
}

function leaderboardCard(userId: string, now: number): ContainerBuilder {
  const month = triviaBoard(monthStart(now), now + 1);
  const ever = triviaBoard(0, now + 1);
  return card(accents.gold).addTextDisplayComponents(
    text(
      [
        "## 🧠┃Trivia leaderboard",
        "One point for every correct trivia answer. Trivia questions run in " + `<#${channels.polls}>.`,
        `### ${monthName(now)}`,
        boardLines(month),
        "### All time",
        boardLines(ever),
        `-# You: ${placeLine(month, userId, "this month")}, ${placeLine(ever, userId, "all time")}`,
      ].join("\n"),
    ),
  );
}

const componentPrefixes = ["poll-edit", "poll-discard", "poll-schedule", "poll-slot", "poll-post", "poll-close", "poll-delete"];

export const pollsFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("poll")
        .setDescription(`Polls for ${rankNames.moderator} and up`)
        .setContexts(InteractionContextType.Guild)
        // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addSubcommand((sub) => sub.setName("create").setDescription("Create a poll: form, preview, then post or schedule it"))
        .addSubcommand((sub) => sub.setName("trivia").setDescription("Create a trivia question with one correct answer, revealed at the close"))
        .addSubcommand((sub) => sub.setName("qotd").setDescription("Create a question of the day with an answer thread"))
        .addSubcommand((sub) => sub.setName("queue").setDescription("Show the planned posts and the question of the day queue"))
        .addSubcommand((sub) => sub.setName("stats").setDescription("Posts, voters, formats and the best times of the last 30 days"))
        .addSubcommand((sub) =>
          sub
            .setName("close")
            .setDescription("Close a poll now")
            .addIntegerOption((option) => option.setName("id").setDescription("The poll number from the card").setRequired(true).setMinValue(1)),
        )
        .addSubcommand((sub) =>
          sub
            .setName("delete")
            .setDescription("Delete a poll and its card")
            .addIntegerOption((option) => option.setName("id").setDescription("The poll number from the card").setRequired(true).setMinValue(1)),
        )
        .toJSON(),
      async execute(interaction) {
        const member = actingMember(interaction);
        requireRunner(member);
        const sub = interaction.options.getSubcommand();
        if (sub === "create" || sub === "trivia" || sub === "qotd") {
          await interaction.showModal(pollForm(sub === "create" ? "poll" : sub));
          return;
        }
        if (sub === "queue") {
          await interaction.reply(queueReply(Date.now()));
          return;
        }
        if (sub === "stats") {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const now = Date.now();
          const summary = statsText("Polls of the last 30 days", now - 30 * day, now + 1, await memberCount(interaction.client));
          await interaction.editReply({
            components: [card(accents.blue).addTextDisplayComponents(text(summary ?? "## 📈┃Polls of the last 30 days\nNo posts yet."))],
            flags: cardFlags,
            allowedMentions: { parse: [] },
          });
          return;
        }
        const poll = requirePoll(interaction.options.getInteger("id", true));
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        if (sub === "close") {
          if (poll.status !== "open") {
            throw new UserError("This poll is not open.");
          }
          await closePoll(interaction.client, poll);
          await interaction.editReply(`Poll #${poll.id} is closed.`);
          return;
        }
        await deletePoll(interaction.client, poll);
        await interaction.editReply(`Poll #${poll.id} is deleted.`);
      },
    },
    {
      data: new SlashCommandBuilder()
        .setName("trivia")
        .setDescription("Show the trivia leaderboard of this month and of all time")
        .setContexts(InteractionContextType.Guild)
        .toJSON(),
      async execute(interaction) {
        const member = actingMember(interaction);
        await interaction.reply({
          components: [leaderboardCard(member.id, Date.now())],
          flags: cardFlags | MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      },
    },
  ],
  components: [
    {
      prefix: "poll-form",
      async execute(interaction, args) {
        if (interaction.isModalSubmit()) {
          await submitForm(interaction, args);
        }
      },
    },
    {
      prefix: "poll-vote",
      async execute(interaction, args) {
        if (interaction.isButton()) {
          await vote(interaction, args);
        }
      },
    },
    {
      prefix: "poll-pick",
      async execute(interaction) {
        if (!interaction.isStringSelectMenu()) {
          return;
        }
        const member = actingMember(interaction);
        const poll = requirePoll(interaction.values[0]);
        requireRunner(member);
        requirePending(poll);
        await interaction.update(previewPayload(poll));
      },
    },
    {
      prefix: "poll-unvote",
      async execute(interaction, args) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const poll = requirePoll(args[0]);
        if (poll.status !== "open" || (poll.closesAt !== null && poll.closesAt <= Date.now())) {
          throw new UserError("This poll is closed.");
        }
        if (gulagRecord(member.id)) {
          throw new UserError("You cannot vote right now.");
        }
        clearVotes(poll.id, member.id);
        scheduleRefresh(interaction.client, poll.id);
        await interaction.update({ components: [receipt(poll, votesOf(poll.id, member.id))] });
      },
    },
    ...componentPrefixes.map((prefix) => ({
      prefix,
      async execute(interaction: ComponentInteraction, args: string[]) {
        await managed(interaction, prefix, args);
      },
    })),
  ],
  register(client) {
    client.once(Events.ClientReady, () => {
      setTimeout(() => every(tickMs, "polls", () => tick(client)), 15 * 1000).unref();
    });
  },
};
