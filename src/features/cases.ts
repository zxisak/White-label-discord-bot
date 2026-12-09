// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type Client,
  type ContainerBuilder,
  type GuildMember,
} from "discord.js";
import { accents, card, cardFlags, cardText, codeBlock, text, timestamp, truncate } from "../cards.ts";
import {
  addCase,
  appealProblem,
  caseCount,
  casesOf,
  decideAppeal,
  decideProblem,
  getCase,
  kindLabels,
  openAppeal,
  reopenAppeal,
  sameTimeout,
  setCaseReason,
  withdrawAppeal,
  type Case,
} from "../cases.ts";
import { brief } from "../events.ts";
import { channels, optionalIds, rankNames } from "../guild.ts";
import { gulagRecord } from "../gulagStore.ts";
import { modLog, userLine } from "../modLog.ts";
import { maskText } from "../pii.ts";
import { actingMember, isAdmin, isStaff } from "../permissions.ts";
import { UserError, type Feature } from "../types.ts";
import { checkRelease, fetchOrGone, madeByHigherRank, outranksMember, release } from "./gulag.ts";
import { removeWarning } from "./warn.ts";
import { theme } from "../theme.ts";

const pageSize = 10;

function staffOnly(interaction: Parameters<typeof actingMember>[0]): GuildMember {
  const actor = actingMember(interaction);
  // checked here too: default permissions can be changed in the server settings
  if (!isStaff(actor)) {
    throw new UserError(`Only ${rankNames.moderator} and up can use this.`);
  }
  return actor;
}

function mustCase(id: number): Case {
  const found = getCase(id);
  if (!found) {
    throw new UserError(`There is no case #${id}.`);
  }
  return found;
}

const who = (id: string | null): string => (id ? `<@${id}>` : "unknown");

function appealLine(entry: Case): string {
  if (entry.appeal_status === null) {
    return "";
  }
  if (entry.appeal_status === "open") {
    return `Appeal: open since ${timestamp(entry.appealed_at ?? entry.created_at)}`;
  }
  return `Appeal: ${entry.appeal_status} by ${who(entry.decided_by)} ${timestamp(entry.decided_at ?? entry.created_at)}`;
}

export function caseText(entry: Case): string {
  return [
    `### Case #${entry.id}: ${kindLabels[entry.kind]}`,
    `Member: ${userLine(entry.user_id)}`,
    `By: ${who(entry.moderator_id)}`,
    `When: ${timestamp(entry.created_at, "f")}`,
    // another mod bot's reason can quote a member, and a ``` in it would open the appeal text below
    `Reason: ${truncate(cardText(entry.reason), 1000)}`,
    appealLine(entry),
    entry.appeal_text ? `Appeal text:\n${codeBlock(maskText(entry.appeal_text), 1000)}` : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

function appealCard(entry: Case, result = ""): ContainerBuilder {
  const accent = entry.appeal_status === "accepted" ? accents.green : entry.appeal_status === "denied" ? accents.grey : accents.gold;
  const lines = [
    `### Appeal for case #${entry.id}`,
    `Member: ${userLine(entry.user_id)}`,
    `Case: ${kindLabels[entry.kind]} by ${who(entry.moderator_id)}, ${timestamp(entry.created_at, "f")}`,
    `Reason: ${truncate(cardText(entry.reason), 1000)}`,
    `Why it should be undone:\n${codeBlock(maskText(entry.appeal_text ?? ""), 1000)}`,
  ];
  if (entry.appeal_status === "accepted" || entry.appeal_status === "denied") {
    lines.push(`**${entry.appeal_status === "accepted" ? "Accepted" : "Denied"}** by ${who(entry.decided_by)}${result ? `: ${result}` : ""}`);
  }
  const box = card(accent).addTextDisplayComponents(text(lines.join("\n")));
  if (entry.appeal_status === "open") {
    box.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`appeal:accept:${entry.id}`).setStyle(ButtonStyle.Success).setLabel("Accept"),
        new ButtonBuilder().setCustomId(`appeal:deny:${entry.id}`).setStyle(ButtonStyle.Danger).setLabel("Deny"),
      ),
    );
  }
  return box;
}

