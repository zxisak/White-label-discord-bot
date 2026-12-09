// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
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
  type ContainerBuilder,
  type GuildMember,
} from "discord.js";
import { accents, card, cardFlags, cardText, divider, text, timestamp, truncate } from "../cards.ts";
import { config } from "../config.ts";
import { all, changes, getValue, one, run, setValue } from "../db.ts";
import { brief, every } from "../events.ts";
import { accounts, channels, isOn, rankNames, roles } from "../guild.ts";
import { refreshCard, registerCard, type ManagedCard } from "../managedCards.ts";
import { timeSpan } from "../duration.ts";
import { theme } from "../theme.ts";
import { gulagRecord } from "../gulagStore.ts";
import { fetchOrGone } from "./gulag.ts";
import { isRaidMember } from "../raidGuard.ts";
import { stillCreating } from "../ticketRules.ts";
import { modLog, userLine } from "../modLog.ts";
import { actingMember, isAdmin, onTeam, outranksRole, requireAdmin } from "../permissions.ts";
import { UserError, type Feature } from "../types.ts";

interface Position {
  label: string;
  role: string;
  experience: string;
  // staff jobs also get the Staff role and the Staff divider on accept; Media is not staff.
  staff: boolean;
  about: string;
  welcome: string;
}

const dayMs = 86_400_000;

// AGENT-ASK(staff-jobs)
// Ask: which jobs can people apply for (helper, moderator, builder, artist, event host, media...)? Which are staff?
//   What does each one do, in a line or two? Does a new staff member start on a trial, and how long? How long does a
//   declined applicant wait before they can apply again?
// Then: set trialMs (0 = no trial: no review reminders, no reminder menu) and reapplyMs, every text about them is
//   made from these two. Edit the jobs below (the buttons are made from this list, up to 5). Discord's limits, or the
//   form won't open: "Apply as <label>" max 45 characters (so labels max 36, less in a translation), experience max
//   100. A job needs a role key in guild.ts and guild.example.json. A job whose role is "" in guild.json (a rank the
//   server doesn't have) is left out. Decide its open applications first: one for a job that's gone can't be decided.
//   The same before moving recruitingReview to another channel.
//   No jobs at all: put "applications" in "off" in guild.json.
// Also ask: what should the form ask (the fields in the form below), what are the staff rules in the welcome new staff get
//   (staffWelcome below), and how do applicants hear the result (a DM from the bot is the default)? Change those texts to match.
const trialMs = 14 * dayMs;
const reapplyMs = 14 * dayMs;

const staffWelcome = (label: string, duties: string): string =>
  `## Welcome to the ${theme.serverName} team!\nYou are now **${label}**.\n\n**What you do**\n${duties}\n\n` +
  "**Staff rules**\n- Be kind and fair, even when members are not\n- Keep staff chats and logs inside the team\n- Never use staff powers for yourself or your friends\n\n" +
  `**What's next**\n${trialMs > 0 ? `Your trial lasts ${timeSpan(trialMs)}. Then ${rankNames.admin} and up decide: promote, more time, or end the trial.\n` : ""}Questions? Ask in <#${channels.teamChat}>.`;

