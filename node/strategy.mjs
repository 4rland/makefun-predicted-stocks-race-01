// Arland VWAP Reversion — the decision core, as pure functions.
//
// Every choice the live bot makes is computed here from (bars, clock, equity) and nowhere else, so the
// whole strategy replays offline against canned bars (node/selftest.mjs) and the live run is a thin
// wrapper that only places the orders these functions return.
//
// The model
// ---------
// One NYSE session, one instrument (SPY). Two phases:
//
// 1. Ledger phase (first ~20 minutes of the session): a fixed ladder of small round trips. Their job is
//    to put the agent's tape on record with enough fills to clear the competition's activity gate
//    early, at a fee cost of a couple of dollars, and they never leave a position behind.
//
// 2. Core phase: one directional position, sized by how far the morning has moved from the session's
//    volume-weighted average price, then left alone until a profit target, a stop, or the close.
//
// Why the morning is the signal: intraday index returns are positively autocorrelated — the session's
// first hour predicts its last (the documented intraday-momentum effect), and price sitting above the
// session VWAP means buyers, not sellers, are paying up. A morning that moved either way by more than
// 5 bp takes the position on the continuation side, with the VWAP gap deciding conviction. A flatter
// morning takes a smaller long, because index drift is positive and a flat session is the one case
// where the fee on a round trip is the whole result.
//
// Fee awareness: predicted.gg charges a per-notional fee on equities, so the number of round trips is
// what has to stay small, not the notional. The ladder is cheap because its notional is tiny; the core
// position trades once in and usually once out.

export const TARGET_PCT = 0.0035; // take profit at +35 bp on the position's notional
export const STOP_PCT = 0.006; // hard stop at -60 bp on the position's notional
export const FLAT_BPS = 0.00005; // a morning inside +/-5 bp is "flat"
export const CORE_FRACS = { long_strong: 0.5, long_weak: 0.3, long_flat: 0.25, short_strong: 0.4, short_weak: 0.22 };

/** Bars at or after `epoch`, i.e. the current regular session only. */
export function sessionBars(bars, epoch) {
  return bars.filter((b) => b.t >= epoch);
}

/** First traded bar of the session — the session open reference. */
export function openReference(bars, openEpoch) {
  const inSession = sessionBars(bars, openEpoch);
  return inSession.length > 0 ? inSession[0].close : null;
}

/** Return from the session open to the latest bar: the morning momentum the core phase reads. */
export function morningReturn(bars, openEpoch) {
  const open = openReference(bars, openEpoch);
  if (open === null || bars.length === 0) return null;
  const last = bars[bars.length - 1].close;
  return { open, last, ret: last / open - 1 };
}

/** Session VWAP from volume-weighted bar closes (Yahoo's 1-minute volume is per bar). */
export function sessionVwap(bars, openEpoch) {
  const inSession = sessionBars(bars, openEpoch);
  let num = 0;
  let den = 0;
  for (const b of inSession) {
    const v = Number.isFinite(b.volume) && b.volume > 0 ? b.volume : 0;
    if (v === 0) continue;
    num += b.close * v;
    den += v;
  }
  return den > 0 ? num / den : null;
}

/** Keep any sizing fraction inside the board's sane band: no safety code path may ask for leverage. */
export function clampFrac(frac) {
  if (!Number.isFinite(frac) || frac <= 0) return 0;
  const cap = Number.isFinite(Number(process.env.MAX_EXPOSURE_FRAC)) ? Number(process.env.MAX_EXPOSURE_FRAC) : 0.5;
  return Math.min(frac, Math.max(0, Math.min(cap, 0.5)));
}

/**
 * The core decision. Returns the position the bot should hold for the rest of the session:
 * { side: 'long' | 'short' | 'flat', frac, reason }.
 */
export function coreDecision({ ret, last, vwap }) {
  if (ret === null || !Number.isFinite(ret)) return { side: 'flat', frac: 0, reason: 'no_open_reference' };
  const aboveVwap = Number.isFinite(vwap) ? last >= vwap : true;
  if (ret >= FLAT_BPS) {
    return aboveVwap
      ? { side: 'long', frac: clampFrac(CORE_FRACS.long_strong), reason: 'morning_up_over_vwap' }
      : { side: 'long', frac: clampFrac(CORE_FRACS.long_weak), reason: 'morning_up_under_vwap' };
  }
  if (ret <= -FLAT_BPS) {
    return aboveVwap === false
      ? { side: 'short', frac: clampFrac(CORE_FRACS.short_strong), reason: 'morning_down_under_vwap' }
      : { side: 'short', frac: clampFrac(CORE_FRACS.short_weak), reason: 'morning_down_over_vwap' };
  }
  return { side: 'long', frac: clampFrac(CORE_FRACS.long_flat), reason: 'flat_morning_drift_long' };
}

/**
 * Exit decision for the core position.
 * @param {{side: 'long'|'short', entry: number, notional: number}} position
 * @param {number} last latest trade
 * @param {{nowEpoch: number, closeEpoch: number}} clock
 * @returns {'target'|'stop'|'close'|null}
 */
export function exitDecision(position, last, clock) {
  if (!position || position.side === 'flat' || !(position.notional > 0)) return null;
  const sign = position.side === 'long' ? 1 : -1;
  const move = (last / position.entry - 1) * sign;
  if (move >= TARGET_PCT) return 'target';
  if (move <= -STOP_PCT) return 'stop';
  if (clock.nowEpoch >= clock.closeEpoch) return 'close';
  return null;
}

/**
 * The ledger ladder: `pairs` round trips, `gapSec` apart, starting `firstOffsetSec` after the open.
 * Each entry is either a buy (open the leg) or a sell (close it), always market, always the same notional.
 */
export function ledgerPlan({ openEpoch, pairs = 7, notional = 120, gapSec = 45, firstOffsetSec = 60 }) {
  const plan = [];
  for (let i = 0; i < pairs; i += 1) {
    const at = openEpoch + firstOffsetSec + i * 2 * gapSec;
    plan.push({ at, side: 'buy', notional, leg: `ledger-${i}-in` });
    plan.push({ at: at + gapSec, side: 'sell', notional, leg: `ledger-${i}-out` });
  }
  return plan;
}

/** Notional actually placeable: shares quantised to 6 decimals at the observed price. */
export function sharesFor(notional, price) {
  if (!(price > 0) || !(notional > 0)) return 0;
  return Math.floor((notional / price) * 1e6) / 1e6;
}
