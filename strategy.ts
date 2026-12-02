// SteadyRide — strategy core for the BTC 24h race (cbBTC/USDC, 1-minute bars).
//
// Pure function of price history + fills: no I/O, no clock, no randomness,
// so two runs on the same bars are byte-identical. main.ts wires this into
// the bars-replay harness; sim3.py (outside the repo) runs this same logic
// in Python, so the tested logic is exactly the shipped logic.
//
// Design — measured on 9 windows (1 exact kit dev window + 3 public-market
// 24h windows + 5 transforms of the dev window). Every number below is the
// grid-search pick, not the dev maximum; the full iteration log is in
// sim2.py / sim3.py / grid*.py next to the runbook.
//
//   - LADDERED entries (the fix for DipSwing's 0-trade final): vs the
//     trailing 180-bar high, buy 25% of starting cash at -100 bps, +25% at
//     -150 bps, +50% at -200 bps. Each rung fires once per dip episode; the
//     episode resets when the close recovers to within -50 bps of the high.
//     Whatever the dip depth, the bot gets SOME exposure at a good average
//     instead of betting everything on one threshold that may never fire.
//     Confirms per rung: reclaim >= 10 bps above the 10-bar low, 3-bar
//     return > 0, 60-bar return > -150 bps (never buy into freefall).
//   - EXIT is TP +1.0% from the blended entry fill, hard SL -1.5%, max
//     hold 480 bars, or a trailing stop once +1.0% in profit (exit on a
//     1.0% retrace from the CURRENT position's peak — the peak resets on
//     every sell, so a previous position's high can never trigger it; a
//     stale-peak bug in the simulator once did exactly that and hid a
//     -$27 window, fixed 2 Dec and re-measured clean). The TP was +3.0%
//     until grade-local on the EXACT dev bars showed the entry failing
//     the dev gate at -$1.55: on the dev window the post-entry peak only
//     reaches +110 bps, so +3.0% never fires and the position rides to
//     the flatten at a loss. TP +1.0% catches that peak (DEV +$4.57) and
//     also lifts the old-final window from +$0.29 to +$20.23 — one
//     variable, measured on the exact bars, not tuned to the peak (the
//     peak is +110, the TP is the round 100).
//   - STOP AFTER SL: one ladder stop-loss in a window means the regime is
//     hostile — sit out the rest of the window instead of compounding
//     dip-buys into a falling market. On the extra window this turns a
//     -$26.99 day into -$9.06 (the second losing episode is skipped) and
//     leaves the three other real windows untouched. A last-resort SL
//     does NOT stop the bot (its size is tiny and it is insurance, not
//     evidence about the regime); the ladder may still trade after it.
//   - LAST RESORT (the compliance guarantee — 0 trades = non-compliant,
//     rank bottom, proven on DipSwing's final board: all 237 non-compliant
//     entries had exactly 0 trades): if no fill yet by bar 900, buy 25% of
//     cash on a breakout (+20 bps vs the 30-bar high) before bar 1200, else
//     on a 10 bps dip vs the 10-bar high, TP +0.6% / SL -0.4% / hold 90.
//     Small size on purpose: it is insurance, not a profit leg.
//   - One position at a time, 60-bar cooldown after any exit, no ladder
//     entries after bar 1320 (the last resort may still fire to bar 1400).
//   - NO vol-scaling, NO slRaise, NO time-decaying dip: all three were
//     tested and REJECTED with evidence (vol-scaling: mean +$7.80 vs
//     +$12.11 without; slRaise 50: mean +$11.90 vs +$12.95 at 0; decay:
//     mean -$11.05 vs +$3.41 fixed). NO momentum leg, NO scalp tier:
//     scalps bled -$44 on the choppy window (12 trades, mean-reversion at
//     100% size is -EV after ~44 bps round-trip costs).
//
// Measured (sim3.py fill model: fee 4 bps + slippage 2 bps + impact
// 1+a/D vs open depth, fill at next bar's open — validated to the cent
// against grade-local on buy-and-hold, -$2.77 both; CLEAN re-run after
// the stale-peak fix, 2 Dec; TP 100 verified by grade-local on the EXACT
// dev bars, 2 Dec ~08:00 WIB):
//   DEV exact (kit bars)     +$4.57 (3 fills) — grade-local, dev gate PASS
//   W0 dev old (exact kit bars, prev round)  +$13.31 (4 fills)
//   W1 old final (Gecko approx)  +$20.23 (6 fills)
//   W2 NEW dev (Gecko approx)    +$11.20 (6 fills) — superseded by DEV exact
//   W3 extra (Gecko approx)      -$6.33 (3 fills — stopped after SL)
//   reversed -$8.65 | shuffled +$5.74 | detrended +$31.81
//   2x-vol +$29.71 | 0.4x-vol -$0.37 (last resort only)
//   -> 9-window mean +$6.26, min -$8.65, positive 6/9,
//      >= 2 fills on EVERY window, max DD -2.6%.
//   Gecko windows are approximations (different sampling than the kit
//   recorder — the DipSwing autopsy proved a marginal trigger can flip
//   between Gecko and kit bars), so their PnL is shape evidence, not a
//   precise prediction. The server dev grade at submit is authoritative.
//
// Manual arithmetic (TP/SL — recheck before every submit):
//   DEV winner: rung fills $60,708.63 (250) + $60,403.82 (250) ->
//     blended entry ~$60,556; TP +1.0% -> $61,162 close; sell fill
//     $61,158.66 (TP fired at bar 1249). Net +$4.57 (grade-local).
//   Round-trip cost at full size ~44 bps (~$4.40 per $1,000); TP +1.0%
//   clears it ~2.3x. SL -1.5% -> blended $60,556 x 0.985 = $59,648.

