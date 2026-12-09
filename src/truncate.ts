// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
/** cuts text to at most max characters with "..." at the end (kept apart from cards.ts so it can be tested). */
export function truncate(value: string, max: number): string {
  if (value.length <= max) {
    return value;
  }
  let cut = value.slice(0, max - 3);
  // an emoji is two halves in js strings, a cut between them leaves half an emoji that discord refuses
  if (/[\uD800-\uDBFF]$/u.test(cut)) {
    cut = cut.slice(0, -1);
  }
  // an escaped text cut after its \ would turn the first dot of "..." into a plain dot and hide one
  if ((/\\+$/u.exec(cut)?.[0].length ?? 0) % 2 === 1) {
    cut = cut.slice(0, -1);
  }
  return `${cut}...`;
}

/** a cut in the middle of a ||spoiler|| would show the rest of it, and an open ``` swallows what comes after, so close both */
export function closeCut(text: string): string {
  const fenced = (text.match(/```/gu)?.length ?? 0) % 2 === 1 ? `${text}\n\`\`\`` : text;
  const outside = fenced.split("```").filter((_, index) => index % 2 === 0).join("").replace(/`[^`\n]*`/gu, "");
  return (outside.match(/\|\|/gu)?.length ?? 0) % 2 === 1 ? `${fenced}||` : fenced;
}
