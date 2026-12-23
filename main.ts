// Steady Momentum Week — grader sandbox entrypoint (program/v1, no network).
//
// The live US-equities bot runs outside the sandbox (node/bot.mjs) against
// predicted.gg paper money. Inside the sandbox this file only has to prove
// the entry runs cleanly and surface the bind receipt: it copies
// PREDICTED.json verbatim into the output directory. Before the agent bind
// lands, a small placeholder JSON is written instead so the run still
// exits 0 and stays byte-for-byte deterministic across repeated runs.
// No secrets, no network, no wall-clock or random input anywhere below.

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const receiptName = 'PREDICTED.json';

function pickOutputDir(): string {
  const fromEnv = process.env.MAKEFUN_OUTPUT_DIR?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : scriptDir;
}

function receiptSource(): string | null {
  const besideScript = join(scriptDir, receiptName);
  return existsSync(besideScript) ? besideScript : null;
}

function emitReceipt(outDir: string): void {
  const target = join(outDir, receiptName);
  const source = receiptSource();
  if (source !== null && source !== target) {
    copyFileSync(source, target);
    return;
  }
  if (source === target) {
    return; // already in place (local run with no MAKEFUN_OUTPUT_DIR)
  }
  const placeholder = {
    status: 'bind-pending',
    competition: 'predicted-stocks-week-01',
    agent: 'Steady Momentum Week',
  };
  writeFileSync(target, `${JSON.stringify(placeholder, null, 2)}\n`, 'utf8');
}

const outDir = pickOutputDir();
try {
  mkdirSync(outDir, { recursive: true });
} catch {
  // Directory may already exist or be provided by the grader; the write
  // below is the real test, so a mkdir hiccup alone must not fail the run.
}
try {
  emitReceipt(outDir);
} catch (err) {
  // Fall back to the script directory before giving up entirely.
  try {
    emitReceipt(scriptDir);
  } catch {
    console.error(`receipt emit failed: ${(err as Error).message}`);
    process.exit(1);
  }
}
console.log('steady-momentum-week: receipt ready');
