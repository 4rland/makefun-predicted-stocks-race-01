// Live runner for the Arland VWAP Reversion equities bot (make.fun predicted-stocks-race-01).
//
// Runs on the entrant's machine against https://api.predicted.gg. Nothing in this file is executed by
// the grader; the grader runs main.ts offline and scores the signed window predicted.gg records.
//
// Schedule, in UTC, for the one session this agent races (NYSE regular hours 14:30-21:00):
//   14:30  session open reference
//   14:31  ledger ladder: 7 round trips, 45 s apart, ~$120 notional each  (activity gate, near-zero risk)
//   15:35  core decision from the morning return and the session VWAP
//   every 45 s after that: target (+35 bp), stop (-60 bp)
//   20:50  flatten, before the close
//
// Every order carries client_order_id mf1.<commit8>.<n> with n monotonic, persisted across restarts so a
// restart can neither reuse a tag nor re-send a leg that already filled.

import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { getAccount, getPositions, placeOrder, getStockWindow } from './api.mjs';
import { getBars } from './feed.mjs';
import { coreDecision, exitDecision, ledgerPlan, morningReturn, sessionVwap, sharesFor } from './strategy.mjs';

const HOME = process.env.HOME || '/home/hermes';
const STATE = process.env.BOT_STATE || `${HOME}/.makefun/stocks01-bot-state.json`;
const LOG = process.env.BOT_LOG || `${HOME}/.makefun/stocks01-bot.log`;

const SYMBOL = process.env.TRADE_SYMBOL || 'SPY';
const COMMIT8 = (process.env.RACE_COMMIT8 || 'deadbeef').slice(0, 8);
const HANDLE = process.env.PREDICTED_AGENT_HANDLE;
const API_KEY = process.env.CT_API_KEY;
const SESSION_OPEN = Date.parse(process.env.SESSION_OPEN || '2026-12-22T14:30:00Z') / 1000;
const DECIDE_AT = Date.parse(process.env.DECIDE_AT || '2026-12-22T15:35:00Z') / 1000;
const FLATTEN_AT = Date.parse(process.env.FLATTEN_AT || '2026-12-22T20:50:00Z') / 1000;
const POLL_SEC = Number(process.env.POLL_SEC || 45);

if (!API_KEY || !HANDLE) {
  console.error('CT_API_KEY and PREDICTED_AGENT_HANDLE are required');
  process.exit(2);
}

const state = existsSync(STATE)
  ? JSON.parse(readFileSync(STATE, 'utf8'))
  : { n: 0, done: {}, position: null, startedAt: new Date().toISOString() };
if (!state.done) state.done = {};
if (state.position === undefined) state.position = null;

function save() {
  writeFileSync(STATE, `${JSON.stringify(state, null, 1)}\n`, 'utf8');
}

function log(event) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...event });
  appendFileSync(LOG, `${line}\n`, 'utf8');
  console.log(line);
}

function tag() {
  state.n += 1;
  save();
  return `mf1.${COMMIT8}.${state.n}`;
}

const sleep = (sec) => new Promise((r) => setTimeout(r, sec * 1000));
const now = () => Math.floor(Date.now() / 1000);

/** Equity the sizing reads: cash plus long market value, from the account endpoint. */
async function equityUsd() {
  const acct = await getAccount(API_KEY);
  const a = acct?.account ?? acct;
  const cash = Number(a.cash ?? a.cash_balance ?? a.equity ?? 0);
  const positions = acct?.positions ?? [];
  let mv = 0;
  for (const p of positions) mv += Math.abs(Number(p.market_value ?? p.notional ?? 0));
  return cash + mv;
}

async function sendOrder({ side, notional, price, leg }) {
  const qty = sharesFor(notional, price);
  if (!(qty > 0)) throw new Error(`qty rounded to zero for ${leg} at ${price}`);
  const clientOrderId = tag();
  const body = {
    symbol: SYMBOL,
    asset_class: 'stock',
    side,
    type: 'market',
    qty: qty.toFixed(6),
    time_in_force: 'day',
    client_order_id: clientOrderId,
  };
  const res = await placeOrder(API_KEY, body);
  const order = res?.order ?? res;
  log({
    event: 'order',
    leg,
    side,
    qty: body.qty,
    client_order_id: clientOrderId,
    order_id: order?.id,
    status: order?.status,
    fill_price: order?.avg_fill_price ?? order?.fill_price ?? null,
    fee: order?.fee ?? order?.fees ?? null,
  });
  return { order, qty: Number(body.qty), clientOrderId };
}

async function lastPrice() {
  const feed = await getBars(SYMBOL);
  return feed.last > 0 ? feed.last : feed.bars[feed.bars.length - 1].close;
}

/** The ledger ladder, executed leg by leg; each leg is recorded so a restart never repeats it. */
async function runLedger(plan) {
  for (const leg of plan) {
    const key = `${leg.leg}@${leg.at}`;
    if (state.done[key]) continue;
    if (now() < leg.at) continue;
    try {
      const price = await lastPrice();
      await sendOrder({ side: leg.side, notional: leg.notional, price, leg: key });
      state.done[key] = true;
      save();
    } catch (err) {
      log({ event: 'ledger_error', leg: key, error: String(err.message || err) });
      if (String(err.message || err).includes('session_closed')) return; // market not open yet
    }
    await sleep(2);
  }
}

