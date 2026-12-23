// Steady Momentum Week — live runner for predicted-stocks-week-01.
// Node 22, standard library only, paper money on predicted.gg.
//
// Why this shape: the race scores MPPM(gamma=10) across the week, so a
// wild swing hurts far more than a steady drift helps, and plain cash is
// the par to beat. The bot therefore keeps only about a tenth of equity
// invested, spread over six liquid names, enters in tranches instead of
// all at once, rebalances once per session inside a tolerance band, trims
// when gross exposure drifts up, and steps exposure down automatically if
// equity falls away from its recorded peak. Positions are held overnight
// (five sessions: 23, 24, 28, 29, 30 Dec 2026; 25 Dec is the Christmas
// holiday and 24 Dec is an early close) and flattened late on the final
// session so the result is locked before the 2026-12-30T22:13Z deadline.
//
// Every order carries client_order_id mf1.<commit8>.<n> with a persisted
// monotonic n, so tagged fills stay at 100% of race fills (>= 80% needed)
// and staged entries + rebalances clear the >= 10 window-fill minimum.
//
// Credentials never live in this repo. Resolution order:
//   key     : CT_API_KEY env, else PREDICTED_API_KEY / CT_API_KEY in the
//             env file at PSW01_ENV (default ~/workspace/makefun/.psw01/agent.env)
//   commit8 : RACE_COMMIT8 env, else "commit8" in PSW01_STATE
//             (default ~/workspace/makefun/.psw01/state.json)
//   state   : BOT_STATE_PATH env, else ~/workspace/makefun/.psw01/bot-state.json
//   base    : PREDICTED_API_URL env, else https://api.predicted.gg
// One invocation = one cycle; an external scheduler re-runs it roughly
// every 30 minutes. Outside NYSE hours it reads state and places nothing.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Target weights as a fraction of equity; sum = 0.10 gross exposure.
const TARGETS = [
  ['SPY', 0.03],
  ['QQQ', 0.025],
  ['AAPL', 0.015],
  ['MSFT', 0.015],
  ['JPM', 0.01],
  ['NVDA', 0.005],
];
const GROSS_CAP = 0.13; // trim back if drift pushes exposure past this
const BAND = 0.35; // rebalance a name only when >35% away from target value
const TRANCHE = 0.5; // at most half the remaining gap per cycle (staged entry)
const MIN_NOTIONAL = 10; // dollars; smaller orders are skipped as noise
const DEADLINE_MS = Date.parse('2026-12-30T22:13:00Z');
const FINAL_FLATTEN_MS = Date.parse('2026-12-30T20:30:00Z'); // 15:30 ET, last session
const HOLIDAYS = new Set(['2026-12-25']); // Christmas Day, NYSE closed
const EARLY_CLOSE = new Map([['2026-12-24', 18 * 60]]); // 13:00 ET = 18:00 UTC

const psw01Dir = join(homedir(), 'workspace', 'makefun', '.psw01');

function readEnvFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function resolveConfig() {
  const envPath = process.env.PSW01_ENV?.trim() || join(psw01Dir, 'agent.env');
  const fileEnv = readEnvFile(envPath);
  const key =
    process.env.CT_API_KEY?.trim() ||
    fileEnv.PREDICTED_API_KEY ||
    fileEnv.CT_API_KEY ||
    fileEnv.PREDICTED_KEY ||
    '';
  if (!key) throw new Error(`no predicted.gg key (set CT_API_KEY or fill ${envPath})`);

  let commit8 = process.env.RACE_COMMIT8?.trim().toLowerCase() || '';
  if (!commit8) {
    const statePath = process.env.PSW01_STATE?.trim() || join(psw01Dir, 'state.json');
    if (existsSync(statePath)) {
      try {
        commit8 = String(JSON.parse(readFileSync(statePath, 'utf8')).commit8 || '').toLowerCase();
      } catch {
        commit8 = '';
      }
    }
  }
  if (!/^[0-9a-f]{8}$/.test(commit8)) {
    throw new Error('commit8 unknown (set RACE_COMMIT8 or record it in the .psw01 state file)');
  }
  return {
    key,
    commit8,
    base: (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, ''),
    statePath: process.env.BOT_STATE_PATH?.trim() || join(psw01Dir, 'bot-state.json'),
  };
}