const allPositions: Record<string, Position> = {
  trialHelper: {
    label: "Trial Helper",
    role: roles.trialHelper,
    experience: "Helping people in communities or Discord servers",
    staff: true,
    about: "help members and answer questions",
    welcome: staffWelcome(
      "Trial Helper",
      `- Help members and answer questions in <#${channels.help}>${isOn("tickets") ? " and in tickets" : ""}\n- Tell staff when someone breaks the rules`,
    ),
  },
  trialBuilder: {
    label: "Trial Creator",
    role: roles.trialBuilder,
    experience: "Things you made and are proud of, with screenshots or links",
    staff: true,
    about: "make things for the community: builds, art, designs",
    welcome: staffWelcome(
      "Trial Creator",
      `- Make builds, art or designs for the community\n- Show your plan in <#${channels.teamChat}> before big projects\n- Ask ${rankNames.admin} and up before you change anything people already use`,
    ),
  },
  media: {
    label: "Media",
    role: roles.media,
    experience: "Content you made: channels, videos, streams, posts",
    staff: false,
    about: `make videos or streams about ${theme.serverName} (not a staff job)`,
    welcome:
      `## Welcome, creator!\nYou are now **Media** on ${theme.serverName}.\n\n` +
      `- Post your videos and streams in <#${channels.media}>\n- Keep your content friendly and follow the rules\n- Media is not a staff job, so you get no staff powers\n\n` +
      (isOn("tickets") ? `Questions? Open a ticket in <#${channels.tickets}>.` : `Questions? Ask in <#${channels.help}>.`),
  },
};
// a rank the server doesn't have can't be applied for
export const positions = Object.fromEntries(Object.entries(allPositions).filter(([, job]) => job.role));

// admins open or close each job with /applications; closed jobs stay on the card, greyed out.
const closed = (key: string): boolean => getValue(`apps-closed:${key}`) === "1";

const openJobs = () =>
  Object.entries(positions)
    .filter(([key]) => !closed(key))
    .map(([, job]) => job.label)
    .join(", ") || "none right now";

export const jobsCard: ManagedCard = {
  key: "applications",
  channelId: channels.recruiting,
  async render() {
    const jobs = Object.entries(positions);
    const allClosed = jobs.every(([key]) => closed(key));
    const container = card(theme.color).addTextDisplayComponents(
      text(
        `## Join the ${theme.serverName} team\n` +
          (allClosed
            ? "Applications are closed right now. Check back later!\n\n"
            : "Press a button and fill in the form.\nStaff answer by DM, so keep your DMs open.\n\n") +
          jobs.map(([key, job]) => `- **${job.label}**: ${job.about}${closed(key) ? " · *closed*" : ""}`).join("\n"),
      ),
    );
    const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
      jobs.map(([key, job]) =>
        new ButtonBuilder()
          .setCustomId(`apply:${key}`)
          .setStyle(closed(key) ? ButtonStyle.Secondary : ButtonStyle.Primary)
          .setLabel(closed(key) ? `${job.label}: closed` : `Apply as ${job.label}`)
          .setDisabled(closed(key)),
      ),
    );
    return { components: [container, buttons], files: [] };
  },
};

const questions = [
  { id: "username", label: accounts.platform ? `${accounts.platform} username` : "Username elsewhere (if any)", style: TextInputStyle.Short, max: 32, required: accounts.platform !== "" },
  { id: "availability", label: "Timezone and availability", style: TextInputStyle.Short, max: 100, required: true },
  { id: "experience", label: "Experience", style: TextInputStyle.Paragraph, max: 1000, required: true },
  { id: "why", label: `Why ${theme.serverName}?`, style: TextInputStyle.Paragraph, max: 1000, required: true },
  { id: "links", label: "Links (optional)", style: TextInputStyle.Short, max: 300, required: false },
] as const;

type QuestionId = (typeof questions)[number]["id"];

interface Answers extends Record<QuestionId, string> {
  tag: string;
  joinedAt: number | null;
  createdAt: number;
}

interface Application {
  id: number;
  user_id: string;
  position: string;
  answers: string;
  status: "pending" | "accepted" | "declined";
  message_id: string | null;
  created_at: number;
  decided_by: string | null;
  decided_at: number | null;
}

// stored in kv as trial-review:{appId}; job is the positions key.
interface TrialReview {
  at: number;
  userId: string;
  job: string;
  ping: string | null;
}

function position(key: string): Position {
  const found = Object.hasOwn(positions, key) ? positions[key] : undefined;
  if (!found) {
    throw new UserError("Unknown position.");
  }
  return found;
}

/** the job of an app already sent: its role may have been blanked in guild.json since, it can still be shown and declined */
function appJob(key: string): Position {
  const found = Object.hasOwn(allPositions, key) ? allPositions[key] : undefined;
  if (!found) {
    throw new UserError("Unknown position.");
  }
  return found;
}

