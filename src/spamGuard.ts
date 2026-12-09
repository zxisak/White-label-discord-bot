// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
type SpamRule = "rapid" | "flood" | "repeat" | "crossChannel";

type SpamEntry = { messageId: string; channelId: string; key: string; at: number };

export type SpamHit = { rule: SpamRule; messages: SpamEntry[]; window: SpamEntry[] };

export const spamLimits = {
  rapidCount: 4,
  rapidWindowMs: 2_000,
  floodCount: 7,
  floodWindowMs: 10_000,
  repeatCount: 4,
  repeatMinLength: 6,
  crossChannelCount: 3,
  repeatWindowMs: 60_000,
  // no longer than the shortest timeout (10 s): after it, messages must not vanish without a word
  quietMs: 10_000,
};

export const spamRuleLabels: Record<SpamRule, string> = {
  rapid: `more than ${spamLimits.rapidCount - 1} messages in ${spamLimits.rapidWindowMs / 1000} seconds`,
  flood: `${spamLimits.floodCount} messages in ${spamLimits.floodWindowMs / 1000} seconds`,
  repeat: `same message ${spamLimits.repeatCount} times in ${spamLimits.repeatWindowMs / 1000} seconds`,
  crossChannel: `same message in ${spamLimits.crossChannelCount} channels within ${spamLimits.repeatWindowMs / 1000} seconds`,
};

const recent = new Map<string, SpamEntry[]>();
const silenced = new Map<string, number>();

export function spamKey(content: string, attachments: string[]): string {
  const text = content
    .normalize("NFKD")
    .replace(/\p{Cf}/gu, "")
    // invisible letters (same set as foldText in pii.ts) and accents would make every copy look new
    .replace(/[\u034f\u115f\u1160\u3164\uffa0\u2800\u0300-\u036f]/gu, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const files = attachments.join("|");
  return files === "" ? text : `${text}#${files}`;
}

export function isSilenced(userId: string, now: number): boolean {
  const until = silenced.get(userId);
  if (until === undefined) {
    return false;
  }
  if (until < now) {
    silenced.delete(userId);
    return false;
  }
  return true;
}

export function trackMessage(userId: string, entry: SpamEntry): SpamHit | null {
  const now = entry.at;
  const list = (recent.get(userId) ?? []).filter((item) => now - item.at <= spamLimits.repeatWindowMs);
  list.push(entry);
  recent.set(userId, list);
  // "gg" or "lol" four times or in three channels is just chat, short stuff only counts for rapid and flood
  if (entry.key.length >= spamLimits.repeatMinLength) {
    const same = list.filter((item) => item.key === entry.key);
    const channelCount = new Set(same.map((item) => item.channelId)).size;
    if (channelCount >= spamLimits.crossChannelCount) {
      return finish(userId, now, "crossChannel", same);
    }
    if (same.length >= spamLimits.repeatCount) {
      return finish(userId, now, "repeat", same);
    }
  }
  const rapid = list.filter((item) => now - item.at <= spamLimits.rapidWindowMs);
  if (rapid.length >= spamLimits.rapidCount) {
    return finish(userId, now, "rapid", rapid);
  }
  const burst = list.filter((item) => now - item.at <= spamLimits.floodWindowMs);
  if (burst.length >= spamLimits.floodCount) {
    return finish(userId, now, "flood", burst);
  }
  return null;
}

function finish(userId: string, now: number, rule: SpamRule, messages: SpamEntry[]): SpamHit {
  const window = (recent.get(userId) ?? messages).filter((item) => now - item.at <= spamLimits.repeatWindowMs);
  recent.delete(userId);
  silenced.set(userId, now + spamLimits.quietMs);
  return { rule, messages, window };
}

export function forgetSpam(now: number): void {
  for (const [userId, list] of recent) {
    if (list.every((item) => now - item.at > spamLimits.repeatWindowMs)) {
      recent.delete(userId);
    }
  }
  for (const [userId, until] of silenced) {
    if (until < now) {
      silenced.delete(userId);
    }
  }
}
