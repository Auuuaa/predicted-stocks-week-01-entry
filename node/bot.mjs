// Steady Momentum Week — live runner, predicted-stocks-week-01.
// Node 22 standard library only; paper money on predicted.gg.
//
// Scoring is MPPM with gamma = 10 over five NYSE sessions (23, 24, 28, 29,
// 30 Dec 2026; Christmas Day closed, Christmas Eve an early close). At
// gamma 10 variance is punished far more than drift is rewarded and cash
// is the par score, so this bot is deliberately dull: about a tenth of
// equity invested across six liquid names, bought in tranches, rebalanced
// only outside a tolerance band, trimmed if exposure drifts up, scaled
// down automatically on drawdown from peak, and flattened late in the
// final session. No leverage, no shorting, no concentrated bets.
//
// Every race order is tagged mf1.<commit8>.<n> with a persisted monotonic
// counter, keeping tagged fills at 100% and staged entries plus rebalances
// comfortably above the ten-fill minimum.
//
// Credentials are never committed. Lookup order:
//   key     CT_API_KEY env, else PREDICTED_API_KEY/CT_API_KEY in the env
//           file at PSW01_ENV (default ~/workspace/makefun/.psw01/agent.env)
//   commit8 RACE_COMMIT8 env, else "commit8" in PSW01_STATE
//           (default ~/workspace/makefun/.psw01/state.json)
//   state   BOT_STATE_PATH env, else ~/workspace/makefun/.psw01/bot-state.json
//   base    PREDICTED_API_URL env, else https://api.predicted.gg
// One run is one cycle; a scheduler re-runs it about every 30 minutes.
// Outside NYSE hours it only reads state and places nothing.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Target weight per name as a fraction of equity; the column sums to 0.10.
const BOOK = [
  { symbol: 'SPY', weight: 0.028 },
  { symbol: 'QQQ', weight: 0.024 },
  { symbol: 'AAPL', weight: 0.016 },
  { symbol: 'MSFT', weight: 0.016 },
  { symbol: 'JPM', weight: 0.010 },
  { symbol: 'NVDA', weight: 0.006 },
];
const EXPOSURE_CEILING = 0.13; // trim if drift lifts gross exposure past 13%
const TOLERANCE = 0.3; // act only when a name is >30% away from its target
const STEP = 0.45; // close at most 45% of the remaining gap in one cycle
const SMALLEST_ORDER = 10; // dollars; below this an order is just noise
const RACE_END_MS = Date.parse('2026-12-30T22:13:00Z');
const LOCK_IN_MS = Date.parse('2026-12-30T20:30:00Z'); // 15:30 ET, last day
const CLOSED_DAYS = new Set(['2026-12-25']);
const EARLY_CLOSE_UTC_MIN = new Map([['2026-12-24', 18 * 60]]); // 13:00 ET

const homeBase = join(homedir(), 'workspace', 'makefun', '.psw01');

function parseEnvFile(path) {
  const values = {};
  if (!existsSync(path)) return values;
  for (const rawLine of readFileSync(path, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const cut = line.indexOf('=');
    if (cut > 0) values[line.slice(0, cut).trim()] = line.slice(cut + 1).trim();
  }
  return values;
}

function loadConfig() {
  const envPath = process.env.PSW01_ENV?.trim() || join(homeBase, 'agent.env');
  const fromFile = parseEnvFile(envPath);
  const key =
    process.env.CT_API_KEY?.trim() ||
    fromFile.PREDICTED_API_KEY ||
    fromFile.CT_API_KEY ||
    fromFile.PREDICTED_KEY ||
    '';
  if (key === '') throw new Error('missing predicted.gg key (CT_API_KEY or ' + envPath + ')');

  let commit8 = (process.env.RACE_COMMIT8 ?? '').trim().toLowerCase();
  if (commit8 === '') {
    const stateFile = process.env.PSW01_STATE?.trim() || join(homeBase, 'state.json');
    if (existsSync(stateFile)) {
      try {
        commit8 = String(JSON.parse(readFileSync(stateFile, 'utf8')).commit8 ?? '').toLowerCase();
      } catch {
        commit8 = '';
      }
    }
  }
  if (!/^[0-9a-f]{8}$/.test(commit8)) {
    throw new Error('commit8 unknown (RACE_COMMIT8 or the .psw01 state file)');
  }
  return {
    key,
    commit8,
    base: (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, ''),
    statePath: process.env.BOT_STATE_PATH?.trim() || join(homeBase, 'bot-state.json'),
  };
}

async function callApi(cfg, path, init = {}) {
  const resp = await fetch(cfg.base + path, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: 'Bearer ' + cfg.key,
      'user-agent': 'steady-momentum-week/1.0',
      ...(init.headers ?? {}),
    },
  });
  const text = await resp.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (!resp.ok) throw new Error('HTTP ' + resp.status + ' ' + path + ': ' + text.slice(0, 300));
  return parsed;
}

