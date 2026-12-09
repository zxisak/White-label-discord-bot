// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
/** true for the first press of a key, false for a repeat within windowMs (a fast double click). */
export function firstPress(seen: Map<string, number>, key: string, now: number, windowMs: number): boolean {
  const last = seen.get(key);
  if (last !== undefined && now - last < windowMs) {
    return false;
  }
  seen.set(key, now);
  // old keys only matter for windowMs, so the map can't grow forever
  for (const [old, at] of seen) {
    if (now - at >= windowMs) {
      seen.delete(old);
    }
  }
  return true;
}
