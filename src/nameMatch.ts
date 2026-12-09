// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
type MatchRule = "exact" | "edit" | "scattered";

export interface NameMatch {
  rule: MatchRule;
  span: string;
  // a close spelling hits real names (hitler -> whitley, himmler -> heinrich hiller), so it only logs
  logOnly?: true;
}

const lookalikes: Record<string, string> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "ї": "i", "к": "k", "м": "m", "н": "h",
  "т": "t", "в": "b", "д": "d", "г": "r", "л": "l", "ѕ": "s", "ј": "j", "ԁ": "d", "ɡ": "g", "ı": "i", "ø": "o",
  "һ": "h", "ԝ": "w", "ӏ": "l", "ɑ": "a",
  "α": "a", "β": "b", "ε": "e", "η": "h", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x",
  "ß": "s", "æ": "ae", "œ": "oe", "đ": "d", "ł": "l",
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "6": "g", "7": "t", "8": "b", "9": "g",
  "@": "a", "$": "s", "!": "i", "|": "i", "€": "e", "£": "l", "+": "t",
  // small caps and regional indicator letters have no nfkd form, so they would just vanish
  "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ꜰ": "f", "ɢ": "g", "ʜ": "h", "ɪ": "i", "ᴊ": "j", "ᴋ": "k", "ʟ": "l", "ᴍ": "m",
  "ɴ": "n", "ᴏ": "o", "ᴘ": "p", "ʀ": "r", "ꜱ": "s", "ᴛ": "t", "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z",
  ...Object.fromEntries(Array.from({ length: 26 }, (_, index) => [String.fromCodePoint(0x1f1e6 + index), String.fromCharCode(97 + index)])),
};

const invisibleMarks = new RegExp("[\\u0300-\\u036f\\u200b-\\u200f\\u2060\\ufeff]", "g");

/** allScripts: keep letters of every script (for an entry written in one). off: only a-z, so "hit中ler" is still "hitler" */
export function normalizeName(input: string, allScripts = false): string {
  const folded = input
    .normalize("NFKD")
    .replace(invisibleMarks, "")
    .toLowerCase();
  let mapped = "";
  for (const char of folded) {
    mapped += lookalikes[char] ?? char;
  }
  // a capital I and a small l look the same in discord's font, so both sides read l as i
  return mapped.replace(allScripts ? /[^\p{L}]/gu : /[^a-z]/gu, "").replace(/(.)\1+/gu, "$1").replaceAll("l", "i");
}

/** splits on anything that isn't a letter, digit, mark or lookalike, and on camelCase */
function words(raw: string): string[] {
  return raw.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").split(/[^\p{L}\p{N}\p{M}@$!|€£+\u200b-\u200f\u2060\ufeff\u{1f1e6}-\u{1f1ff}]+/u);
}

function editAllowance(length: number): number {
  return length >= 9 ? 2 : length >= 5 ? 1 : 0;
}

const scatteredMinLength = 7;
const scatteredExtraSpan = 2;
const substringMinLength = 5;
const wholeNameMinLength = 4;

// chinese, japanese and korean names are 2 to 4 characters and written without spaces
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** the shortest entry that's allowed, for an entry already run through normalizeName(entry, true) */
export const entryMinLength = (entry: string): number => (cjk.test(entry) ? 2 : wholeNameMinLength);
/** letters as a reader counts them: nfkd splits a korean syllable into 2 or 3 jamo */
export const entrySize = (entry: string): number => (cjk.test(entry) ? [...entry.normalize("NFC")].length : entry.length);

function osaDistance(a: string, b: string): number {
  const cols = b.length + 1;
  // a typed array: /namelist scan runs this for every member and every entry
  const d = new Int32Array((a.length + 1) * cols);
  for (let j = 0; j < cols; j += 1) d[j] = j;
  for (let i = 0; i <= a.length; i += 1) d[i * cols] = i;
  const at = (i: number, j: number): number => d[i * cols + j] ?? 0;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      d[i * cols + j] = best;
    }
  }
  return at(a.length, b.length);
}

function scatteredSpan(entry: string, name: string): string | null {
  const limit = entry.length + scatteredExtraSpan;
  for (let start = 0; start < name.length; start += 1) {
    if (name[start] !== entry[0]) {
      continue;
    }
    let at = start;
    let matched = 1;
    for (let next = start + 1; next < name.length && matched < entry.length && next - start < limit; next += 1) {
      if (name[next] === entry[matched]) {
        matched += 1;
        at = next;
      }
    }
    if (matched === entry.length && at - start + 1 <= limit) {
      return name.slice(start, at + 1);
    }
  }
  return null;
}

export function matchEntry(rawEntry: string, rawName: string): NameMatch | null {
  // an entry in cyrillic, greek or japanese keeps those letters; a latin one ignores letters from other scripts
  const wide = /[^a-z]/u.test(normalizeName(rawEntry, true));
  const entry = normalizeName(rawEntry, wide);
  const name = normalizeName(rawName, wide);
  const wideScript = cjk.test(entry);
  const size = entrySize(entry);
  if (size < entryMinLength(entry) || name === "") {
    return null;
  }
  if (name === entry) {
    return { rule: "exact", span: name };
  }
  if (size < (wideScript ? 2 : substringMinLength)) {
    return null;
  }
  const at = name.indexOf(entry);
  if (at >= 0) {
    // a short entry inside a longer word can be innocent ("stalin" in "kristalina"), so that only logs,
    // but as a word of its own ("hitler_fan", "Adolf Hitler", "HitlerFan") or words in a row ("pol pot fan") it acts
    const parts = words(rawName).map((part) => normalizeName(part, wide)).filter((part) => part !== "");
    const own = parts.some((_, start) => {
      let joined = "";
      for (const part of parts.slice(start)) {
        joined += part;
        if (joined.length >= entry.length) {
          return joined === entry;
        }
      }
      return false;
    });
    // cjk has no spaces to make it a word of its own, a 3 character name is already as specific as a long latin one
    return size < (wideScript ? 3 : 8) && !own ? { rule: "exact", span: entry, logOnly: true } : { rule: "exact", span: entry };
  }
  const allowance = editAllowance(size);
  let logOnlyEdit: NameMatch | null = null;
  edit: for (let start = 0; start < name.length; start += 1) {
    for (let length = entry.length - allowance; length <= entry.length + allowance; length += 1) {
      if (length > 0 && start + length <= name.length) {
        const window = name.slice(start, start + length);
        if (osaDistance(entry, window) <= allowance) {
          // an edit only logs, so a scattered hit (which can act) still gets its turn
          logOnlyEdit = { rule: "edit", span: window, logOnly: true };
          break edit;
        }
      }
    }
  }
  if (entry.length >= scatteredMinLength) {
    const span = scatteredSpan(entry, name);
    if (span !== null) {
      return { rule: "scattered", span };
    }
  }
  return logOnlyEdit;
}