function application(id: number): Application {
  const found = one<Application>("SELECT * FROM applications WHERE id = ?", id);
  if (!found) {
    throw new UserError("This application does not exist.");
  }
  return found;
}

// checked on the button and again on submit: roles or a decision can change while the form is open.
function checkCanApply(member: GuildMember, key: string, job: Position): void {
  if (gulagRecord(member.id) || isRaidMember(member.id)) {
    throw new UserError("You can't apply right now.");
  }
  if (closed(key)) {
    throw new UserError(`Applications as ${job.label} are closed. Open: ${openJobs()}.`);
  }
  if (job.staff && onTeam(member)) {
    throw new UserError("You are already on the staff team.");
  }
  if (member.roles.cache.has(job.role)) {
    throw new UserError(`You are already ${job.label}.`);
  }
  const declined = one<{ decided_at: number }>(
    "SELECT decided_at FROM applications WHERE user_id = ? AND position = ? AND status = 'declined' ORDER BY decided_at DESC LIMIT 1",
    member.id,
    key,
  );
  if (declined && declined.decided_at + reapplyMs > Date.now()) {
    throw new UserError(`You can apply again ${timestamp(declined.decided_at + reapplyMs)}.`);
  }
  // two forms opened at once must not become two applications.
  if (one("SELECT 1 FROM applications WHERE user_id = ? AND position = ? AND status = 'pending'", member.id, key)) {
    throw new UserError(`Your application as ${job.label} is still being reviewed.`);
  }
}

// a pending app whose review card was deleted can never be decided, so it must not block a new one forever.
async function dropDeadPending(client: Client, userId: string, key: string): Promise<void> {
  const pending = one<Application>("SELECT * FROM applications WHERE user_id = ? AND position = ? AND status = 'pending'", userId, key);
  if (!pending) {
    return;
  }
  // no card yet means the post is still on its way, unless a restart cut it off
  if (!pending.message_id) {
    if (!stillCreating(pending.message_id, pending.created_at, Date.now())) run("DELETE FROM applications WHERE id = ?", pending.id);
    return;
  }
  const review = await client.channels.fetch(channels.recruitingReview).catch(() => null);
  if (!review?.isTextBased()) {
    return;
  }
  const gone = await review.messages.fetch(pending.message_id).then(
    () => false,
    (error: { code?: number }) => error.code === RESTJSONErrorCodes.UnknownMessage,
  );
  if (gone) {
    run("DELETE FROM applications WHERE id = ? AND status = 'pending'", pending.id);
  }
}

const box = (content: string): ContainerBuilder => card(theme.color).addTextDisplayComponents(text(content));

export function reviewCard(app: Application, dmNote = ""): ContainerBuilder {
  const answers = JSON.parse(app.answers) as Answers;
  const job = appJob(app.position);
  const accent = app.status === "accepted" ? accents.green : app.status === "declined" ? accents.red : accents.brand;
  const container = card(accent)
    .addTextDisplayComponents(
      text(
        `## Application #${app.id}: ${job.label}\n` +
          `Applicant: ${userLine(app.user_id, answers.tag)}\n` +
          `Joined: ${answers.joinedAt ? timestamp(answers.joinedAt) : "unknown"}, account created ${timestamp(answers.createdAt)}\n` +
          `Sent: ${timestamp(app.created_at)}`,
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        questions
          // cut after escaping: a form full of * doubles in size and could push the card past discord's 4000 chars
          .map((question) => `**${question.label}**\n${truncate(cardText(answers[question.id] ?? ""), question.max) || "-"}`)
          .join("\n\n"),
      ),
    )
    .addSeparatorComponents(divider());
  if (app.status === "pending") {
    return container
      .addTextDisplayComponents(text(`Status: **waiting**. Only ${rankNames.admin} and up can decide.`))
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`app-decide:accept:${app.id}`).setStyle(ButtonStyle.Success).setLabel("Accept"),
          new ButtonBuilder().setCustomId(`app-decide:decline:${app.id}`).setStyle(ButtonStyle.Danger).setLabel("Decline"),
        ),
      );
  }
  return container.addTextDisplayComponents(
    text(
      `Status: **${app.status}** by <@${app.decided_by ?? ""}> ${app.decided_at ? timestamp(app.decided_at) : ""}${dmNote}`,
    ),
  );
}