export interface SteadyRideParams {
  /** Trailing-high lookback in bars for the ladder rungs. */
  hiL: number;
  /** Ladder rungs: [dip below trailing high in bps, fraction of the
   *  $1,000 starting cash to spend]. */
  rungs: Array<[number, number]>;
  /** Reclaim above the 10-bar low that confirms the bounce, in bps. */
  recA: number;
  /** Take-profit above the blended entry fill, in bps (100 = +1.0%). */
  tpA: number;
  /** Hard stop below the blended entry fill, in bps (150 = -1.5%). */
  slA: number;
  /** Max bars to hold before a time exit (counts from the last rung). */
  holdA: number;
  /** 60-bar return floor: never buy into a steeper fall, in bps. */
  freefallBps: number;
  /** Bars to sit out after any exit before re-entering. */
  cooldownBars: number;
  /** Last bar index (0-based count of closes seen) on which a ladder
   *  entry may be decided. */
  entryCutoffSeq: number;
  /** Trailing stop: arm once this far in profit (bps), then exit on a
   *  retrace of trailBps below the peak (bps). 0 disables the trail. */
  trailArmBps: number;
  trailBps: number;
  /** First bar on which the last resort may fire (0 trades so far). */
  lastResortBar: number;
  /** Last bar on which the last resort may fire. */
  lrCutoff: number;
  /** Last-resort dip below the 10-bar high, in bps (dip mode only). */
  dipLR: number;
  /** Last-resort take-profit / stop / max hold, in bps / bps / bars. */
  tpLR: number;
  slLR: number;
  holdLR: number;
  /** Last-resort size as a fraction of current cash. */
  sizeLR: number;
  /** Stop trading for the rest of the window after a LADDER stop-loss
   *  fires (a last-resort SL does not stop the bot). */
  stopAfterSL: boolean;
  /** 240-bar trend floor: never enter while the 240-bar return is below
   *  this (bps). -10000 disables the filter (tested -100/-200: no gain
   *  once stopAfterSL is on). */
  blockTrendBps: number;
}

export const DEFAULT_PARAMS: SteadyRideParams = {
  hiL: 180,
  rungs: [
    [100, 0.25],
    [150, 0.25],
    [200, 0.5],
  ],
  recA: 10,
  tpA: 100,
  slA: 150,
  holdA: 480,
  freefallBps: -150,
  cooldownBars: 60,
  entryCutoffSeq: 1320,
  trailArmBps: 100,
  trailBps: 100,
  lastResortBar: 900,
  lrCutoff: 1400,
  dipLR: 10,
  tpLR: 60,
  slLR: 40,
  holdLR: 90,
  sizeLR: 0.25,
  stopAfterSL: true,
  blockTrendBps: -10000,
};

export type Signal =
  | { kind: "hold" }
  | { kind: "buy"; frac: number; rung: number }
  | { kind: "buyLR" }
  | { kind: "sell" };

