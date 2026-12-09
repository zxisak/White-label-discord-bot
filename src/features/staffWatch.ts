// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { Events, type GuildMember, type PartialGuildMember } from "discord.js";
import { accents } from "../cards.ts";
import { listen } from "../events.ts";
import { roles } from "../guild.ts";
import { modLog, userLine } from "../modLog.ts";
import { staffRanks } from "../permissions.ts";
import type { Feature } from "../types.ts";

// ranks are set by hand, so the Staff role (staff channels, tickets) and the rank can drift apart.
// warn in staff-logs the moment someone has the Staff role without a rank, or a staff rank without the Staff role.
function problem(member: GuildMember | PartialGuildMember): string {
  const hasStaff = member.roles.cache.has(roles.staff);
  const hasRank = staffRanks.some((id) => member.roles.cache.has(id));
  if (hasStaff && !hasRank) {
    return "has the Staff role but no staff rank, so they can still see staff channels and tickets. Remove the Staff role or give a rank.";
  }
  if (hasRank && !hasStaff) {
    return "has a staff rank but no Staff role, so they can't see staff channels. Give the Staff role or remove the rank.";
  }
  return "";
}

export const staffWatchFeature: Feature = {
  register(client) {
    listen(client, Events.GuildMemberUpdate, async (before, after) => {
      const now = problem(after);
      // only when it newly goes wrong (a partial "before" has no reliable roles, so it counts as fine).
      if (!now || (!before.partial && problem(before) === now)) {
        return;
      }
      await modLog(client, accents.gold, "Staff roles don't match", `Member: ${userLine(after.id, after.user.tag)}\nThis member ${now}`);
    });
  },
};