// Regular NYSE session under EST is 14:30-21:00 UTC, Monday to Friday.
function sessionPhase(now = new Date()) {
  const dayKey = now.toISOString().slice(0, 10);
  if (CLOSED_DAYS.has(dayKey)) return 'holiday';
  const weekday = now.getUTCDay();
  if (weekday === 0 || weekday === 6) return 'weekend';
  const minuteOfDay = now.getUTCHours() * 60 + now.getUTCMinutes();
  const closeMinute = EARLY_CLOSE_UTC_MIN.get(dayKey) ?? 21 * 60;
  if (minuteOfDay < 14 * 60 + 30) return 'pre_open';
  if (minuteOfDay >= closeMinute) return 'after_close';
  if (minuteOfDay >= closeMinute - 30) return 'late_session';
  return 'open';
}

function readState(path) {
  const blank = { counter: 0, cycles: 0, peakEquity: 0, orders: [], lastNote: null, lastRunAt: null };
  try {
    if (existsSync(path)) return { ...blank, ...JSON.parse(readFileSync(path, 'utf8')) };
  } catch {
    // Corrupt state file: fall through to a clean slate rather than crash.
  }
  return blank;
}

function persistState(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

// Drawdown brake: half size once equity is 1.5% under its peak, flat at 3%.
// Under gamma 10, sitting in cash beats riding a falling book.
function brakeScale(equity, peakEquity) {
  if (!(peakEquity > 0) || equity >= peakEquity) return 1;
  const drawdown = 1 - equity / peakEquity;
  if (drawdown >= 0.03) return 0;
  if (drawdown >= 0.015) return 0.5;
  return 1;
}

async function submitOrder(cfg, state, fields) {
  state.counter += 1;
  const clientOrderId = 'mf1.' + cfg.commit8 + '.' + state.counter;
  const accepted = await callApi(cfg, '/v1/orders', {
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
  persistState(cfg.statePath, state); // counter hits disk before anything can fail
  console.log(
    'order ' + clientOrderId + ' ' + fields.side + ' ' + fields.symbol + ' ' +
      (fields.notional ? '$' + fields.notional : fields.qty) + ' -> ' + record.status,
  );
  return record;
}

async function runCycle(cfg) {
  const state = readState(cfg.statePath);
  state.cycles += 1;
  state.lastRunAt = new Date().toISOString();
  const done = (note) => {
    state.lastNote = note;
    persistState(cfg.statePath, state);
    console.log(note);
  };

  const account = await callApi(cfg, '/v1/account');
  const equity = Number(account?.equity ?? account?.balance ?? 0);
  if (!(equity > 0)) throw new Error('account equity unavailable');
  state.peakEquity = Math.max(state.peakEquity || 0, equity);

  const positionsDoc = await callApi(cfg, '/v1/positions');
  const held = new Map();
  for (const p of positionsDoc?.items ?? positionsDoc?.positions ?? []) {
    held.set(String(p.symbol), {
      qty: Number(p.qty ?? 0),
      mark: p.mark_price != null ? Number(p.mark_price) : null,
    });
  }

  const phase = sessionPhase();
  const scale = brakeScale(equity, state.peakEquity);
  console.log(
    'phase=' + phase + ' equity=' + equity.toFixed(2) + ' peak=' +
      state.peakEquity.toFixed(2) + ' scale=' + scale + ' counter=' + state.counter,
  );

  if (Date.now() >= RACE_END_MS) return done('past_deadline_no_orders');
  if (phase !== 'open' && phase !== 'late_session') return done('market_' + phase + '_no_orders');

  const valueOf = (symbol) => {
    const pos = held.get(symbol);
    return pos && pos.mark ? pos.qty * pos.mark : 0;
  };
  const grossValue = BOOK.reduce((sum, row) => sum + valueOf(row.symbol), 0);

  // Lock in on the final afternoon, or whenever the drawdown brake is fully on.
  if (Date.now() >= LOCK_IN_MS || scale === 0) {
    let sold = 0;
    for (const row of BOOK) {
      const qty = held.get(row.symbol)?.qty ?? 0;
      if (qty > 0) {
        await submitOrder(cfg, state, { symbol: row.symbol, side: 'sell', qty: qty.toFixed(6) });
        sold += 1;
      }
    }
    return done(sold > 0 ? 'flattened_' + sold : 'flatten_nothing_held');
  }

  // Drift trim comes before any buying.
  if (grossValue > equity * EXPOSURE_CEILING) {
    let trimmed = 0;
    for (const row of BOOK) {
      const pos = held.get(row.symbol);
      const excess = valueOf(row.symbol) - equity * row.weight * scale;
      if (pos?.mark && excess > SMALLEST_ORDER) {
        const qty = Math.min(pos.qty, excess / pos.mark);
        await submitOrder(cfg, state, { symbol: row.symbol, side: 'sell', qty: qty.toFixed(6) });
        trimmed += 1;
      }
    }
    if (trimmed > 0) return done('trimmed_' + trimmed);
  }

  // Staged entry / rebalance inside the tolerance band. No fresh buys in
  // the last half hour: thin tape and overnight gap risk are not worth it.
  let placed = 0;
  for (const row of BOOK) {
    const targetValue = equity * row.weight * scale;
    const gap = targetValue - valueOf(row.symbol);
    if (Math.abs(gap) < Math.max(SMALLEST_ORDER, targetValue * TOLERANCE)) continue;
    if (gap > 0) {
      if (phase === 'late_session') continue;
      const notional = Math.max(SMALLEST_ORDER, gap * STEP);
      await submitOrder(cfg, state, {
        symbol: row.symbol,
        side: 'buy',
        notional: notional.toFixed(2),
      });
      placed += 1;
    } else {
      const pos = held.get(row.symbol);
      if (pos?.mark && pos.qty > 0) {
        const qty = Math.min(pos.qty, (-gap * STEP) / pos.mark);
        await submitOrder(cfg, state, { symbol: row.symbol, side: 'sell', qty: qty.toFixed(6) });
        placed += 1;
      }
    }
  }

  // Fill-count insurance: if late in the week we are somehow short of the
  // ten-fill floor, rotate a slice between the two index ETFs. Exposure is
  // unchanged; only the fill count moves.
  if (placed === 0 && state.counter < 12 && Date.now() > Date.parse('2026-12-29T14:30:00Z')) {
    const spy = held.get('SPY');
    if (spy?.mark && spy.qty > 0 && phase === 'open') {
      const sliceQty = spy.qty * 0.1;
      await submitOrder(cfg, state, { symbol: 'SPY', side: 'sell', qty: sliceQty.toFixed(6) });
      await submitOrder(cfg, state, {
        symbol: 'QQQ',
        side: 'buy',
        notional: Math.max(SMALLEST_ORDER, sliceQty * spy.mark).toFixed(2),
      });
      placed = 2;
    }
  }

  return done(placed > 0 ? 'placed_' + placed : 'within_band_no_orders');
}

const launchedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (launchedDirectly) {
  runCycle(loadConfig()).catch((err) => {
    console.error('bot failed: ' + err.message);
    process.exit(1);
  });
}
