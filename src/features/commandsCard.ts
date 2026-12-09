// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { Events, InteractionContextType, MessageFlags, SlashCommandBuilder, type GuildMember } from "discord.js";
import { card, cardFlags, divider, text } from "../cards.ts";
import { timeSpan } from "../duration.ts";
import { accounts, channels, forumTags, isOn, rankNames, roleMenuChannel, roles, type OptionalFeature } from "../guild.ts";
import { graceMs, reopenMs } from "../ticketRules.ts";
import { actingMember, isAdmin, isOwner, isStaff, onTeam } from "../permissions.ts";
import { assetFile, headerGallery, refreshAllCards, registerCard } from "../managedCards.ts";
import { theme } from "../theme.ts";
import { linkButtonRow } from "../verifyPrompt.ts";
import type { Feature } from "../types.ts";
import { brief } from "../events.ts";

type Tier = "everyone" | "builder" | "team" | "mod" | "admin" | "owner";

function sections(): string[] {
  return tieredSections().map(([, body]) => body);
}

// a line only shows when its feature is on (guild.json "off")
const when = (feature: OptionalFeature, line: string): string => (isOn(feature) ? line : "");
const section = (title: string, lines: string[]): string => {
  const kept = lines.filter(Boolean);
  return kept.length > 0 ? `${title}\n${kept.join("\n")}` : "";
};

function tieredSections(): [Tier, string][] {
  const tickets = isOn("tickets");
  const [everyone, builder, team, mod, admin, owner] = [
    section("## 👥┃Everyone", [
      "- `/help` your commands",
      when("levels", "- `/rank` your level, `/leaderboard` the top chatters, `/boosters` what gives extra XP, `/levelping` level-up pings on or off"),
      when("links", "- `/links` our links"),
      when("replies", "- `/reply post` a saved answer to a common question (only you see it)"),
      when("reminders", "- `/remind me` a reminder by DM, `/remind list` and `/remind cancel` yours"),
      isOn("roleMenus") && roleMenuChannel ? `- Pick your own roles in <#${roleMenuChannel}>` : "",
      [when("bugReports", "`/bug` report a bug"), when("forum", "`/solved` mark your help post solved")].filter(Boolean).join(", ").replace(/^(?=.)/u, "- "),
      ["- ", when("polls", "`/trivia` trivia scores, "), when("dailyCount", "`/count` daily count winners, "), "`/ping` is the bot alive"].join(""),
      when("tickets", `- Need staff? Press **Open a ticket** in <#${channels.tickets}>. Closed too early? Press **Reopen** in it within ${timeSpan(reopenMs)}`),
      "- Got a warning, Jail or a timeout from the bot? Press **Appeal** in its DM",
    ]),
    section(`## 🎨┃${rankNames.builder}`, [rankNames.builder && when("bugReports", `- Something broken? Make a post in <#${channels.bugReports}>, one per issue`)]),
    section("## 🤝┃Staff team", [
      when("tickets", `- Tickets: **Claim**, **Unclaim**, **Ask to close** (closes itself after ${timeSpan(graceMs)} with no answer), **Close ticket**, **Reopen**`),
      when("forum", "- `/solved` mark any help post solved"),
      when("replies", "- `/reply post` posts a saved answer in the chat (pick a member in **to** to ping them)"),
    ]),
    section(`## 🛡️┃${[rankNames.moderator, rankNames.srMod, rankNames.headMod].filter(Boolean).join(", ")}`, [
      "- `/jail` put someone in Jail (or right-click them, Apps, **Send to Jail**), `/release` let them out",
      "- `/warn add` warn someone, `/warn list` see their warnings, `/warn remove` take one back",
      when("giveaways", "- `/giveaway start`, `end`, `reroll`, `cancel`, `list`"),
      when("eventPosts", "- `/event` make an event"),
      when("polls", "- `/poll create`, `trivia`, `qotd` make a post; `queue`, `stats`, `close`, `delete` manage them"),
      "- `/doxx stats` what the personal info filter caught",
      when("forum", "- `/solved` mark any help post solved"),
      when("replies", "- `/reply save` add or change a saved answer, `/reply delete` remove one, `/reply post` shows it in the chat"),
      "- `/case` one case, `/modlogs` a member's cases, `/note` a private staff note, `/reason` change a case's reason",
      "- Appeals: **Accept** or **Deny** on the appeal card",
      tickets ? "- Tickets: **Claim**, **Unclaim**, **Ask to close**, **Close ticket**, **Reopen**" : "",
    ]),
    section(`## ⚙️┃${rankNames.admin}`, [
      "- `/purge amount` delete messages (pick a member to only delete theirs)",
      "- `/slowmode seconds` slow a channel down (0 = off)",
      when("forum", `- \`/mark\` set a forum post to ${forumTags.planned}, ${forumTags.done} or ${forumTags.declined}`),
      when("applications", "- `/applications` open or close a job on the applications card"),
      when("applications", `- Applications: **Accept** or **Decline** in <#${channels.recruitingReview}>`),
      when("levels", "- `/xp add`, `remove` or `reset` fix someone's XP"),
      when("invites", "- `/invites` tracked invite links"),
      "- `/raid` see or end raid mode (it starts by itself on a join flood)",
    ]),
    section(`## 👑┃${rankNames.owner}`, [when("promo", "- `/promo` ad texts in your DMs"), "- `/namelist` banned names", "- `/doxx test` check a text against the personal info filter", "- `/forget` delete a member's data"]),
  ];
  const all: [Tier, string][] = [["everyone", everyone], ["builder", builder], ["team", team], ["mod", mod], ["admin", admin], ["owner", owner]];
  return all.filter(([, body]) => body !== "");
}

