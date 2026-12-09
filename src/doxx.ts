// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { findPii, foldText, scanPii, type PiiKind, type PiiMatch } from "./pii.ts";

type DoxxSignal = "strong" | "weak";

export interface DoxxDecision {
  signal: DoxxSignal;
  remove: boolean;
}

export const signalLabels: Record<DoxxSignal, string> = {
  strong: "validated personal data",
  weak: "possible personal data",
};

// patterns only: checked data is removed, weak data goes to review
export function decideDoxx(matches: PiiMatch[]): DoxxDecision | null {
  if (matches.some((match) => match.strong)) {
    return { signal: "strong", remove: true };
  }
  if (matches.length > 0) {
    return { signal: "weak", remove: false };
  }
  return null;
}

interface BufferedMessage {
  id: string;
  channelId: string;
  content: string;
  at: number;
}

const bufferLimits = { size: 8, windowMs: 2 * 60 * 1000, idleMs: 10 * 60 * 1000 };

const buffers = new Map<string, BufferedMessage[]>();
let lastSweep = 0;

export function rememberMessage(userId: string, entry: BufferedMessage): BufferedMessage[] {
  const earlier = (buffers.get(userId) ?? []).filter((item) => entry.at - item.at <= bufferLimits.windowMs && item.id !== entry.id);
  buffers.set(userId, [...earlier, entry].slice(-bufferLimits.size));
  // everyone who ever chatted would stay in here otherwise, so drop the quiet ones once a minute
  if (entry.at - lastSweep > 60_000) {
    lastSweep = entry.at;
    for (const [id, list] of buffers) {
      if (list.every((item) => entry.at - item.at > bufferLimits.idleMs)) {
        buffers.delete(id);
      }
    }
  }
  return earlier;
}

export function forgetMessages(userId: string): void {
  buffers.delete(userId);
}

interface SplitHit {
  matches: PiiMatch[];
  messageIds: string[];
  /** where each match sits in the current message (folded), so its copy for staff can hide that piece */
  parts: { kind: PiiKind; start: number; end: number }[];
}

// "93.184" then ".216.34" only lines up with nothing in between, so these kinds get a second glued-together pass.
// ibans and ipv6 carry their own checks, so a glued one is no accident either
const gluedKinds = new Set<PiiKind>(["ipv4", "phone", "card", "iban", "ipv6"]);

// longer than any address, phone, card or ip with its words around it
const splitReach = 160;

/** an edit is checked against the messages sent before it, without adding it again. its buffered copy gets the new text, so the next message lines up with that */
export function earlierMessages(userId: string, entry: BufferedMessage): BufferedMessage[] {
  const list = buffers.get(userId) ?? [];
  if (list.length > 0) {
    buffers.set(userId, list.map((item) => (item.id === entry.id ? { ...item, content: entry.content } : item)));
  }
  return list.filter((item) => item.at < entry.at && entry.at - item.at <= bufferLimits.windowMs && item.id !== entry.id);
}

/** the messages sent after an edited one: editing "x" into "his ip 93.184" above ".216.34" completes it too */
export function laterMessages(userId: string, entry: BufferedMessage): BufferedMessage[] {
  return (buffers.get(userId) ?? []).filter((item) => item.at > entry.at && item.at - entry.at <= bufferLimits.windowMs && item.id !== entry.id);
}

export function splitMatches(earlier: BufferedMessage[], current: BufferedMessage, later: BufferedMessage[] = []): SplitHit {
  // only one channel: that is what readers see next to each other, and two channels glued could delete what nobody wrote
  const here = (entry: BufferedMessage) => entry.channelId === current.channelId;
  const entries = [...earlier.filter(here), current, ...later.filter(here)];
  const matches: PiiMatch[] = [];
  const ids = new Set<string>();
  const parts: SplitHit["parts"] = [];
  let ownStrongPhone: boolean | undefined;
  const folded = new Map(entries.map((entry) => [entry, foldText(entry.content)]));
  for (const separator of ["\n", ""]) {
    const ranges: { id: string; start: number; end: number }[] = [];
    let combined = "";
    for (const entry of entries) {
      if (combined !== "") {
        combined += separator;
      }
      // a value that runs into this message can only use the end of earlier ones and the start of this one (and the
      // start of later ones after an edit), so long messages aren't rescanned whole on every new message
      const text = folded.get(entry) ?? "";
      const content =
        entry === current ? (later.length > 0 ? text : text.slice(0, splitReach)) : entry.at > current.at ? text.slice(0, splitReach) : text.slice(-splitReach);
      ranges.push({ id: entry.id, start: combined.length, end: combined.length + content.length });
      combined += content;
    }
    for (const match of findPii(combined)) {
      const touched = ranges.filter((range) => match.start < range.end && match.end > range.start);
      // glued bare numbers ("4500" "1200" "3300" "8800") can pass luhn by luck, so a glued card needs its own spaces or dashes
      const glueOk = separator !== "" || (gluedKinds.has(match.kind) && (match.kind !== "card" || /[ -]/.test(match.value)));
      if (glueOk && touched.length > 1 && touched.some((range) => range.id === current.id)) {
        // splitting a phone number up ("0151 234" then "56789") is the sign it's meant to slip by
        if (match.strong || (separator === "" && match.kind === "phone")) {
          matches.push({ ...match, strong: true });
          const own = touched.find((range) => range.id === current.id);
          if (own) {
            parts.push({ kind: match.kind, start: Math.max(match.start, own.start) - own.start, end: Math.min(match.end, own.end) - own.start });
          }
          for (const range of touched) {
            ids.add(range.id);
          }
        }
      } else if (separator === "\n" && match.kind === "phone" && match.strong && touched.length === 1 && touched[0]?.id === current.id) {
        // "her number" then "0151 23456789": the phone word sits in the message before
        ownStrongPhone ??= scanPii(current.content).matches.some((own) => own.kind === "phone" && own.strong);
        if (!ownStrongPhone) {
          matches.push(match);
          parts.push({ kind: match.kind, start: match.start - touched[0].start, end: match.end - touched[0].start });
          ids.add(current.id);
        }
      }
    }
  }
  return { matches, messageIds: [...ids], parts };
}