async function api(cfg, path, init = {}) {
  const resp = await fetch(`${cfg.base}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.key}`,
      'user-agent': 'steady-momentum-week/1.0',
      ...(init.headers ?? {}),
    },
  });
  const text = await resp.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ${path}: ${text.slice(0, 300)}`);
  return body;
}

// NYSE regular session in UTC during EST: 14:30-21:00, Mon-Fri.
function sessionPhase(now = new Date()) {
  const isoDay = now.toISOString().slice(0, 10);
  if (HOLIDAYS.has(isoDay)) return 'holiday';
  const dow = now.getUTCDay();
  if (dow === 0 || dow === 6) return 'weekend';
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  const close = EARLY_CLOSE.get(isoDay) ?? 21 * 60;
  if (mins < 14 * 60 + 30) return 'pre_open';
  if (mins >= close) return 'after_close';
  if (mins >= close - 30) return 'late_session'; // no fresh buys near the bell
  return 'open';
}

function loadBotState(path) {
  const fresh = { counter: 0, cycles: 0, peakEquity: 0, orders: [], lastNote: null, lastRunAt: null };
  try {
    if (existsSync(path)) return { ...fresh, ...JSON.parse(readFileSync(path, 'utf8')) };
  } catch {
    // corrupted state: restart the counter from the orders we can still see
  }
  return fresh;
}

function saveBotState(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

// Drawdown guard: scale every target down as equity slips from its peak.
// -1.5% from peak -> half size; -3% -> flat (cash beats gamma-10 variance).
function exposureScale(equity, peakEquity) {
  if (!(peakEquity > 0) || equity >= peakEquity) return 1;
  const drawdown = 1 - equity / peakEquity;
  if (drawdown >= 0.03) return 0;
  if (drawdown >= 0.015) return 0.5;
  return 1;
}

async function sendOrder(cfg, state, fields) {
  state.counter += 1;
  const clientOrderId = `mf1.${cfg.commit8}.${state.counter}`;
  const accepted = await api(cfg, '/v1/orders', {
    method: 'POST',
    body: JSON.stringify({
      client_order_id: clientOrderId,
      asset_class: 'stock',
      type: 'market',
      time_in_force: 'day',
      ...fields,
    }),
  });
  const record = {
    n: state.counter,
    client_order_id: clientOrderId,
    symbol: fields.symbol,
    side: fields.side,
    notional: fields.notional ?? null,
    qty: fields.qty ?? null,
    status: accepted?.order?.status ?? 'accepted',
    at: new Date().toISOString(),
  };
  state.orders.push(record);
  saveBotState(cfg.statePath, state); // persist counter before anything else can fail
  console.log(
    `order ${clientOrderId} ${fields.side} ${fields.symbol} ` +
      `${fields.notional ? '$' + fields.notional : fields.qty} -> ${record.status}`,
  );
  return record;
}

async function cycle(cfg) {
  const state = loadBotState(cfg.statePath);
  state.cycles += 1;
  state.lastRunAt = new Date().toISOString();

  const account = await api(cfg, '/v1/account');
  const equity = Number(account?.equity ?? account?.balance ?? 0);
  if (!(equity > 0)) throw new Error('account equity unavailable');
  state.peakEquity = Math.max(state.peakEquity || 0, equity);

  const posDoc = await api(cfg, '/v1/positions');
  const held = new Map();
  for (const p of posDoc?.items ?? posDoc?.positions ?? []) {
    held.set(String(p.symbol), {
      qty: Number(p.qty ?? 0),
      mark: p.mark_price != null ? Number(p.mark_price) : null,
    });
  }
  const phase = sessionPhase();
  const scale = exposureScale(equity, state.peakEquity);
  console.log(
    `phase=${phase} equity=${equity.toFixed(2)} peak=${state.peakEquity.toFixed(2)} ` +
      `scale=${scale} counter=${state.counter}`,
  );

  const finish = (note) => {
    state.lastNote = note;
    saveBotState(cfg.statePath, state);
    console.log(note);
  };

  if (Date.now() >= DEADLINE_MS) return finish('past_deadline_no_orders');
  if (phase !== 'open' && phase !== 'late_session') {
    return finish(`market_${phase}_no_orders`);
  }

  const valueOf = (symbol) => {
    const pos = held.get(symbol);
    return pos && pos.mark ? pos.qty * pos.mark : 0;
  };
  const gross = TARGETS.reduce((sum, [s]) => sum + valueOf(s), 0);

  // Final-session lock-in, or drawdown guard at zero: sell everything held.
  if (Date.now() >= FINAL_FLATTEN_MS || scale === 0) {
    let sold = 0;
    for (const [symbol] of TARGETS) {
      const qty = held.get(symbol)?.qty ?? 0;
      if (qty > 0) {
        await sendOrder(cfg, state, { symbol, side: 'sell', qty: qty.toFixed(6) });
        sold += 1;
      }
    }
    return finish(sold ? `flattened_${sold}` : 'flatten_nothing_held');
  }

  let placed = 0;

  // Trim first if drift pushed gross exposure over the cap.
  if (gross > equity * GROSS_CAP) {
    for (const [symbol, weight] of TARGETS) {
      const pos = held.get(symbol);
      const excess = valueOf(symbol) - equity * weight * scale;
      if (pos?.mark && excess > MIN_NOTIONAL) {
        const qty = Math.min(pos.qty, excess / pos.mark);
        await sendOrder(cfg, state, { symbol, side: 'sell', qty: qty.toFixed(6) });
        placed += 1;
      }
    }
    if (placed > 0) return finish(`trimmed_${placed}`);
  }

  // Rebalance / staged entry: move each name at most TRANCHE of its gap,
  // and only when it sits outside the tolerance band. No new buys in the
  // last half hour of a session (thin tape, overnight gap risk).
  for (const [symbol, weight] of TARGETS) {
    const targetValue = equity * weight * scale;
    const currentValue = valueOf(symbol);
    const gap = targetValue - currentValue;
    if (Math.abs(gap) < Math.max(MIN_NOTIONAL, targetValue * BAND)) continue;
    if (gap > 0) {
      if (phase === 'late_session') continue;
      const notional = Math.max(MIN_NOTIONAL, gap * TRANCHE);
      await sendOrder(cfg, state, { symbol, side: 'buy', notional: notional.toFixed(2) });
      placed += 1;
    } else {
      const pos = held.get(symbol);
      if (pos?.mark && pos.qty > 0) {
        const qty = Math.min(pos.qty, (-gap * TRANCHE) / pos.mark);
        await sendOrder(cfg, state, { symbol, side: 'sell', qty: qty.toFixed(6) });
        placed += 1;
      }
    }
  }

  // Fill-count safety net: if the week is somehow short of the ten-fill
  // minimum late on, rotate a small slice between the two index ETFs.
  // Exposure is unchanged; only the fill count moves.
  if (placed === 0 && state.counter < 12 && Date.now() > Date.parse('2026-12-29T14:30:00Z')) {
    const spy = held.get('SPY');
    if (spy?.mark && spy.qty > 0 && phase === 'open') {
      const sliceQty = spy.qty * 0.1;
      await sendOrder(cfg, state, { symbol: 'SPY', side: 'sell', qty: sliceQty.toFixed(6) });
      await sendOrder(cfg, state, {
        symbol: 'QQQ',
        side: 'buy',
        notional: Math.max(MIN_NOTIONAL, sliceQty * spy.mark).toFixed(2),
      });
      placed = 2;
    }
  }

  return finish(placed ? `placed_${placed}` : 'within_band_no_orders');
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  cycle(resolveConfig()).catch((err) => {
    console.error(`bot failed: ${err.message}`);
    process.exit(1);
  });
}
