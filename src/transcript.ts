// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
/** one ticket message, already masked, ready for the .txt and .html transcripts */
export interface TranscriptLine {
  author: string;
  at: number;
  text: string;
  files: { name: string; url: string }[];
}

export function transcriptText(lines: readonly TranscriptLine[]): string {
  return lines
    .map((line) => {
      const files = line.files.map((file) => ` [${file.name} ${file.url}]`).join("");
      // a line break in a message must not start what looks like a new message from someone else
      return `[${new Date(line.at).toISOString()}] ${line.author}: ${line.text.replaceAll("\n", "\n    ")}${files}`;
    })
    .join("\n");
}

const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

const escapeHtml = (value: string): string => value.replace(/[&<>"']/gu, (char) => escapes[char] ?? char);

/** only plain https links get an href, javascript: or data: stay text */
export function safeLink(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

const style =
  "body{margin:0 auto;max-width:860px;padding:24px;background:#1e1f22;color:#dbdee1;font:15px/1.45 system-ui,sans-serif}" +
  "h1{font-size:20px;margin:0 0 4px}.meta,time{color:#949ba4}.meta{margin:0 0 16px}" +
  "article{padding:10px 0;border-top:1px solid #2e3035}.head{margin:0 0 4px}time{font-size:13px;margin-left:6px}" +
  ".body{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}ul{margin:6px 0 0;padding-left:20px}a{color:#00a8fc}";

/** a self-contained page: no scripts, nothing loaded from outside, every value escaped */
export function transcriptHtml(title: string, lines: readonly TranscriptLine[]): string {
  const messages = lines.map((line) => {
    const iso = new Date(line.at).toISOString();
    const files = line.files
      .map((file) => {
        const href = safeLink(file.url);
        const name = escapeHtml(file.name);
        return href ? `<li><a href="${escapeHtml(href)}" rel="noreferrer noopener">${name}</a></li>` : `<li>${name}</li>`;
      })
      .join("");
    return (
      `<article><p class="head"><b><bdi>${escapeHtml(line.author)}</bdi></b><time datetime="${iso}">${iso.slice(0, 16).replace("T", " ")} UTC</time></p>` +
      (line.text ? `<p class="body" dir="auto">${escapeHtml(line.text)}</p>` : "") +
      (files ? `<ul>${files}</ul>` : "") +
      "</article>"
    );
  });
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    // the csp is a second lock: even a missed escape can't run a script or load anything
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    '<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title><style>${style}</style></head><body>`,
    `<h1>${escapeHtml(title)}</h1><p class="meta">${lines.length} messages, times in UTC. Discord file links expire after about a day.</p>`,
    ...messages,
    "</body></html>",
  ].join("\n");
}