// top-level row under the review card, so a change can keep the card above as it is.
function reminderRow(appId: number, choice: string): ActionRowBuilder<StringSelectMenuBuilder> {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`app-remind:${appId}`)
      .setPlaceholder("Trial review reminder")
      .addOptions(
        [["me", `Remind me in ${timeSpan(trialMs)}`], ["admins", `Remind the ${rankNames.admin} role in ${timeSpan(trialMs)}`], ["none", "No reminder"]].map(([value = "", label = ""]) => ({
          label,
          value,
          default: value === choice,
        })),
      ),
  );
}

const trialText = (job: Position, userId: string): string =>
  `## Trial review: ${job.label}\nTime to review <@${userId}>'s trial as **${job.label}**.\nPromote, give ${timeSpan(trialMs, "more ")}, or end the trial.`;

async function remindTrials(client: Client): Promise<void> {
  for (const { key, value } of all<{ key: string; value: string }>("SELECT key, value FROM kv WHERE key LIKE 'trial-review:%'")) {
    const review = JSON.parse(value) as TrialReview;
    // re-read right before the claim: a slow earlier tick may have posted it already.
    if (review.at > Date.now() || getValue(key) !== value) {
      continue;
    }
    // claim by deleting first so it is never posted twice; it is put back if posting fails.
    run("DELETE FROM kv WHERE key = ?", key);
    try {
      const job = positions[review.job];
      const guild = await client.guilds.fetch(config.guildId);
      const member = await fetchOrGone(guild, review.userId);
      if (job && member && gulagRecord(review.userId)) {
        setValue(key, value); // in Jail the job role is stored away: keep the reminder until they are out
        continue;
      }
      if (!job || !member?.roles.cache.has(job.role)) {
        continue; // left the server or no longer on this job: drop it
      }
      const channel = await client.channels.fetch(channels.recruitingReview);
      if (!channel?.isSendable()) {
        throw new Error("Applications review channel is not available");
      }
      const ids = review.ping ? [review.ping.replace(/\D/gu, "")] : [];
      const isRole = review.ping?.startsWith("<@&") ?? false;
      await channel.send({
        components: [
          box(trialText(job, review.userId) + (review.ping ? `\n\n${review.ping}` : "")),
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`app-remind-more:${key.slice("trial-review:".length)}`).setStyle(ButtonStyle.Secondary).setLabel(timeSpan(trialMs, "more ")),
          ),
        ],
        flags: cardFlags,
        allowedMentions: { users: isRole ? [] : ids, roles: isRole ? ids : [] },
      });
    } catch (error) {
      setValue(key, value);
      console.error("Trial review reminder failed", brief(error));
    }
  }
}

export function applyForm(key: string): ModalBuilder {
  const job = position(key);
  return new ModalBuilder()
    .setCustomId(`apply-form:${key}`)
    .setTitle(`Apply as ${job.label}`)
    .addLabelComponents(
      ...questions.map((question) => {
        const input = new TextInputBuilder()
          .setCustomId(question.id)
          .setStyle(question.style)
          .setMaxLength(question.max)
          .setRequired(question.required);
        const label = new LabelBuilder().setLabel(question.label).setTextInputComponent(input);
        if (question.id === "experience") {
          label.setDescription(job.experience);
        }
        if (question.id === "availability") {
          input.setPlaceholder("For example: your time zone, evenings and weekends");
        }
        if (question.id === "links") {
          input.setPlaceholder("Portfolio, GitHub, YouTube, screenshots");
        }
        return label;
      }),
    );
}