async function postAppeal(client: Client, entry: Case): Promise<void> {
  const channelId = optionalIds.appealsChannel || channels.modChat;
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isSendable()) {
    console.error("Appeals channel is not available");
    throw new UserError("Appeals can't be sent right now. Try again later.");
  }
  await channel.send({ components: [appealCard(entry)], flags: cardFlags, allowedMentions: { parse: [] } });
}

/** who may decide an appeal, accept or deny: jail like /release, the rest like /warn remove (someone else's case is for Admin and up) */
async function checkDecide(actor: GuildMember, entry: Case): Promise<void> {
  if (entry.kind === "jail") {
    if (gulagRecord(entry.user_id)?.since === entry.created_at) {
      await checkRelease(actor, entry.user_id);
    } else if (await madeByHigherRank(actor, entry.moderator_id)) {
      throw new UserError(`This case was made by a higher rank (<@${entry.moderator_id}>). Ask them or ${rankNames.admin} and up to decide.`);
    }
    return;
  }
  if (isAdmin(actor)) {
    return;
  }
  if (entry.moderator_id !== null && entry.moderator_id !== actor.client.user.id) {
    throw new UserError(`This case was made by <@${entry.moderator_id}>. Only ${rankNames.admin} and up can decide an appeal of another staff member's case.`);
  }
  // covers members promoted since the case
  const punished = await fetchOrGone(actor.guild, entry.user_id);
  if (punished && !outranksMember(actor, punished)) {
    throw new UserError("You can only decide appeals of members whose top role is below yours.");
  }
}

/** undoes what can still be undone, Discord steps first so a failure there leaves the warning as it was; member = what the member is told */
async function undo(client: Client, actor: GuildMember, entry: Case): Promise<{ staff: string; member: string[] }> {
  const staff: string[] = [];
  const member: string[] = [];
  const note = `Appeal accepted (case #${entry.id})`;
  if (entry.kind === "jail") {
    // a later jail is a new case, this appeal must not free them from that one
    if (gulagRecord(entry.user_id)?.since === entry.created_at) {
      await release(client, actor.guild, entry.user_id, actor.id, note);
      staff.push("released from Jail");
      member.push("you are out of Jail");
    } else {
      staff.push("not in Jail for this case any more");
    }
  }
  if (entry.kind === "timeout") {
    const punished = await actor.guild.members.fetch(entry.user_id).catch(() => null);
    if (!punished) {
      staff.push("not on the server, timeout not touched");
    } else if (!punished.isCommunicationDisabled()) {
      staff.push("timeout already over");
    } else if (!sameTimeout(entry.until, punished.communicationDisabledUntilTimestamp)) {
      staff.push("a later timeout is running, not touched");
    } else if (!punished.moderatable) {
      throw new UserError(`${theme.botName} can't lift this timeout (their role is too high).`);
    } else {
      await punished.timeout(null, note);
      staff.push("timeout lifted");
      member.push("the timeout is lifted");
    }
  }
  if (entry.warning_id !== null) {
    const removed = removeWarning(entry.warning_id, actor.id);
    staff.push(removed ? "warning removed" : "warning was already removed");
    if (removed) {
      member.push("the warning is removed");
    }
  }
  return { staff: staff.join(", "), member };
}

