// Sandbox entrypoint for make.fun entry `predicted-stocks-race-01` (program/v1, Node 22 stdlib only).
//
// The grader mounts the entry's repository at /bot, runs this file offline twice with no network and no
// secrets, and compares the two /output/PREDICTED.json files byte for byte. Live trading happens on the
// entrant's own machine (node/bot.mjs) against api.predicted.gg; nothing here reaches the network, reads
// a key, or depends on the clock.
//
// Contract: /bot/PREDICTED.json -> /output/PREDICTED.json, unchanged bytes, after the bind receipt is
// checked to be the shape the sealed scorer wants (handle or agent id, an mf1:<40 base32> nonce, and a
// signed receipt). A receipt that would fail scoring exits non-zero instead of shipping a dead file.

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const NONCE_RE = /^mf1:[a-z2-7]{40}$/;
const MAX_BIND_BYTES = 16_384;

interface BindReceipt {
  handle?: string;
  order?: { client_order_id?: string; id?: string; type?: string; status?: string };
  receipt?: { signature?: string; order_id?: string; agent_id?: string; commitment?: string };
}

function readBind(): BindReceipt {
  const path = join(BOT_DIR, 'PREDICTED.json');
  const raw = readFileSync(path, 'utf8');
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes > MAX_BIND_BYTES) {
    throw new Error(`PREDICTED.json is ${bytes} bytes, over the ${MAX_BIND_BYTES}-byte cap`);
  }
  return JSON.parse(raw) as BindReceipt;
}

function assertShape(bind: BindReceipt): void {
  const nonce = bind.order?.client_order_id ?? '';
  if (!NONCE_RE.test(nonce)) {
    throw new Error(`bind nonce is not mf1:<40 base32>: ${nonce.slice(0, 12)}`);
  }
  if (!bind.receipt?.signature) {
    throw new Error('bind receipt carries no signature');
  }
  if (!bind.receipt?.order_id) {
    throw new Error('bind receipt carries no order id');
  }
  if (!bind.receipt?.commitment) {
    throw new Error('bind receipt carries no commitment');
  }
  // The bind order must stay the far-below-touch resting limit the rules ask for: a market order here
  // would trade BTC, break asset-class purity, and the receipt would be rejected upstream anyway.
  const order = bind.order ?? {};
  if (order.type === 'market' || order.status === 'filled') {
    throw new Error(`bind order is ${order.type}/${order.status}, not a resting limit`);
  }
  if (!bind.handle && !bind.receipt.agent_id) {
    throw new Error('bind file names neither a handle nor an agent id');
  }
}

function main(): void {
  const bind = readBind();
  assertShape(bind);
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const target = join(OUTPUT_DIR, 'PREDICTED.json');
  copyFileSync(join(BOT_DIR, 'PREDICTED.json'), target);

  // Re-read what landed and compare digests, so a truncated or re-encoded copy fails here, not at scoring.
  const sourceDigest = createHash('sha256').update(readFileSync(join(BOT_DIR, 'PREDICTED.json'))).digest('hex');
  const copyDigest = createHash('sha256').update(readFileSync(target)).digest('hex');
  if (sourceDigest !== copyDigest) {
    throw new Error(`copied PREDICTED.json digests differ: ${sourceDigest} vs ${copyDigest}`);
  }

  // Deterministic breadcrumb: every field is derived from the bind file, never from the clock or the host.
  writeFileSync(
    join(OUTPUT_DIR, 'RUN.txt'),
    [
      `handle=${bind.handle ?? ''}`,
      `agent_id=${bind.receipt?.agent_id ?? ''}`,
      `nonce=${bind.order?.client_order_id ?? ''}`,
      `bind_order=${bind.receipt?.order_id ?? ''}`,
      `sha256=${copyDigest}`,
      '',
    ].join('\n'),
    'utf8',
  );
}

try {
  main();
} catch (err) {
  console.error(`entry refused: ${(err as Error).message}`);
  process.exit(1);
}
