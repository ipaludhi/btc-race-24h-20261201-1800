// SteadyRide — BTC 24h race bot (cbBTC/USDC, 1-minute bars).
//
// Wires strategy.ts (the ladder rules) into the bars-replay harness via
// the kit SDK shim in vendor/. Long only, at most one open position.
// Every decision is a pure function of the bars seen + the fills
// received: no clock, no environment, no randomness, so two runs on the
// same data give byte-identical replies.
//
// Wire notes (hello, batch, orders, bar — the protocol's own words):
//   - hello arrives once; batches arrive one per bar, each carrying that
//     bar plus the fills of the orders decided on the previous batch.
//   - Orders decided on a batch fill at the NEXT bar's open, so the entry
//     price is the fill price reported in the next batch, never the close
//     the decision was made on. noteBuyFill blends each rung fill into the
//     entry price; noteSellFill resets the ladder.
//   - Ladder notions are fractions of the $1,000 STARTING cash
//     ($250/$250/$500), not of current cash — the simulator does the
//     same, so the graded run matches the tested run. The last resort
//     spends 25% of CURRENT cash (it only fires when flat, so that is
//     ~$250 on a fresh account).
//   - max_slippage_bps 200 (2%): a fill may move up to 2% past the close
//     it was decided on. One-minute opens move at most ~1% on this data
//     (max 1m move in dev: +90 / -102 bps), so 200 bps never binds in
//     practice and never silently drops a signal; it only guards against a
//     liquidity-gap fill.
//   - The last batch's orders are rejected by the harness (after_end) and
//     everything still held is flattened at the last close, so no
//     end-of-window special case is needed here.

import { runBars, type BarsState, type BuyInput, type SellInput } from "./vendor/makefun-bars.ts";
import {
  DEFAULT_PARAMS,
  createState,
  decide,
  noteBuyFill,
  noteSellFill,
  pushClose,
  type SteadyRideState,
} from "./strategy.ts";

const SYMBOL = "CBBTC";
const MAX_SLIPPAGE_BPS = 200;
/** Starting capital in raw USDC units ($1,000 x 10^6). */
const START_CASH_RAW = 1000000000n;

const state: SteadyRideState = createState();

/** What the previous batch's order was, so its fill is attributed
 *  correctly (ladder rung vs last resort). Cleared on any buy fill
 *  entry, filled or rejected — so a rejected order never advances the
 *  rung: the rung only moves in noteBuyFill, when the fill actually
 *  lands. Invariant: at most one order per batch, and the harness
 *  reports every placed order's outcome in the next batch's fills,
 *  so at most one buy is ever pending and its fill always arrives
 *  before the next decision. */
let pendingBuy: { isLR: boolean; rung: number } | null = null;

await runBars({
  onBatch(s: BarsState, batch) {
    // 1) Fold in this batch's fills first: they set the blended entry
    //    price (buy) or reset the ladder (sell) before any new decision.
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (fill.side === "buy") {
        const wasPending = pendingBuy;
        pendingBuy = null;
        if (fill.status !== "filled") continue;
        noteBuyFill(
          state,
          DEFAULT_PARAMS,
          Number(fill.price),
          Number(fill.qty),
          wasPending !== null && wasPending.isLR,
          wasPending !== null ? wasPending.rung : -1,
        );
      } else if (fill.side === "sell" && fill.status === "filled") {
        noteSellFill(state, DEFAULT_PARAMS);
      }
    }
    // 2) Record the bar's close (fills are priced at the open; the close
    //    is what the strategy reads).
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) pushClose(state, Number(bar.c));
    }
    // 3) Decide. The SDK state is current: cash, positions, latest close.
    //    The bar index counts closes seen, not the harness seq (a warm-up
    //    would shift the harness seq, but the entry cutoff must count
    //    scored bars: bar 1320 is the last ladder entry bar either way).
    const held = s.positions.get(SYMBOL);
    const barIndex = state.closes.length - 1;
    const signal = decide(state, DEFAULT_PARAMS, barIndex, held !== undefined);
    const orders: (BuyInput | SellInput)[] = [];
    if (signal.kind === "buy") {
      let notion = BigInt(Math.floor(1e9 * signal.frac));
      if (notion > s.cash) notion = s.cash;
      if (notion >= BigInt(s.hello.fees.min_notional_quote_units)) {
        pendingBuy = { isLR: false, rung: signal.rung };
        orders.push({
          side: "buy",
          symbol: SYMBOL,
          notional_quote_units: notion,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    } else if (signal.kind === "buyLR") {
      const notion = s.cash / 4n;
      if (notion >= BigInt(s.hello.fees.min_notional_quote_units)) {
        pendingBuy = { isLR: true, rung: -1 };
        orders.push({
          side: "buy",
          symbol: SYMBOL,
          notional_quote_units: notion,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    } else if (signal.kind === "sell" && held !== undefined) {
      orders.push({
        side: "sell",
        symbol: SYMBOL,
        qty: held.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
    return orders;
  },
});