export const applicationsFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("applications")
        .setDescription(`${rankNames.admin} and up: open or close a job application`)
        .setContexts(InteractionContextType.Guild)
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
        .addStringOption((o) =>
          o.setName("action").setDescription("Open or close").setRequired(true)
            .addChoices({ name: "Open", value: "open" }, { name: "Close", value: "close" }),
        )
        .addStringOption((o) =>
          o.setName("job").setDescription("Which job").setRequired(true)
            .addChoices(...Object.entries(positions).map(([key, job]) => ({ name: job.label, value: key }))),
        )
        .toJSON(),
      async execute(interaction) {
        const actor = actingMember(interaction);
        requireAdmin(actor, "/applications");
        const key = interaction.options.getString("job", true);
        const job = position(key);
        const open = interaction.options.getString("action", true) === "open";
        // the card refresh and the log can take longer than discord's 3 seconds
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        setValue(`apps-closed:${key}`, open ? "" : "1");
        await refreshCard(interaction.client, "applications");
        await modLog(
          interaction.client,
          open ? accents.green : accents.grey,
          `Applications ${open ? "opened" : "closed"}: ${job.label}`,
          `By: ${userLine(actor.id, actor.user.tag)}\nOpen now: ${openJobs()}`,
        );
        await interaction.editReply(`${job.label} applications are now ${open ? "open" : "closed"}. Open now: ${openJobs()}.`);
      },
    },
  ],
  components: [
    {
      prefix: "apply",
      async execute(interaction, [key = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const member = actingMember(interaction);
        const job = position(key);
        await dropDeadPending(interaction.client, member.id, key);
        checkCanApply(member, key, job);
        await interaction.showModal(applyForm(key));
      },
    },
    {
      prefix: "apply-form",
      async execute(interaction, [key = ""]) {
        if (!interaction.isModalSubmit()) {
          return;
        }
        const member = actingMember(interaction);
        const job = position(key);
        // the dead-card check and the review post can take longer than discord's 3 seconds
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const answers: Answers = {
          username: interaction.fields.getTextInputValue("username"),
          availability: interaction.fields.getTextInputValue("availability"),
          experience: interaction.fields.getTextInputValue("experience"),
          why: interaction.fields.getTextInputValue("why"),
          links: interaction.fields.getTextInputValue("links"),
          tag: member.user.tag,
          joinedAt: member.joinedTimestamp,
          createdAt: member.user.createdTimestamp,
        };
        await dropDeadPending(interaction.client, member.id, key);
        // no await between the check and the insert, so two forms at once can't both get in
        checkCanApply(member, key, job);
        const id = run(
          "INSERT INTO applications (user_id, position, answers, status, created_at) VALUES (?, ?, ?, 'pending', ?)",
          member.id,
          key,
          JSON.stringify(answers),
          Date.now(),
        );
        // a pending row without a review post would leave the applicant "still being reviewed" forever.
        let message;
        try {
          const review = await interaction.client.channels.fetch(channels.recruitingReview);
          if (!review?.isSendable()) {
            throw new Error("Applications review channel is not available");
          }
          message = await review.send({
            components: [reviewCard(application(id))],
            flags: cardFlags,
            allowedMentions: { parse: [] },
          });
        } catch (error) {
          console.error("Application post failed", brief(error));
          run("DELETE FROM applications WHERE id = ?", id);
          throw new UserError("Applications are not available right now. Please try again later.");
        }
        // a send slower than a minute: a new press dropped the row meanwhile, so the card could never be decided
        if (changes("UPDATE applications SET message_id = ? WHERE id = ?", message.id, id) === 0) {
          await message.delete().catch(() => undefined);
          throw new UserError("Something went wrong, please send it again.");
        }
        await interaction.editReply(`Thanks! Your **${job.label}** application is sent.\nYou get the answer by DM, so keep your DMs open.`);
      },
    },
    {
      prefix: "app-decide",
      async execute(interaction, [action = "", rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const actor = actingMember(interaction);
        if (!isAdmin(actor)) {
          throw new UserError(`Only ${rankNames.admin} and up can decide on applications.`);
        }
        const app = application(Number(rawId));
        if (app.status !== "pending") {
          throw new UserError("This application was already decided.");
        }
        const job = appJob(app.position);
        if (!job.role && action === "accept") {
          throw new UserError(`${job.label} isn't set up any more, so this can only be declined.`);
        }
        if (job.role && !outranksRole(actor, job.role)) {
          throw new UserError(`Only members above ${job.label} can decide on this application.`);
        }
        if (job.staff && !outranksRole(actor, roles.staff)) {
          throw new UserError("Only members above the Staff role can decide on staff applications.");
        }
        const accepted = action === "accept";
        if (accepted && gulagRecord(app.user_id)) {
          throw new UserError("This member is in Jail. Release them first, or decline.");
        }
        if (accepted && isRaidMember(app.user_id)) {
          throw new UserError("The raid guard is holding this member back. Let them in with /raid first, or decline.");
        }
        // the lookup below can take longer than discord's 3 seconds for an answer, so the press is answered first
        await interaction.deferUpdate();
        // only Unknown Member means they left; anything else (discord down) must not be read as gone
        const applicant = await fetchOrGone(actor.guild, app.user_id);
        // they may have joined the team another way while the app waited
        if (accepted && job.staff && applicant && onTeam(applicant)) {
          throw new UserError("This member is already on the staff team. Decline instead.");
        }
        // claim the decision before any change is made, so Accept and Decline pressed together can't both win.
        const now = Date.now();
        const claimed = changes(
          "UPDATE applications SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
          accepted ? "accepted" : "declined",
          actor.id,
          now,
          app.id,
        );
        if (claimed !== 1) {
          throw new UserError("This application was just decided.");
        }
        const trial = accepted && job.staff && trialMs > 0;
        if (trial) {
          // saved now with the default (ping the decider), so the reminder exists even if nobody uses the menu.
          const review: TrialReview = { at: now + trialMs, userId: app.user_id, job: app.position, ping: `<@${actor.id}>` };
          setValue(`trial-review:${app.id}`, JSON.stringify(review));
        }
        let roleOk = true;
        if (accepted && applicant) {
          const given = job.staff ? [job.role, roles.staff, roles.staffDivider] : [job.role];
          // non-fatal: the decision is already saved, so the DM, card and log must still go out.
          // one role per call: a list add rewrites the whole role list from a cache that can be behind
          for (const role of given) {
            roleOk = (await applicant.roles.add(role, `Application #${app.id} accepted by ${actor.user.tag}`).then(() => true, () => false)) && roleOk;
          }
        }
        const roleNote = roleOk ? "" : "\nThe roles could not be given, please give them by hand.";
        const dm = accepted
          ? job.welcome
          : `## Thanks for applying\nYou applied as **${job.label}** on ${theme.serverName}.\nSorry, you were not picked this time.\n${reapplyMs > 0 ? `You can apply again in ${timeSpan(reapplyMs)}.` : "You can apply again any time."}`;
        let dmNote = "\nThe applicant has left the server, no DM sent.";
        if (applicant) {
          dmNote = await applicant
            .send({ components: [box(dm)], flags: cardFlags })
            .then(() => "\nDM sent to the applicant.")
            .catch(() => "\nDM failed (closed DMs), please tell the applicant yourself.");
        }
        let announceNote = "";
        if (trial && applicant) {
          const changelog = await interaction.client.channels.fetch(channels.staffChangelog).catch(() => null);
          const posted = changelog?.isSendable()
            ? await changelog
                .send({
                  components: [box(`## Welcome to the team 👋\nPlease welcome <@${applicant.id}> as our new **${job.label}**.\nSay hi in <#${channels.teamChat}>!`)],
                  flags: cardFlags,
                  allowedMentions: { users: [applicant.id] },
                })
                .then(() => true, () => false)
            : false;
          announceNote = posted ? "" : `\nThe welcome post in <#${channels.staffChangelog}> failed, please post it by hand.`;
        }
        // nobody to rank when they already left the server
        const username = (JSON.parse(app.answers) as Partial<Answers>).username ?? "";
        const rankNote = trial && applicant && accounts.platform && username ? `\nOn ${accounts.platform}: give **${cardText(username)}** the ${job.label} rank by hand, if that job has one there.` : "";
        // a review card deleted meanwhile must not cost the log line, the decision already happened
        await interaction.editReply({
          components: [reviewCard(application(app.id), dmNote + roleNote + announceNote + rankNote), ...(trial ? [reminderRow(app.id, "me")] : [])],
          flags: cardFlags,
          allowedMentions: { parse: [] },
        }).catch((error: unknown) => console.error("Application card update failed", brief(error)));
        await modLog(
          interaction.client,
          accepted ? accents.green : accents.red,
          accepted ? "Application accepted" : "Application declined",
          `Application #${app.id}: ${job.label}\nApplicant: ${userLine(app.user_id)}\nBy: ${userLine(actor.id, actor.user.tag)}` +
            (accepted && applicant ? (roleOk ? `\nRole given: <@&${job.role}>` : roleNote) : "") +
            rankNote,
        );
      },
    },
    {
      prefix: "app-remind",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isStringSelectMenu()) {
          return;
        }
        const actor = actingMember(interaction);
        if (!isAdmin(actor)) {
          throw new UserError(`Only ${rankNames.admin} and up can change the reminder.`);
        }
        const app = application(Number(rawId));
        if (app.status !== "accepted" || !position(app.position).staff || trialMs === 0) {
          throw new UserError("This application has no trial reminder.");
        }
        const key = `trial-review:${app.id}`;
        const saved = getValue(key);
        const at = saved ? (JSON.parse(saved) as TrialReview).at : (app.decided_at ?? 0) + trialMs;
        const choice = interaction.values[0] ?? "none";
        if (choice === "none") {
          run("DELETE FROM kv WHERE key = ?", key);
        } else {
          if (at <= Date.now()) {
            throw new UserError("The trial reminder was already posted.");
          }
          const review: TrialReview = { at, userId: app.user_id, job: app.position, ping: choice === "admins" ? `<@&${roles.admin}>` : `<@${actor.id}>` };
          setValue(key, JSON.stringify(review));
        }
        await interaction.update({
          components: [...interaction.message.components.slice(0, -1), reminderRow(app.id, choice)],
          allowedMentions: { parse: [] },
        });
      },
    },
    {
      prefix: "app-remind-more",
      async execute(interaction, [rawId = ""]) {
        if (!interaction.isButton()) {
          return;
        }
        const actor = actingMember(interaction);
        if (!isAdmin(actor)) {
          throw new UserError(`Only ${rankNames.admin} and up can give more time.`);
        }
        // trials turned off since this reminder went out: more time would remind again right away
        if (trialMs === 0) {
          throw new UserError("Trials are turned off.");
        }
        const app = application(Number(rawId));
        const job = position(app.position);
        const at = Date.now() + trialMs;
        // the next reminder pings whoever gave the extra time.
        const review: TrialReview = { at, userId: app.user_id, job: app.position, ping: `<@${actor.id}>` };
        setValue(`trial-review:${app.id}`, JSON.stringify(review));
        await interaction.update({
          components: [box(`${trialText(job, app.user_id)}\n\n<@${actor.id}> gave ${timeSpan(trialMs, "more ")}. Next reminder ${timestamp(at)}.`)],
          allowedMentions: { parse: [] },
        });
      },
    },
  ],
  register(client) {
    registerCard(jobsCard);
    client.once(Events.ClientReady, () => {
      every(10 * 60_000, "trial reviews", () => remindTrials(client));
    });
  },
};
