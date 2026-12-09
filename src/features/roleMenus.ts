// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags, type Guild } from "discord.js";
import { card, text } from "../cards.ts";
import { guildId, roleMenuChannel, roleMenus } from "../guild.ts";
import { gulagRecord } from "../gulagStore.ts";
import { registerCard } from "../managedCards.ts";
import { isRaidMember } from "../raidGuard.ts";
import { actingMember, belowStaff, staffPowers } from "../permissions.ts";
import { theme } from "../theme.ts";
import { UserError, type Feature } from "../types.ts";

/**
 * role menus from guild.json "roleMenus": a card with one button per role, press to take it, press again to drop it.
 * AGENT-ASK(role-menus)
 * Ask: should members pick some roles themselves (pings for events or news, games they play, region, pronouns, colors)?
 *   Which roles go together on one menu, and may they pick more than one on it (region: just one)?
 * Then: make the roles in discord with no permissions at all (tools/discord.ts), below the lowest staff rank role
 *   (and so below the bot's role). Fill in
 *   roleMenus in guild.json: a channel everyone can see but not post in, then up to 5 menus of up to 10 roles, each
 *   with a short label and optionally one emoji. "pickOne": true when only one may be held.
 */

/** why the bot won't give this role, or null when it's fine */
export function roleRefusal(role: { managed: boolean; permissions: bigint } | undefined, place: { belowBot: boolean; belowStaff: boolean }): string | null {
  if (!role) return "it doesn't exist any more";
  if (role.managed) return "it belongs to a bot or to server boosting";
  if ((role.permissions & staffPowers) !== 0n) return "it has moderator or admin permissions";
  if (!place.belowBot) return "it's not below the bot's own role";
  if (!place.belowStaff) return "it's not below every staff rank role, so whoever gets it would be out of the team's reach";
  return null;
}

function refusalFor(guild: Guild, roleId: string): string | null {
  const role = guild.roles.cache.get(roleId);
  const me = guild.members.me;
  return roleRefusal(role && { managed: role.managed, permissions: role.permissions.bitfield }, {
    belowBot: Boolean(role && me && me.roles.highest.comparePositionTo(role) > 0),
    belowStaff: Boolean(role && belowStaff(guild, role)),
  });
}

/** one call per role: discord.js turns a list into a full role set, which could undo a jail that lands at the same time */
export async function applyRoleChange(
  memberRoles: { add(id: string, reason: string): Promise<unknown>; remove(id: string, reason: string): Promise<unknown> },
  change: { add: string[]; remove: string[] },
): Promise<void> {
  for (const id of change.remove) await memberRoles.remove(id, "role menu");
  for (const id of change.add) await memberRoles.add(id, "role menu");
}

/** what pressing a button does: the roles to add and to take away */
export function roleChange(menu: { pickOne: boolean; roles: { id: string }[] }, roleId: string, has: (id: string) => boolean): { add: string[]; remove: string[] } {
  if (has(roleId)) return { add: [], remove: [roleId] };
  const others = menu.pickOne ? menu.roles.map((role) => role.id).filter((id) => id !== roleId && has(id)) : [];
  return { add: [roleId], remove: others };
}

function rows(index: number): ActionRowBuilder<ButtonBuilder>[] {
  const menu = roleMenus[index]!;
  const out: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let at = 0; at < menu.roles.length; at += 5) {
    out.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        menu.roles.slice(at, at + 5).map((role) => {
          const button = new ButtonBuilder().setCustomId(`rolemenu:${index}:${role.id}`).setStyle(ButtonStyle.Secondary).setLabel(role.label);
          return role.emoji ? button.setEmoji(role.emoji) : button;
        }),
      ),
    );
  }
  return out;
}

// two fast presses on a pick-one menu both see the old roles, and the member ends up with two
const busy = new Set<string>();

export const roleMenusFeature: Feature = {
  components: [
    {
      prefix: "rolemenu",
      async execute(interaction, [index = "", roleId = ""]) {
        if (!interaction.isButton()) return;
        const member = actingMember(interaction);
        // the button only names the role: what's allowed comes from guild.json, never from the button
        const menu = roleMenus[Number(index)];
        const entry = menu?.roles.find((role) => role.id === roleId);
        if (!menu || !entry) throw new UserError("This menu was changed. Use the newest one in the channel.");
        if (gulagRecord(member.id) || isRaidMember(member.id)) throw new UserError("You can't pick roles right now.");
        const refusal = refusalFor(member.guild, roleId);
        if (refusal) {
          console.warn(`Role menu: not giving "${entry.label}" (${roleId}), ${refusal}`);
          throw new UserError("That role can't be given right now. Staff can see why in the bot's log.");
        }
        if (busy.has(member.id)) throw new UserError("One moment, your roles are still changing.");
        busy.add(member.id);
        let change: { add: string[]; remove: string[] };
        try {
          // role calls can wait on discord's rate limit past the 3 seconds a reply gets
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          change = roleChange(menu, roleId, (id) => member.roles.cache.has(id));
          await applyRoleChange(member.roles, change);
        } finally {
          busy.delete(member.id);
        }
        const names = (ids: string[]) => ids.map((id) => menu.roles.find((role) => role.id === id)?.label ?? "").join(", ");
        const done = change.add.length > 0 ? `You have **${entry.label}** now.${change.remove.length > 0 ? ` Took away: ${names(change.remove)}.` : ""}` : `Removed **${entry.label}**.`;
        await interaction.editReply({ content: done });
      },
    },
  ],
  register(client) {
    for (const [index, menu] of roleMenus.entries()) {
      registerCard({
        key: `role-menu-${index}`,
        channelId: roleMenuChannel,
        async render() {
          const body = `## ${menu.title}${menu.text ? `\n${menu.text}` : ""}\n-# Press a button to get that role, press it again to drop it.${menu.pickOne ? " You can have one of these." : ""}`;
          return { components: [card(theme.color).addTextDisplayComponents(text(body)), ...rows(index)], files: [] };
        },
      });
    }
    // a wrong role shows in the log at start, not only when a member presses its button
    client.once(Events.ClientReady, async () => {
      const guild = client.guilds.cache.get(guildId);
      if (!guild?.members.me) return;
      const custom = roleMenus.some((menu) => menu.roles.some((role) => role.emoji.startsWith("<")));
      const own = custom ? await client.application?.emojis.fetch().catch(() => null) : null;
      for (const entry of roleMenus.flatMap((menu) => menu.roles)) {
        // a server emoji from another server can't go on a button: discord refuses the whole card
        const emojiId = /^<a?:\w+:(\d+)>$/u.exec(entry.emoji)?.[1];
        if (emojiId && !guild.emojis.cache.has(emojiId) && !own?.has(emojiId)) console.warn(`Role menu role "${entry.label}": its emoji isn't one of this server's, so the menu card can't be posted`);
        const refusal = refusalFor(guild, entry.id);
        if (refusal) console.warn(`Role menu role "${entry.label}" (${entry.id}) won't be given: ${refusal}`);
      }
    });
  },
};
