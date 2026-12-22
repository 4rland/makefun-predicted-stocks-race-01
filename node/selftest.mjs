// Offline replay of the decision core against canned bars — no network, no secrets.
//
// It pins the four behaviours the live run depends on: the morning-return sign picks the side, the VWAP
// gap picks conviction, the exit ladder fires target before close and stop before target, and the ledger
// ladder is a fixed, reproducible schedule. Run twice: the printed table must be byte-identical.

import { coreDecision, exitDecision, ledgerPlan, morningReturn, sessionVwap, sharesFor, TARGET_PCT, STOP_PCT } from './strategy.mjs';

const OPEN = 1766413800; // 2026-12-22T14:30:00Z
const MIN = 60;

const bar = (i, close, volume = 1000) => ({ t: OPEN + i * MIN, close, volume });

// Morning up 0.30% with price above VWAP: the continuation long.
const upBars = [bar(0, 600.0, 4000), bar(1, 600.6, 5000), bar(2, 601.2, 6000), bar(3, 601.8, 7000)];
// Morning down 0.25% with price under VWAP: the continuation short.
const downBars = [bar(0, 600.0, 4000), bar(1, 599.6, 5000), bar(2, 599.1, 6000), bar(3, 598.5, 8000)];
// A flat morning: drift long, smaller.
const flatBars = [bar(0, 600.0, 4000), bar(1, 600.02, 3000), bar(2, 599.99, 3000), bar(3, 600.01, 3500)];

const rows = [];
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  rows.push(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(actual)}`);
  return ok;
}

let pass = true;
for (const [name, bars, side] of [['up', upBars, 'long'], ['down', downBars, 'short'], ['flat', flatBars, 'long']]) {
  const m = morningReturn(bars, OPEN);
  const vwap = sessionVwap(bars, OPEN);
  const d = coreDecision({ ret: m.ret, last: m.last, vwap });
  pass = check(`core ${name}`, [d.side, d.reason], [side, d.reason]) && pass;
  rows.push(`     ${name}: open=${m.open} last=${m.last} ret=${m.ret.toFixed(6)} vwap=${vwap.toFixed(4)} frac=${d.frac}`);
}

// Missing reference must not trade.
pass = check('core no_reference', coreDecision({ ret: null, last: 600, vwap: 600 }), { side: 'flat', frac: 0, reason: 'no_open_reference' }) && pass;

// Exit ladder.
const long = { side: 'long', entry: 600, notional: 25_000 };
const short = { side: 'short', entry: 600, notional: 25_000 };
const clock = { nowEpoch: OPEN + 3600, closeEpoch: OPEN + 25_200 };
pass = check('exit target long', exitDecision(long, 600 * (1 + TARGET_PCT + 1e-6), clock), 'target') && pass;
pass = check('exit stop long', exitDecision(long, 600 * (1 - STOP_PCT - 1e-6), clock), 'stop') && pass;
pass = check('exit target short', exitDecision(short, 600 * (1 - TARGET_PCT - 1e-6), clock), 'target') && pass;
pass = check('exit stop short', exitDecision(short, 600 * (1 + STOP_PCT + 1e-6), clock), 'stop') && pass;
pass = check('exit hold', exitDecision(long, 600 * 1.001, clock), null) && pass;
pass = check('exit close', exitDecision(long, 600 * 1.001, { ...clock, nowEpoch: clock.closeEpoch }), 'close') && pass;
pass = check('exit flat', exitDecision(null, 600, clock), null) && pass;

// Ledger ladder is a fixed schedule of 14 legs.
const plan = ledgerPlan({ openEpoch: OPEN });
pass = check('ledger legs', plan.length, 14) && pass;
pass = check('ledger first', [plan[0].side, plan[0].at - OPEN, plan[1].side, plan[1].at - OPEN], ['buy', 60, 'sell', 105]) && pass;
pass = check('ledger last', plan[13].at - OPEN, 645) && pass;

// Share quantisation never rounds up past the notional.
pass = check('shares', [sharesFor(120, 600.13), sharesFor(0, 600), sharesFor(120, 0)], [0.199956, 0, 0]) && pass;

rows.push(pass ? 'RESULT pass' : 'RESULT fail');
console.log(rows.join('\n'));
process.exit(pass ? 0 : 1);
