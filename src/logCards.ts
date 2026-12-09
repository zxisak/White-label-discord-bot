// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
/** pure helpers for the log cards (kept apart so they can be tested without Discord). */

export interface StoredFile {
  name: string;
  url: string;
  type: string;
  size: number;
}

// older rows may hold plain "name url" strings; newer rows hold objects
export function parseStoredFiles(json: string): StoredFile[] {
  let items: unknown;
  try {
    items = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(items)) {
    return [];
  }
  return items.flatMap((item): StoredFile[] => {
    if (typeof item === "string") {
      const space = item.lastIndexOf(" ");
      return space > 0 ? [{ name: item.slice(0, space), url: item.slice(space + 1), type: "", size: 0 }] : [];
    }
    if (item && typeof item === "object" && typeof item.name === "string" && typeof item.url === "string") {
      return [{ name: item.name, url: item.url, type: typeof item.type === "string" ? item.type : "", size: Number(item.size) || 0 }];
    }
    return [];
  });
}

export function isImage(file: StoredFile): boolean {
  // only types a discord gallery can show; svg, heic and the like stay a file name
  return /^image\/(png|jpeg|gif|webp)$/u.test(file.type) || (file.type === "" && /\.(png|jpe?g|gif|webp)$/iu.test(file.name));
}

// only Discord's own file hosts are fetched again, never a link someone could point elsewhere.
export function isDiscordCdn(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" && (hostname === "cdn.discordapp.com" || hostname === "media.discordapp.net");
  } catch {
    return false;
  }
}

/** "6 years, 5 months, 28 days" between two times (calendar months, so it matches what people expect). */
export function age(fromMs: number, toMs: number): string {
  if (!(toMs > fromMs)) {
    return "0 days";
  }
  const from = new Date(fromMs);
  const to = new Date(toMs);
  // jan 31 + 1 month = feb 28, not mar 3
  const plusMonths = (n: number): number => {
    const y = from.getUTCFullYear() + Math.floor((from.getUTCMonth() + n) / 12);
    const m = (from.getUTCMonth() + n) % 12;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return Date.UTC(y, m, Math.min(from.getUTCDate(), last), from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds());
  };
  let total = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();
  if (plusMonths(total) > toMs) {
    total -= 1;
  }
  const years = Math.floor(total / 12);
  const months = total % 12;
  const days = Math.floor((toMs - plusMonths(total)) / 86_400_000);
  const parts = [
    years > 0 ? `${years} year${years === 1 ? "" : "s"}` : "",
    months > 0 ? `${months} month${months === 1 ? "" : "s"}` : "",
    days > 0 || (years === 0 && months === 0) ? `${days} day${days === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return parts.join(", ");
}

export const isSnowflake = (value: string | undefined): value is string => /^\d{17,20}$/u.test(value ?? "");