async function decide(interaction: Parameters<NonNullable<Feature["components"]>[number]["execute"]>[0], id: number, accept: boolean): Promise<void> {
  if (!interaction.isButton()) {
    return;
  }
  const actor = staffOnly(interaction);
  // the card gets rewritten below, so the button must sit on an appeal card and not some other message
  // either channel: a card posted before appealsChannel was set or removed still has working buttons
  if (![optionalIds.appealsChannel, channels.modChat].includes(interaction.channelId)) {
    throw new UserError("Use the buttons on the appeal card.");
  }
  const entry = mustCase(id);
  const problem = decideProblem(entry, actor.id, isAdmin(actor));
  if (problem) {
    throw new UserError(problem);
  }
  // the rank checks fetch members, that can outlast discord's 3 s
  await interaction.deferUpdate();
  // deny is final too, so a rank that couldn't accept can't deny either
  await checkDecide(actor, entry);
  if (!decideAppeal(id, accept ? "accepted" : "denied", actor.id, Date.now())) {
    throw new UserError("This appeal was already decided.");
  }
  let result = { staff: "kept", member: [] as string[] };
  if (accept) {
    try {
      result = await undo(interaction.client, actor, entry);
    } catch (error) {
      reopenAppeal(id, actor.id);
      throw error;
    }
  }
  // the decision is saved, a card deleted meanwhile must not stop the dm and the log below
  await interaction.editReply({ components: [appealCard(mustCase(id), result.staff)], flags: cardFlags, allowedMentions: { parse: [] } }).catch((error: unknown) => console.error("Appeal card update failed", brief(error)));
  const message = !accept
    ? `Your appeal for case #${id} was denied.`
    : result.member.length > 0
      ? `Your appeal for case #${id} was accepted: ${result.member.join(" and ")}.`
      : `Your appeal for case #${id} was accepted.`;
  const delivered = await interaction.client.users.send(entry.user_id, { content: message, allowedMentions: { parse: [] } }).then(
    () => true,
    () => false,
  );
  await modLog(
    interaction.client,
    accept ? accents.green : accents.grey,
    `Appeal for case #${id} ${accept ? "accepted" : "denied"}`,
    `Member: ${userLine(entry.user_id)}\nBy: ${userLine(actor.id, actor.user.tag)}\nResult: ${result.staff}${delivered ? "" : "\nDM could not be delivered"}`,
  );
}

function caseId(interaction: ChatInputCommandInteraction): number {
  return interaction.options.getInteger("id", true);
}

const staffCommand = (name: string, description: string) =>
  new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setContexts(InteractionContextType.Guild)
    // shown to people who can time out members (most servers give that to every mod). the bot still checks the staff rank itself
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers);

