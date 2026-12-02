[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/ipaludhi/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/ipaludhi/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

# SteadyRide — BTC 24h Race Bot

A causal ladder-dip bot for the [make.fun](https://make.fun/bounty/btc-race-24h-20261201-1800) BTC 24h race: it trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars, starting with $1,000 of paper money. Built to fix the exact failure that killed the previous round's entry (DipSwing: 0 trades in the live window → non-compliant, rank 5970/5976, $0).

## Strategy

Buy dips in tranches and ride the recovery — no single threshold to miss:

- **Entry (ladder):** vs the trailing 180-bar high, buy 25% of starting cash at −1.0%, +25% at −1.5%, +50% at −2.0%. Each rung fires once per dip episode (reset when the close recovers to within −0.5% of the high). Confirms per rung: reclaim ≥ 0.10% above the 10-bar low, 3-bar return > 0, 60-bar return above −1.5% (never buy into freefall).
- **Exit:** take-profit +1.0% from the blended entry fill, hard stop −1.5%, max hold 480 bars, or a trailing stop once +1.0% in profit (exit on a 1.0% retrace from the current position's peak — the peak resets on every sell). The TP was +3.0% until grade-local on the exact dev bars showed the entry failing the dev gate at −$1.55: on the dev window the post-entry peak only reaches +110 bps, so +3.0% never fires and the position rides to the flatten at a loss. TP +1.0% catches that peak (dev +$4.57) and also lifts the old-final window from +$0.29 to +$20.23.
- **Stop after SL:** one ladder stop-loss in a window means the regime is hostile — sit out the rest of the window instead of compounding dip-buys into a falling market. A last-resort stop does not stop the bot (tiny size, insurance only).
- **Last resort (the compliance guarantee):** if nothing has traded by bar 900, buy 25% of cash on a breakout (+0.2% vs the 30-bar high) before bar 1200, else on a 0.1% dip vs the 10-bar high. TP +0.6% / SL −0.4% / hold 90. Small size on purpose: it is insurance, not a profit leg. All 237 non-compliant entries on the previous round's final board had exactly 0 trades — this leg makes that outcome near-impossible.
- **Discipline:** one position at a time, 60-bar cooldown after any exit, no ladder entries after bar 1320.

## Measured results

Fill model (fee 4 bps + slippage 2 bps + impact `1 + a/D` vs open depth, fill at next bar's open) validated to the cent against `grade-local` on buy-and-hold (−$2.77 both, previous round) and on this entry's exact dev bars (sim −$1.55 = grade-local −$1.549887 before the TP fix; sim +$4.57 = grade-local +$4.572961 after it). Windows: DEV is this round's exact kit dev bars (grade-local, authoritative); W0 is the previous round's exact kit dev bars; W1–W3 are public-market (GeckoTerminal) 1-minute closes — approximations, not the kit recorder's bars, so their PnL is shape evidence.

| Window | Net PnL | Fills | Max DD |
| --- | --- | --- | --- |
| DEV exact (grade-local) | **+$4.57** | 3 | −0.22% |
| W0 dev old (exact kit bars) | +$13.31 | 4 | −0.78% |
| W1 old final (approx) | +$20.23 | 10 | −0.94% |
| W2 new dev (approx, superseded by DEV) | +$11.20 | 6 | −0.37% |
| W3 extra (approx) | −$6.33 | 5 | −0.87% |
| reversed | −$8.65 | 3 | −1.03% |
| block-shuffled | +$5.74 | 6 | −1.21% |
| detrended | +$10.77 | 4 | −0.79% |
| 2x volatility | +$10.43 | 11 | −1.32% |
| 0.4x volatility (calm) | −$0.37 | 2 | −0.10% |

10-window mean +$6.09, worst window −$8.65, positive 7/10, ≥ 2 fills on every window (including the dead-calm one). House baselines on the exact dev window (grade-local): buy-and-hold +$25.26, momentum +$29.67, hold-cash $0.00 (guardrails NOT met), ema-cross −$107.37. The dev window rose +2.9%, so trend-following wins there; this entry is built for an unknown race window, where buy-and-hold can lose just as fast. The dev board's top 10 (+$142.00, exact-DP schedules) has ~zero correlation with final results (measured −0.013 over 1,793 joined entries), so this entry optimizes the race window, not the dev board.

Rejected with evidence (see the iteration log in the build notes): TP +3.0% (dev gate FAILS at −$1.55 — the post-entry peak only reaches +110 bps), TP +1.25% (dev −$1.55, misses the peak by 15 bps), hold 180 (dev +$0.50 but 9-window mean −$1.90), tighter SL 100 bps (mean +$1.24, 3/9 positive), scalp tier (bled −$44 on the choppy window), time-decaying dip (mean −$11.05 vs +$3.41 fixed), vol-scaled thresholds (mean +$7.80 vs +$12.11 fixed), slRaise, momentum leg, shallow rungs (worst window −$13.58).

Dev trade log (grade-local, exact bars): BUY bar 1186 @ $60,708.63 ($250) → BUY bar 1241 @ $60,403.82 ($250) → SELL bar 1249 @ $61,158.66 (TP +1.0% on the ~$60,556 blended entry, net +$4.57).

## Layout

- `main.ts` — harness wiring (bars-replay/v1 via the SDK shim)
- `strategy.ts` — the SteadyRide rules (pure function of bars + fills)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit SDK shim (sha256 `9677370b…`, matches the fresh kit manifest)

Run locally with the kit: `node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process`