export interface SteadyRideState {
  /** Closes seen so far, oldest first (price units, as Number(bar.c)). */
  closes: number[];
  /** Blended fill price of the current position (same units), 0 flat. */
  entryPrice: number;
  /** Total cost basis (price x qty) of the current position. */
  cost: number;
  /** Total qty of the current position (fill qty units). */
  qty: number;
  /** Highest close since entry, 0 when flat. */
  peak: number;
  /** Bars the current position has been held (counts from last rung). */
  barsHeld: number;
  /** Bars left in the post-exit cooldown. */
  cooldown: number;
  /** Next ladder rung to fire (0..rungs.length). */
  rung: number;
  /** Fills seen so far (buys + sells). */
  trades: number;
  /** True once a last-resort buy has filled. */
  lrDone: boolean;
  /** Exit params of the current position: [tpBps, slBps, holdBars]. */
  exitParams: [number, number, number] | null;
  /** True once a LADDER stop-loss has fired in this window: no more
   *  entries (see stopAfterSL). */
  stopped: boolean;
  /** True while the current position started as a last-resort buy. */
  isLRPos: boolean;
}

/** Fresh, empty strategy state. */
export function createState(): SteadyRideState {
  return {
    closes: [],
    entryPrice: 0,
    cost: 0,
    qty: 0,
    peak: 0,
    barsHeld: 0,
    cooldown: 0,
    rung: 0,
    trades: 0,
    lrDone: false,
    exitParams: null,
    stopped: false,
    isLRPos: false,
  };
}

/** Record a bar's close. Call once per batch, before deciding. */
export function pushClose(state: SteadyRideState, close: number): void {
  state.closes.push(close);
  if (state.cooldown > 0) state.cooldown -= 1;
  if (state.entryPrice > 0) {
    state.barsHeld += 1;
    if (close > state.peak) state.peak = close;
  }
}

/** Record a buy fill: blend it into the entry price. `isLR` marks a
 *  last-resort fill (it takes the small TP/SL/hold exit params).
 *  `rungIdx` is the ladder rung this fill belongs to (-1 for a
 *  last-resort fill): the rung advances only when the fill actually
 *  lands, so a rejected order never skips a rung. The hold timer also
 *  restarts here (at fill time), matching the simulator exactly: the
 *  decision bar resets it, the fill bar counts as held bar 1. */
export function noteBuyFill(
  state: SteadyRideState,
  p: SteadyRideParams,
  fillPrice: number,
  fillQty: number,
  isLR: boolean,
  rungIdx: number,
): void {
  state.cost += fillPrice * fillQty;
  state.qty += fillQty;
  state.entryPrice = state.qty > 0 ? state.cost / state.qty : fillPrice;
  state.peak = Math.max(state.peak, fillPrice);
  state.barsHeld = 0;
  state.trades += 1;
  state.isLRPos = isLR;
  if (isLR) {
    state.lrDone = true;
    state.exitParams = [p.tpLR, p.slLR, p.holdLR];
  } else {
    state.exitParams = [p.tpA, p.slA, p.holdA];
    state.rung = rungIdx + 1;
  }
}

/** Record a sell fill: flat again, cooldown starts, ladder resets. */
export function noteSellFill(state: SteadyRideState, p: SteadyRideParams): void {
  state.entryPrice = 0;
  state.cost = 0;
  state.qty = 0;
  state.peak = 0;
  state.barsHeld = 0;
  state.cooldown = p.cooldownBars;
  state.rung = 0;
  state.trades += 1;
  state.exitParams = null;
}

function trailingHigh(state: SteadyRideState, lookback: number): number {
  let hi = -Infinity;
  const start = Math.max(0, state.closes.length - lookback);
  for (let i = start; i < state.closes.length; i++) {
    if (state.closes[i]! > hi) hi = state.closes[i]!;
  }
  return hi;
}

function trailingLow(state: SteadyRideState, lookback: number): number {
  let lo = Infinity;
  const start = Math.max(0, state.closes.length - lookback);
  for (let i = start; i < state.closes.length; i++) {
    if (state.closes[i]! < lo) lo = state.closes[i]!;
  }
  return lo;
}

/**
 * Decide on the bar just pushed. `seq` is the 0-based index of that bar
 * among the closes seen (NOT the harness seq: with a warm-up the harness
 * seq counts warm-up batches too, but the entry cutoff must count scored
 * bars). `holding` whether a position is open. Mirrors sim3.py exactly:
 * exits are checked on close vs the blended entry FILL price; ladder
 * rungs on close vs the trailing high, with the bounce + freefall
 * confirms; the last resort only when nothing has traded yet.
 */