// what one member may use: the same checks the commands themselves run.
function helpSections(member: GuildMember): string[] {
  const allowed: Record<Tier, boolean> = {
    everyone: true,
    builder: isStaff(member) || member.roles.cache.has(roles.builder) || member.roles.cache.has(roles.trialBuilder),
    // trial and helper ranks and builders: mods and up already get tickets in their own section
    team: onTeam(member) && !isStaff(member),
    mod: isStaff(member),
    admin: isAdmin(member),
    owner: isOwner(member), // the owner section's commands only work for the server owner
  };
  return tieredSections().filter(([tier]) => allowed[tier]).map(([, body]) => body);
}

const intro = `All ${theme.botName} commands. Type \`/\` in chat and pick one.`;

function footer(): string {
  return `-# Something not working or missing? Ask in <#${channels.help}>.`;
}

export function commandsCardTexts(): string[] {
  return [intro, ...sections(), footer()];
}

registerCard({
  key: "commands",
  channelId: channels.commands,
  async render() {
    const header = assetFile("header_commands.png");
    const container = card(theme.color);
    if (header) {
      container.addMediaGalleryComponents(headerGallery(header, `${theme.botName} commands`));
    }
    container.addTextDisplayComponents(text(intro));
    for (const [index, section] of sections().entries()) {
      container.addSeparatorComponents(divider(index === 0)).addTextDisplayComponents(text(section));
    }
    container.addSeparatorComponents(divider()).addTextDisplayComponents(text(footer()));
    return { components: [container], files: header ? [header] : [] };
  },
});

// only once linking works (see AGENTS.md), so the card never points at a button that does nothing
if (accounts.linking) registerCard({
  key: "link-account",
  channelId: channels.commands,
  pin: true,
  async render() {
    return {
      components: [
        card(theme.color).addTextDisplayComponents(
          text(
            `## Link your ${accounts.platform} account\nPress **Link my ${accounts.platform} account** and follow the steps.\n\n` +
              "-# Already linked? `/links` shows your link.",
          ),
        ),
        linkButtonRow(),
      ],
      files: [],
    };
  },
});

export const cardsFeature: Feature = {
  chatCommands: [
    {
      data: new SlashCommandBuilder()
        .setName("help")
        .setDescription(`Show the ${theme.botName} commands you can use (only you see it)`)
        .setContexts(InteractionContextType.Guild)
        .toJSON(),
      async execute(interaction) {
        const member = actingMember(interaction);
        const container = card(theme.color).addTextDisplayComponents(
          text(`Here's what you can use with ${theme.botName}, based on your roles. Type \`/\` and pick a command.`),
        );
        for (const section of helpSections(member)) {
          container.addSeparatorComponents(divider()).addTextDisplayComponents(text(section));
        }
        container.addSeparatorComponents(divider()).addTextDisplayComponents(text(footer()));
        await interaction.reply({ components: [container], flags: cardFlags | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      },
    },
  ],
  register(client) {
    client.once(Events.ClientReady, () => {
      refreshAllCards(client).catch((error: unknown) => console.error("Card sync failed", brief(error)));
    });
  },
};
