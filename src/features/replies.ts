// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import {
  InteractionContextType,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  type SlashCommandStringOption,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { card, cardFlags, text } from "../cards.ts";
import { all, changes, one, run } from "../db.ts";
import { actingMember, isStaff, onTeam } from "../permissions.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";

/**
 * saved replies: staff save an answer once ("rules", "how-to-join") and post it with /reply post.
 * starts empty, the owner's team fills it in Discord. no member data: who saved it isn't kept
 */
run("CREATE TABLE IF NOT EXISTS replies (name TEXT PRIMARY KEY, text TEXT NOT NULL, updated_at INTEGER NOT NULL)");

const maxReplies = 100;
const maxLength = 2000;

/** "How to Join" -> "how-to-join". null when nothing usable is left */
export function replyName(input: string): string | null {
  // invisible characters would make two names that look the same
  const name = input.replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase().normalize("NFC").trim().replace(/\s+/gu, "-");
  return /^(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N}-]{1,32}$/u.test(name) ? name : null;
}

function nameOption(interaction: { options: { getString(name: string, required: true): string } }): string {
  const name = replyName(interaction.options.getString("name", true));
  if (!name) throw new UserError("Names are 1 to 32 letters, numbers or dashes, like `how-to-join`.");
  return name;
}

const saved = (name: string): string | undefined => one<{ text: string }>("SELECT text FROM replies WHERE name = ?", name)?.text;

/** saves or replaces one reply. false when the list is full and the name is new */
export function saveReply(name: string, body: string): boolean {
  if (saved(name) === undefined && (one<{ count: number }>("SELECT COUNT(*) AS count FROM replies")?.count ?? 0) >= maxReplies) return false;
  run("INSERT OR REPLACE INTO replies (name, text, updated_at) VALUES (?, ?, ?)", name, body, Date.now());
  return true;
}

function requireStaff(interaction: Parameters<typeof actingMember>[0]): void {
  if (!isStaff(actingMember(interaction))) throw new UserError("Only moderators and up can change saved replies.");
}

const nameField = (description: string) => (option: SlashCommandStringOption) =>
  option.setName("name").setDescription(description).setRequired(true).setMaxLength(32);

export const repliesFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("reply")
        .setDescription("Saved replies for common questions")
        .setContexts(InteractionContextType.Guild)
        .addSubcommand((sub) =>
          sub
            .setName("post")
            .setDescription("Post a saved reply (staff post it in chat, members see it only themselves)")
            .addStringOption((option) => nameField("Which reply")(option).setAutocomplete(true))
            .addUserOption((option) => option.setName("to").setDescription("Ping this member with it (staff only)")),
        )
        .addSubcommand((sub) => sub.setName("save").setDescription("Save a new reply or change one (mods and up)").addStringOption(nameField("Short name, like how-to-join")))
        .addSubcommand((sub) =>
          sub.setName("delete").setDescription("Delete a saved reply (mods and up)").addStringOption((option) => nameField("Which reply")(option).setAutocomplete(true)),
        )
        .toJSON(),
      async autocomplete(interaction) {
        const typed = interaction.options.getFocused().trim().toLowerCase();
        const names = all<{ name: string }>("SELECT name FROM replies WHERE instr(name, ?) > 0 ORDER BY name LIMIT 25", typed);
        await interaction.respond(names.map(({ name }) => ({ name, value: name })));
      },
      async execute(interaction) {
        const member = actingMember(interaction);
        const sub = interaction.options.getSubcommand();
        const name = nameOption(interaction);
        if (sub === "save") {
          requireStaff(interaction);
          const input = new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph).setMaxLength(maxLength).setRequired(true);
          const old = saved(name);
          if (old) input.setValue(old);
          await interaction.showModal(
            new ModalBuilder().setCustomId(`reply-save:${name}`).setTitle(`Saved reply: ${name}`).addLabelComponents(new LabelBuilder().setLabel("The reply").setTextInputComponent(input)),
          );
          return;
        }
        if (sub === "delete") {
          requireStaff(interaction);
          if (changes("DELETE FROM replies WHERE name = ?", name) === 0) throw new UserError(`There's no saved reply called \`${name}\`.`);
          await interaction.reply({ content: `Deleted the saved reply \`${name}\`.`, flags: MessageFlags.Ephemeral });
          return;
        }
        const body = saved(name);
        if (body === undefined) throw new UserError(`There's no saved reply called \`${name}\`. Start typing to see the list.`);
        const team = onTeam(member);
        const to = team ? interaction.options.getUser("to") : null;
        await interaction.reply({
          components: [card(theme.color).addTextDisplayComponents(text(to ? `<@${to.id}>\n${body}` : body))],
          flags: team ? cardFlags : cardFlags | MessageFlags.Ephemeral,
          // a saved "@everyone" pings nobody, only the member picked in "to"
          allowedMentions: { users: to ? [to.id] : [] },
        });
      },
    },
  ],
  components: [
    {
      prefix: "reply-save",
      async execute(interaction, [name = ""]) {
        if (!interaction.isModalSubmit()) return;
        requireStaff(interaction);
        if (!replyName(name)) throw new UserError("That name doesn't work, try /reply save again.");
        if (!saveReply(name, interaction.fields.getTextInputValue("text").trim())) {
          throw new UserError(`There are already ${maxReplies} saved replies. Delete one first with /reply delete.`);
        }
        await interaction.reply({ content: `Saved \`${name}\`. Post it with \`/reply post name:${name}\`.`, flags: MessageFlags.Ephemeral });
      },
    },
  ],
};