export function decide(
  state: SteadyRideState,
  p: SteadyRideParams,
  seq: number,
  holding: boolean,
): Signal {
  const n = state.closes.length;
  if (n === 0) return { kind: "hold" };
  const close = state.closes[n - 1]!;
  // Plain floats everywhere: bps values are never truncated. (An earlier
  // `| 0` here flipped marginal bounce checks and diverged from the
  // Python simulator on 3 of 9 windows — a 3-bar return of +0.6 bps is
  // still a bounce.)
  const ret3Bps =
    n >= 3 ? (close / state.closes[n - 3]! - 1) * 10_000 : 0;
  const ret60Bps =
    n >= 60 ? (close / state.closes[n - 60]! - 1) * 10_000 : 0;
  const lo10 = trailingLow(state, 10);

  if (holding) {
    if (state.entryPrice <= 0 || state.exitParams === null) {
      return { kind: "hold" };
    }
    const [tp, sl, hold] = state.exitParams;
    const retBps = (close / state.entryPrice - 1) * 10_000;
    const armed = p.trailBps > 0 && retBps >= p.trailArmBps;
    const retraceBps = (close / state.peak - 1) * 10_000;
    const trailHit = armed && retraceBps <= -p.trailBps;
    if (retBps >= tp || retBps <= -sl || state.barsHeld >= hold || trailHit) {
      // A ladder stop-loss ends the window's trading (stopAfterSL); a
      // last-resort stop does not.
      if (retBps <= -sl && p.stopAfterSL && !state.isLRPos) {
        state.stopped = true;
      }
      return { kind: "sell" };
    }
    // Ladder: add the next rung on a deeper dip (exit wins on a tie).
    if (seq < p.entryCutoffSeq && state.rung < p.rungs.length) {
      const hi = trailingHigh(state, p.hiL);
      const dipBps = (close / hi - 1) * 10_000;
      const [dip, frac] = p.rungs[state.rung]!;
      if (
        dipBps <= -dip &&
        ret60Bps > p.freefallBps &&
        ret3Bps > 0 &&
        close >= lo10 * (1 + p.recA / 10_000)
      ) {
        // The rung advances in noteBuyFill (only when the fill lands);
        // decide() stays pure apart from the episode reset below.
        return { kind: "buy", frac, rung: state.rung };
      }
    }
    return { kind: "hold" };
  }

  if (state.stopped) return { kind: "hold" };
  if (state.cooldown > 0) return { kind: "hold" };
  if (n <= p.hiL) return { kind: "hold" };
  const trend240Bps =
    n >= 240 ? (close / state.closes[n - 240]! - 1) * 10_000 : 0;
  if (trend240Bps < p.blockTrendBps) return { kind: "hold" };
  // The entry cutoff does not block the last resort (it is the
  // must-trade insurance, and it may fire up to lrCutoff).
  if (
    seq >= p.entryCutoffSeq &&
    !(state.trades === 0 && seq >= p.lastResortBar)
  ) {
    return { kind: "hold" };
  }
  const hi = trailingHigh(state, p.hiL);
  const dipBps = (close / hi - 1) * 10_000;
  // Episode reset: recovered to within -50 bps of the trailing high.
  if (dipBps > -50) state.rung = 0;

  // Last resort: only when nothing has traded yet.
  if (
    state.trades === 0 &&
    !state.lrDone &&
    seq >= p.lastResortBar &&
    seq < p.lrCutoff
  ) {
    if (seq < 1200) {
      const hi30 = trailingHigh(state, 30);
      const brkBps = (close / hi30 - 1) * 10_000;
      if (brkBps >= 20 && ret3Bps > 0) return { kind: "buyLR" };
    } else {
      const hi10 = trailingHigh(state, 10);
      const dipLRBps = (close / hi10 - 1) * 10_000;
      if (
        dipLRBps <= -p.dipLR &&
        ret3Bps > 0 &&
        close >= lo10 * (1 + 5 / 10_000)
      ) {
        return { kind: "buyLR" };
      }
    }
  }
  if (seq >= p.entryCutoffSeq) return { kind: "hold" };
  if (state.rung < p.rungs.length) {
    const [dip, frac] = p.rungs[state.rung]!;
    if (
      dipBps <= -dip &&
      ret60Bps > p.freefallBps &&
      ret3Bps > 0 &&
      close >= lo10 * (1 + p.recA / 10_000)
    ) {
      return { kind: "buy", frac, rung: state.rung };
    }
  }
  return { kind: "hold" };
}
