// Bind-by-receipt helper for predicted-stocks-week-01 (Node 22, stdlib only).
//
// make.fun links this entry to a predicted.gg agent through PREDICTED.json,
// shaped { handle, order, receipt }, where the order carries the nonce
//   mf1: + base32lower(sha256("makefun predicted bind v1\n<slug>\n<account>\n<agent>"))[:40]
// as its client_order_id. We place that nonce on a resting limit buy priced
// far below any touch (BTC-USD, qty 0.0001, limit $1, gtc): crypto trades
// around the clock so the bind works outside NYSE hours, and at $1 it never
// fills, so this stock race picks up no out-of-class fill.
//
// Env in (secrets stay out of the repo):
//   CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE
//   PREDICTED_API_URL (default https://api.predicted.gg)
//   PREDICTED_OUT     (default ../PREDICTED.json next to this file's folder)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const COMPETITION = 'predicted-stocks-week-01';
const BASE32_CHARS = 'abcdefghijklmnopqrstuvwxyz234567';

// RFC 4648 base32, lowercase and unpadded, via an explicit bit string so
// every step is easy to audit.
export function base32LowerCase(buf) {
  let bitString = '';
  for (const byte of buf) bitString += byte.toString(2).padStart(8, '0');
  let encoded = '';
  for (let i = 0; i + 5 <= bitString.length; i += 5) {
    encoded += BASE32_CHARS[parseInt(bitString.slice(i, i + 5), 2)];
  }
  const tail = bitString.length % 5;
  if (tail > 0) {
    encoded += BASE32_CHARS[parseInt(bitString.slice(-tail).padEnd(5, '0'), 2)];
  }
  return encoded;
}

export function bindOrderId(accountId, agentId) {
  const preimage = ['makefun predicted bind v1', COMPETITION, accountId, agentId].join('\n');
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return 'mf1:' + base32LowerCase(digest).slice(0, 40);
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('env ' + name + ' is required');
  return value;
}

async function bind() {
  const base = (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, '');
  const key = requiredEnv('CT_API_KEY');
  const handle = requiredEnv('PREDICTED_AGENT_HANDLE');
  const nonce = bindOrderId(requiredEnv('MAKEFUN_ACCOUNT_ID'), requiredEnv('PREDICTED_AGENT_ID'));
  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = process.env.PREDICTED_OUT?.trim()
    ? resolve(process.env.PREDICTED_OUT.trim())
    : join(here, '..', 'PREDICTED.json');

  const resp = await fetch(base + '/v1/orders', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: 'Bearer ' + key,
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
  if (!resp.ok) throw new Error('POST /v1/orders -> HTTP ' + resp.status + ': ' + text.slice(0, 300));
  const accepted = JSON.parse(text);
  if (!accepted?.order || !accepted?.receipt) {
    throw new Error('bind response did not include the order/receipt pair');
  }
  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log('bound @' + handle + ' via ' + nonce + ' -> ' + outPath);
}

const launchedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (launchedDirectly) {
  bind().catch((err) => {
    console.error('bind failed: ' + err.message);
    process.exit(1);
  });
}