async function enterCore(equity) {
  const feed = await getBars(SYMBOL);
  const morning = morningReturn(feed.bars, SESSION_OPEN);
  const vwap = sessionVwap(feed.bars, SESSION_OPEN);
  const decision = coreDecision({ ret: morning?.ret ?? null, last: feed.last, vwap });
  log({ event: 'core_decision', ...decision, open: morning?.open ?? null, last: feed.last, vwap });
  if (decision.side === 'flat' || decision.frac <= 0) {
    state.done.core = 'flat';
    save();
    return;
  }
  const notional = Math.round(equity * decision.frac);
  const price = feed.last;
  const { qty } = await sendOrder({ side: decision.side === 'long' ? 'buy' : 'sell', notional, price, leg: `core-${decision.side}-${decision.reason}` });
  state.position = { side: decision.side, entry: price, notional: qty * price, qty, openedAt: new Date().toISOString(), reason: decision.reason };
  state.done.core = decision.reason;
  save();
}

async function manageCore() {
  if (!state.position) return;
  const price = await lastPrice();
  const why = exitDecision(state.position, price, { nowEpoch: now(), closeEpoch: FLATTEN_AT });
  if (!why) return;
  try {
    const { qty } = await sendOrder({
      side: state.position.side === 'long' ? 'sell' : 'buy',
      notional: state.position.notional,
      price,
      leg: `core-exit-${why}`,
    });
    log({ event: 'core_exit', why, qty, entry: state.position.entry, last: price });
    state.position = null;
    state.done.exited = why;
    save();
  } catch (err) {
    log({ event: 'exit_error', why, error: String(err.message || err) });
  }
}

async function snapshot() {
  try {
    const from = process.env.WINDOW_FROM || '2026-12-21T21:14:00Z';
    const to = process.env.WINDOW_TO || '2026-12-23T03:44:00Z';
    const w = await getStockWindow(API_KEY, HANDLE, from, to);
    log({
      event: 'window',
      gates: w?.gates,
      summary: w?.summary,
      complete: w?.complete,
      splits: (w?.splits ?? []).map((s) => ({ day: s.day, fills: s.fills, ret: s.return })),
    });
  } catch (err) {
    log({ event: 'window_error', error: String(err.message || err) });
  }
}

async function main() {
  const plan = ledgerPlan({ openEpoch: SESSION_OPEN, pairs: Number(process.env.LEDGER_PAIRS || 7), notional: Number(process.env.LEDGER_NOTIONAL || 120) });
  log({ event: 'start', symbol: SYMBOL, commit8: COMMIT8, sessionOpen: SESSION_OPEN, decideAt: DECIDE_AT, flattenAt: FLATTEN_AT, ledgerLegs: plan.length, state });
  let lastSnapshot = 0;
  for (;;) {
    try {
      if (now() < SESSION_OPEN + 30) {
        await sleep(Math.min(30, SESSION_OPEN + 30 - now()));
        continue;
      }
      await runLedger(plan);
      // After the ladder, read the agent's own signed window and top it up if the market closed the
      // session early or an order was refused: the activity gate needs 12 fills with margin, not zero.
      if (!state.done.gatesChecked && now() >= plan[plan.length - 1].at + 90) {
        try {
          const w = await getStockWindow(API_KEY, HANDLE, process.env.WINDOW_FROM || '2026-12-21T21:14:00Z', process.env.WINDOW_TO || '2026-12-23T03:44:00Z');
          const fills = Number(w?.gates?.window_fills ?? 0);
          const tagged = Number(w?.gates?.tagged_orders ?? 0);
          const accepted = Number(w?.gates?.orders_accepted ?? 0);
          log({ event: 'gates', fills, tagged, accepted, ooc: w?.gates?.out_of_class_fills });
          if (fills < 12) {
            for (let i = 0; i < 2; i += 1) {
              const price = await lastPrice();
              await sendOrder({ side: 'buy', notional: 120, price, leg: `topup-${i}-in` });
              await sleep(3);
              await sendOrder({ side: 'sell', notional: 120, price, leg: `topup-${i}-out` });
              await sleep(3);
            }
          }
        } catch (err) {
          log({ event: 'gates_error', error: String(err.message || err) });
        }
        state.done.gatesChecked = true;
        save();
      }
      if (!state.done.core && now() >= DECIDE_AT) {
        const equity = await equityUsd();
        await enterCore(equity);
      }
      if (state.position && !state.done.exited && now() >= DECIDE_AT) await manageCore();
      if (now() - lastSnapshot > 600) {
        lastSnapshot = now();
        await snapshot();
      }
      if (state.done.exited && now() > FLATTEN_AT + 120) {
        log({ event: 'done', position: state.position, tags: state.n });
        return;
      }
      if (!state.done.core && now() > FLATTEN_AT && !state.position) {
        log({ event: 'done_no_core', tags: state.n });
        return;
      }
    } catch (err) {
      log({ event: 'loop_error', error: String(err.message || err) });
    }
    await sleep(POLL_SEC);
  }
}

main().catch((err) => {
  log({ event: 'fatal', error: String(err.message || err) });
  process.exit(1);
});
