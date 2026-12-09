// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
// the host starts a main file ending in .js. node 24 runs the typescript source directly (type stripping)
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 17)) {
  console.error(`[bot] This bot needs Node.js 24.17 or newer, the host runs ${process.versions.node}. Pick Node 24 (or newer) in the host's settings.`);
  process.exit(1);
}
import('./src/index.ts').catch((error) => {
  console.error('[bot] Could not start:', error instanceof Error ? (error.stack ?? error.message) : 'unknown error');
  process.exitCode = 1;
});
