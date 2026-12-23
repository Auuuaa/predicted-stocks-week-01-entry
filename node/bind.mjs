// Bind-by-receipt for predicted-stocks-week-01 (Node 22, stdlib only).
//
// The make.fun entry_link check wants PREDICTED.json = { handle, order,
// receipt } where the order's client_order_id is the deterministic nonce
//   mf1: + base32lower(sha256("makefun predicted bind v1\n<slug>\n<account>\n<agent>"))[:40]
// We place that nonce on a resting limit buy priced far below any touch
// (BTC-USD at $1, qty 0.0001, gtc): it is accepted around the clock, never
// fills, and therefore adds no out-of-class fill to this stock race.
//
// Env in (secrets stay out of the repo):
//   CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE
//   PREDICTED_API_URL (default https://api.predicted.gg)
//   PREDICTED_OUT     (default ../PREDICTED.json relative to this file)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SLUG = 'predicted-stocks-week-01';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

// RFC 4648 base32, lowercase, unpadded — built via a bit-string so the
// encoding steps stay obvious and auditable.
export function encodeBase32Lower(buf) {
  let bits = '';
  for (const byte of buf) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) {
    out += B32[parseInt(bits.slice(i, i + 5), 2)];
  }
  const rest = bits.length % 5;
  if (rest > 0) {
    out += B32[parseInt(bits.slice(-rest).padEnd(5, '0'), 2)];
  }
  return out;
}

export function bindClientOrderId(accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${SLUG}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${encodeBase32Lower(digest).slice(0, 40)}`;
}

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`env ${name} is required`);
  return value;
}

async function run() {
  const base = (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, '');
  const key = need('CT_API_KEY');
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindClientOrderId(need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = process.env.PREDICTED_OUT?.trim()
    ? resolve(process.env.PREDICTED_OUT.trim())
    : join(here, '..', 'PREDICTED.json');

  const resp = await fetch(`${base}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${key}`,
      'user-agent': 'steady-momentum-week/1.0',
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`POST /v1/orders -> HTTP ${resp.status}: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  if (!accepted?.order || !accepted?.receipt) {
    throw new Error('bind response missing order/receipt pair');
  }
  const doc = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  console.log(`bound @${handle} via ${nonce} -> ${outPath}`);
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  run().catch((err) => {
    console.error(`bind failed: ${err.message}`);
    process.exit(1);
  });
}