export const casesFeature: Feature = {
  chatCommands: [
    {
      data: staffCommand("case", "Show one mod case")
        .addIntegerOption((option) => option.setName("id").setDescription("Case number").setRequired(true).setMinValue(1))
        .toJSON(),
      async execute(interaction) {
        staffOnly(interaction);
        const entry = mustCase(caseId(interaction));
        await interaction.reply({
          components: [card(accents.brand).addTextDisplayComponents(text(caseText(entry)))],
          flags: cardFlags | MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      },
    },
    {
      data: staffCommand("modlogs", "List the mod cases of a member, newest first")
        .addUserOption((option) => option.setName("member").setDescription("Member").setRequired(true))
        .addIntegerOption((option) => option.setName("page").setDescription("Page, 10 cases each").setMinValue(1))
        .toJSON(),
      async execute(interaction) {
        staffOnly(interaction);
        const user = interaction.options.getUser("member", true);
        const page = interaction.options.getInteger("page") ?? 1;
        const total = caseCount(user.id);
        const pages = Math.max(1, Math.ceil(total / pageSize));
        const rows = casesOf(user.id, pageSize, (page - 1) * pageSize);
        const lines = rows.map(
          (row) =>
            `**#${row.id}** ${kindLabels[row.kind]} ${timestamp(row.created_at, "d")} by ${who(row.moderator_id)}: ${truncate(cardText(row.reason), 120)}` +
            (row.appeal_status ? ` (appeal ${row.appeal_status})` : ""),
        );
        await interaction.reply({
          content: truncate(
            total === 0
              ? `${user.tag} has no cases.`
              : rows.length === 0
                ? `${user.tag} has ${total} case(s), there is no page ${page}.`
                : `Cases of ${user.tag} (${total}, page ${page} of ${pages}):\n${lines.join("\n")}`,
            1900,
          ),
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
      },
    },
    {
      data: staffCommand("note", "Add a private staff note to a member (they are not told)")
        .addUserOption((option) => option.setName("member").setDescription("Member").setRequired(true))
        .addStringOption((option) => option.setName("text").setDescription("The note").setRequired(true).setMaxLength(1000))
        .toJSON(),
      async execute(interaction) {
        const actor = staffOnly(interaction);
        const user = interaction.options.getUser("member", true);
        const note = interaction.options.getString("text", true).trim();
        const id = addCase("note", user.id, actor.id, note);
        // the log can be slow, the reply goes first
        await interaction.reply({ content: `Note saved as case #${id}.`, flags: MessageFlags.Ephemeral });
        await modLog(
          interaction.client,
          accents.blue,
          `Note added (case #${id})`,
          `Member: ${userLine(user.id, user.tag)}\nBy: ${userLine(actor.id, actor.user.tag)}\nNote: ${truncate(cardText(note), 1000)}`,
        );
      },
    },
    {
      data: staffCommand("reason", "Change the reason of a mod case")
        .addIntegerOption((option) => option.setName("id").setDescription("Case number").setRequired(true).setMinValue(1))
        .addStringOption((option) => option.setName("text").setDescription("New reason").setRequired(true).setMaxLength(1000))
        .toJSON(),
      async execute(interaction) {
        const actor = staffOnly(interaction);
        const entry = mustCase(caseId(interaction));
        const reason = interaction.options.getString("text", true).trim();
        // same rule as /warn remove: someone else's case is for Admin and up, the bot's and unknown ones are open
        if (entry.user_id === actor.id) {
          throw new UserError("You can't change the reason of your own case.");
        }
        const ownerId = entry.moderator_id;
        if (!isAdmin(actor) && ownerId !== null && ownerId !== actor.id && ownerId !== interaction.client.user.id) {
          throw new UserError(`Only ${rankNames.admin} and up can change the reason of someone else's case.`);
        }
        // like /warn remove: no rewording cases of members at or above your own rank
        const punished = isAdmin(actor) ? null : await fetchOrGone(actor.guild, entry.user_id);
        if (punished && !outranksMember(actor, punished)) {
          throw new UserError("You can only change cases of members whose top role is below yours.");
        }
        setCaseReason(entry.id, reason, interaction.client.user.id);
        await interaction.reply({ content: `Reason of case #${entry.id} changed.`, flags: MessageFlags.Ephemeral });
        await modLog(
          interaction.client,
          accents.gold,
          `Case #${entry.id} reason changed`,
          `Member: ${userLine(entry.user_id)}\nBy: ${userLine(actor.id, actor.user.tag)}\nOld: ${truncate(cardText(entry.reason), 900)}\nNew: ${truncate(cardText(reason), 900)}`,
        );
      },
    },
  ],
  components: [
    {
      prefix: "appeal",
      async execute(interaction, [action = "", rawId = ""]) {
        const id = Number(rawId);
        if (!Number.isInteger(id) || id < 1) {
          return;
        }
        // open and send happen in dms: no guild, and a banned member is not on the server
        if (action === "open" && interaction.isButton()) {
          const problem = appealProblem(getCase(id), interaction.user.id, Date.now());
          if (problem) {
            throw new UserError(problem);
          }
          await interaction.showModal(
            new ModalBuilder()
              .setCustomId(`appeal:send:${id}`)
              .setTitle(`Appeal case #${id}`)
              .addLabelComponents(
                new LabelBuilder()
                  .setLabel("Why should this be undone?")
                  .setTextInputComponent(
                    new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true),
                  ),
              ),
          );
          return;
        }
        if (action === "send" && interaction.isModalSubmit()) {
          const words = interaction.fields.getTextInputValue("text").trim();
          if (words === "") {
            throw new UserError("Write why it should be undone.");
          }
          const now = Date.now();
          const problem = appealProblem(getCase(id), interaction.user.id, now);
          if (problem) {
            throw new UserError(problem);
          }
          // deferred before the row opens: a failed defer would leave an appeal nobody sees and no way to send it again
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          if (!openAppeal(id, interaction.user.id, words, now)) {
            throw new UserError("You already appealed this case.");
          }
          try {
            await postAppeal(interaction.client, mustCase(id));
          } catch (error) {
            // nobody would ever see it, so let them send it again
            withdrawAppeal(id);
            if (!(error instanceof UserError)) {
              console.error("Appeal could not be posted", brief(error));
              throw new UserError("Appeals can't be sent right now. Try again later.");
            }
            throw error;
          }
          await interaction.editReply({ content: "Appeal sent. You get a DM when staff decide." });
          return;
        }
        if (action === "accept" || action === "deny") {
          await decide(interaction, id, action === "accept");
        }
      },
    },
  ],
};
