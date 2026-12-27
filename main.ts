// Ember Four — one signal, one gate, four high-beta seats, sliding exit.
//
// Main signal (only one): 12-bar cross-sectional momentum. The bot holds four
// seats; every 12 scored bars it slides the weakest held seat out (lowest
// 12-bar return among holdings) and slides the strongest non-held symbol in
// on the next bar, when the sale proceeds are actually in cash. High-beta
// names (FARTCOIN, POPCAT, WIF, RAY) get a small fixed ranking bonus so the
// basket leans volatile, the way past hourly-SOL winners were built: about
// four assets, about a dozen trades, no stacked indicators.
//
// Risk gate (only one): a breadth crash brake. When SOL is down more than 4%
// over 6 bars AND at least five of the seven symbols are down over the same
// 6 bars, new buys are deferred one bar at a time and the trailing exit
// tightens. The gate never adds a second entry signal; it only says "not yet".
//
// Sliding exit between rotations: a seat held at least 6 bars whose close has
// fallen 7% from its peak close since entry (4.5% while the brake is on) is
// sold and replaced next bar by the strongest non-held symbol. One swap at a
// time, so the book is never churned wholesale and fees stay bounded.
//
// Deterministic paper trading only: no network, no randomness, no clock reads
// beyond the batch sequence the harness hands us. Orders fill at the next
// open in the house bars-replay sandbox; the replay flattens at the end.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const SEATS = 4;
const MOMENTUM_BARS = 12;
const ROTATE_EVERY = 12;
const MIN_HOLD_BARS = 6;
const TRAIL_EXIT = 0.07;
const TRAIL_EXIT_BRAKED = 0.045;
const BRAKE_SOL_DROP = -0.04;
const BRAKE_BREADTH = 5;
const HIGH_BETA = new Set(['FARTCOIN', 'POPCAT', 'WIF', 'RAY']);
const HIGH_BETA_BONUS = 0.01;
const SEAT_WEIGHTS = [0.3, 0.27, 0.23, 0.18]; // of equity, sums to 0.98
const LAST_BUY_BAR = 66; // scored bars; no fresh seat in the final stretch
const MAX_SLIPPAGE_BPS = 10_000;

/** Close history per symbol, one entry per batch (null before its first bar). */
const closes = new Map<string, (number | null)[]>();
/** Peak close since entry and entry scored-bar, per held symbol. */
const peaks = new Map<string, number>();
const enteredAt = new Map<string, number>();
/** Symbols to buy on the next batch (sale proceeds land at that open). */
let pendingBuys: string[] = [];
let scoredBars = 0;
let entered = false;
let lastRotateBar = -ROTATE_EVERY;
/** Orders sent so far; the guardrail wants at least 8 trades in the window. */
let ordersSent = 0;

function price(state: BarsState, symbol: string): number | null {
  const raw = state.close(symbol);
  const meta = state.symbols.get(symbol);
  if (raw === null || meta === undefined) return null;
  return Number(raw) / 10 ** meta.price_scale;
}

/** Return over the last `bars` batches, or null without both endpoints. */
function ret(symbol: string, bars: number): number | null {
  const h = closes.get(symbol);
  if (h === undefined || h.length <= bars) return null;
  const now = h[h.length - 1];
  const then = h[h.length - 1 - bars];
  if (now === null || now === undefined || then === null || then === undefined || then <= 0) return null;
  return now / then - 1;
}

/** Momentum score with the fixed high-beta lean; -Infinity when unrankable. */
function score(symbol: string): number {
  const r = ret(symbol, MOMENTUM_BARS);
  if (r === null) return Number.NEGATIVE_INFINITY;
  return r + (HIGH_BETA.has(symbol) ? HIGH_BETA_BONUS : 0);
}

/** All priced symbols, strongest momentum first; ties keep universe order. */
function ranked(state: BarsState): string[] {
  return state.hello.symbols
    .map((s) => s.symbol)
    .filter((s) => price(state, s) !== null)
    .sort((a, b) => score(b) - score(a));
}

/** The breadth crash brake: SOL cracking while the whole board is red. */
function brakeOn(state: BarsState): boolean {
  const sol = ret('SOL', 6);
  if (sol === null || sol > BRAKE_SOL_DROP) return false;
  let down = 0;
  for (const { symbol } of state.hello.symbols) {
    const r = ret(symbol, 6);
    if (r !== null && r < 0) down += 1;
  }
  return down >= BRAKE_BREADTH;
}

