// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
// linear curve: going from level L to L+1 costs 100L + 75 XP
export function xpForNext(level: number): number {
  return 100 * level + 75;
}

export function levelOf(xp: number, curve: (level: number) => number = xpForNext): { level: number; into: number; need: number } {
  let level = 0;
  let rest = Math.max(0, Math.floor(xp));
  while (rest >= curve(level)) {
    rest -= curve(level);
    level += 1;
  }
  return { level, into: rest, need: curve(level) };
}

/** total xp needed to reach a level from 0 */
export function xpToReach(level: number, curve: (level: number) => number = xpForNext): number {
  let sum = 0;
  for (let l = 0; l < level; l += 1) {
    sum += curve(l);
  }
  return sum;
}

// the long vowel mark ー is script "common", without it コーヒー splits into single letters
const noSpaceRun = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ーｰ\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]+/gu;

/**
 * per-word mode: xp for each different word of 3+ letters, but only when the message is mostly letters and digits
 * (so "aaa aaa aaa" spam with symbols in between earns nothing extra). capped per message.
 */
export function wordXp(content: string, perWord: number, cap: number): number {
  // emojis, mentions, timestamps and links aren't words. nfc first: a mac can send korean as loose jamo
  content = content.normalize("NFC").replace(/<a?:\w+:\d+>|<[@#&!]*\d+>|<t:\d+(?::\w)?>|https?:\/\/\S+/gu, " ");
  // marks belong to their letter (hindi vowel signs, accents), else words split and look like symbols
  const wordChars = (content.match(/[\p{L}\p{M}\p{N}]/gu) ?? []).length;
  // unicode emoji don't count against you, other symbols count once per code point
  const symbols = [...content.replace(/[\p{L}\p{M}\p{N}\s\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3]/gu, "")].length;
  if (wordChars <= symbols) {
    return 0;
  }
  // chinese, japanese, thai and co have no spaces, so every 2 characters count as a word there (each pair once)
  const words = new Set<string>();
  for (const run of content.match(noSpaceRun) ?? []) {
    const chars = [...run];
    for (let i = 0; i + 1 < chars.length; i += 2) {
      words.add(chars[i]! + chars[i + 1]!);
    }
  }
  // a word needs a letter, so "111 222 333" earns nothing; each word counts once, so "spam spam spam" is one word.
  // korean words are often two syllables ("안녕"), so hangul counts from two
  for (const word of content.replace(noSpaceRun, " ").match(/[\p{L}\p{M}\p{N}]{2,}/gu) ?? []) {
    if (/\p{L}/u.test(word) && (word.length >= 3 || /^\p{sc=Hangul}+$/u.test(word))) {
      words.add(word.toLowerCase());
    }
  }
  return Math.min(cap, words.size * perWord);
}

const HOUR = 3_600_000;

/** anti-afk: full voice xp for 2 hours of one call, then less and less, none after 6 hours */
export function voiceFactor(msInSession: number): number {
  if (msInSession < 2 * HOUR) {
    return 1;
  }
  return Math.max(0, 1 - (msInSession - 2 * HOUR) / (4 * HOUR));
}

export function progressBar(into: number, need: number, width = 14): string {
  const filled = Math.min(width, Math.max(0, Math.round((into / need) * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

export function rewardLevel(level: number, rewards: readonly number[]): number | undefined {
  return [...rewards].sort((a, b) => b - a).find((reward) => reward <= level);
}