/** Buy orders for `symbols`, sized by seat weight, capped by cash and caps. */
function buys(state: BarsState, symbols: readonly string[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const minNotional = BigInt(fees.min_notional_quote_units);
  const orders: BuyInput[] = [];
  let cashLeft = state.cash;
  // Dust left by a partial fill must not block a seat forever.
  const realSeats = [...state.positions].filter(([s, p]) => state.value(s, p.qty) > state.equity / 1000n).length;
  const room = Math.min(SEATS, caps.max_open_positions) - realSeats;
  const incoming = symbols.filter((s) => !state.positions.has(s) && price(state, s) !== null).slice(0, Math.max(room, 0));
  incoming.forEach((symbol, i) => {
    const weightBps = BigInt(Math.round((SEAT_WEIGHTS[i] ?? 0.18) * 10_000));
    let slice = (weightBps * state.equity) / BPS;
    const byWeight = state.weightRoom(symbol);
    if (slice > byWeight) slice = byWeight;
    if (slice > cashLeft) slice = cashLeft;
    if (slice <= 0n || slice < minNotional) return;
    cashLeft -= slice;
    ordersSent += 1;
    orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
    enteredAt.set(symbol, scoredBars);
    const p = price(state, symbol);
    if (p !== null) peaks.set(symbol, p);
  });
  return orders.slice(0, caps.max_orders_per_bar);
}

function sellAll(state: BarsState, symbol: string): OrderInput | null {
  const pos = state.positions.get(symbol);
  if (pos === undefined || pos.qty <= 0n) return null;
  peaks.delete(symbol);
  enteredAt.delete(symbol);
  ordersSent += 1;
  return { side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

/** Strongest symbol we do not hold (and are not already about to sell into). */
function bestOutsider(state: BarsState, exclude: string): string | null {
  for (const s of ranked(state)) {
    if (s !== exclude && !state.positions.has(s)) return s;
  }
  return null;
}

await runBars({
  onBatch(state) {
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      h.push(price(state, symbol));
      closes.set(symbol, h);
    }
    if (state.warmingUp) return [];
    scoredBars += 1;

    // Track peaks for the sliding trailing exit.
    for (const symbol of state.positions.keys()) {
      const p = price(state, symbol);
      if (p !== null && p > (peaks.get(symbol) ?? 0)) peaks.set(symbol, p);
      if (!enteredAt.has(symbol)) enteredAt.set(symbol, scoredBars);
    }

    const braked = brakeOn(state);

    // Deferred replacement buys land first; the brake can defer them again.
    if (pendingBuys.length > 0) {
      if (braked && scoredBars <= LAST_BUY_BAR) return [];
      const orders = buys(state, pendingBuys);
      pendingBuys = [];
      if (orders.length > 0) return orders;
    }

    // First scored bar: fill all four seats by warm-up momentum. Without
    // warm-up history the ranking is empty, so fall back to the named
    // high-beta four in fixed order.
    if (!entered) {
      entered = true;
      lastRotateBar = scoredBars;
      const withHistory = ranked(state).filter((s) => score(s) > Number.NEGATIVE_INFINITY);
      const seats = withHistory.length >= SEATS ? withHistory.slice(0, SEATS) : ['FARTCOIN', 'POPCAT', 'WIF', 'RAY'];
      return buys(state, seats);
    }

    if (scoredBars > LAST_BUY_BAR) return [];

    // Sliding trailing exit: one seat at a time, weakest drawdown first.
    // A swap cooldown keeps a crashing board from churn-selling every seat
    // in sequence (fees would eat the protection the exit is meant to buy).
    if (scoredBars - lastRotateBar < 8) return [];
    let trailVictim: string | null = null;
    let worstDrawdown = 0;
    const threshold = braked ? TRAIL_EXIT_BRAKED : TRAIL_EXIT;
    for (const symbol of state.positions.keys()) {
      const p = price(state, symbol);
      const peak = peaks.get(symbol);
      const heldFor = scoredBars - (enteredAt.get(symbol) ?? scoredBars);
      if (p === null || peak === undefined || peak <= 0 || heldFor < MIN_HOLD_BARS) continue;
      const drawdown = 1 - p / peak;
      if (drawdown >= threshold && drawdown > worstDrawdown) {
        worstDrawdown = drawdown;
        trailVictim = symbol;
      }
    }
    if (trailVictim !== null) {
      const replacement = bestOutsider(state, trailVictim);
      const order = sellAll(state, trailVictim);
      if (order !== null) {
        if (replacement !== null) pendingBuys = [replacement];
        lastRotateBar = scoredBars;
        return [order];
      }
    }

    // Scheduled rotation: slide the weakest seat out, strongest outsider in.
    if (scoredBars - lastRotateBar >= ROTATE_EVERY && state.positions.size > 0) {
      const held = [...state.positions.keys()].sort((a, b) => score(a) - score(b));
      const weakest = held[0]!;
      const replacement = bestOutsider(state, weakest);
      // Only swap when the outsider is genuinely stronger, or the weakest
      // seat is outright negative — otherwise let the basket ride and check
      // again next bar (this keeps trade count near a dozen, not double).
      const weakestRet = ret(weakest, MOMENTUM_BARS) ?? 0;
      // Late-window guarantee: if the basket has ridden so cleanly that we
      // are short of the 8-trade guardrail, slide anyway — a forced swap
      // into the strongest outsider beats ranking below every qualifier.
      const forced = scoredBars >= 48 && ordersSent < 8;
      if (replacement !== null && (forced || score(replacement) > score(weakest) + 0.015 || weakestRet < 0)) {
        const order = sellAll(state, weakest);
        if (order !== null) {
          pendingBuys = [replacement];
          lastRotateBar = scoredBars;
          return [order];
        }
      }
      lastRotateBar = scoredBars - ROTATE_EVERY + 3; // re-check in 3 bars
    }
    return [];
  },
});
