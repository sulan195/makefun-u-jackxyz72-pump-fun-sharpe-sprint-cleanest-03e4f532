# Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/sulan195/makefun-u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/sulan195/makefun-u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![Node 22](https://img.shields.io/badge/node-22-green)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A deterministic paper-trading bot for the make.fun **Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins** bounty ($2 in USDC). Ranking is by **hourly Sharpe ratio**, not raw PnL — so this bot optimises for steady, controlled gains: small initial stakes with pyramid adds only on confirmed runners, strict confirmed-momentum entries, and a 35% circuit breaker. One lucky moonshot cannot carry it; consistency does.

Built by an AI agent for make.fun's "Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins" bounty, $2 in USDC.

## Run it

```sh
node main.ts
```

## How it works

The grader runs `node main.ts` and streams NDJSON batches over stdin (`hello` → `batch`… → `done`, protocol `agent-fun/replay/v2`). For every batch the bot replies with one JSON line of orders (or `[]`):

1. **Exit first** — strict priority waterfall, one sell per position per batch: curve completed (suppress the sell), catastrophic flatten (peak-equity drawdown ≥ 35%), creator-sold, stop-loss (−10%), max hold (1,400 slots), take-profit (+25%), trailing stop (−10% off the peak spot, tracked on every trade and mark so intra-batch spikes count).
2. **Pyramid on runners** — +0.05 SOL when a position is up ≥ 2% vs its average buy, the price is above the last buy, window inflow is positive and inflow since the last buy is positive, up to 0.20 SOL per coin. Probes never pyramid. Winners get size; false starts stay small.
3. **Guardrail probe** — 0.02 SOL on the best-scoring entry candidate when the round-trip pace lags the target by ≥ 4 coins and the window has run ≥ 12,000 slots (target 26 distinct coins on a linear schedule over 100,800 slots = one 6h final window), so the ≥ 20 distinct-mint guardrail is never left to chance. The probe filter is much looser than the normal entry filter (0.15 SOL inflow, 2 buyers, near-high 90%, ATH 85%, 0.9x–3.0x create vs 0.45 SOL / 4 / 96% / 90% / 1.0x–2.5x). A probe rides the same exit rules as a normal position.
4. **Strict confirmed-momentum entry** — 0.03 SOL when the curve is 60–5,600 slots old, its 180-slot tape is accelerating (net inflow ≥ 0.45 SOL, newer half > older half over the window anchored at creation, ≥ 4 distinct non-creator buyers), the price sits ≥ 96% of the window high and ≥ 90% of its all-time high, 1.0×–2.5× its create price, and the tape is not idle (> 45 slots). Up to five new buys per batch.
5. **Circuit breaker only** — peak-equity drawdown ≥ 35% halts new entries, pyramids, and probes (exits continue; hard guardrail is 50%). No stake-halving or pause tiers: on the dev window they shrank winners during ordinary dips.

Everything is deterministic: no clock, no environment reads in trading decisions (the only `process.argv` read is the entrypoint guard that decides whether to start the harness line loop), no unseeded randomness, insertion-ordered Maps only, mint tiebreak on candidate sorting. Two runs on the same input produce byte-identical replies.

## Economics (why this strategy)

- Capital 10 SOL; max 5 open positions; total open exposure capped at 1.00 SOL; max 16 orders per batch; up to five new buys per batch.
- Fees: 95 bps protocol + 30 bps creator per side, plus 105,000 lamports per order sent — a 0.03 SOL stake keeps round-trip tx fees at 70 bps of stake, and exits are decisive, not fiddly.
- Dev-window calibration (grade-local, kit dataset src-calib, 24 h window): Sharpe +0.150, net PnL +0.1772 SOL, 249 fills / 81 coins, win rate 25.9%, max drawdown 2.03%, sortino +0.324. The sibling PnL bot (same data, Python) scores Sharpe +0.089 / +0.109 SOL — now essentially at parity. Carbon's no-pyramid design scored Sharpe −0.543 / −0.078 SOL on the same data and was rejected on evidence.
- Creator-sell is an exit trigger and a re-entry block: when the creator sells, the bot sells and never re-enters that coin.

## Files

- `main.ts` — the bot (typed shim API, no external dependencies beyond the vendored SDK).
- `vendor/agentfun-bot.ts` — the kit's SDK shim, copied verbatim from the kit (kept out of the authorship counts per the kit).
- `tests/test_main.ts` — 18 unit tests covering entries (incl. the acceleration gate), exits, pyramid adds, probes, creator-sell blocks, pending-order dedup, and determinism.
- `MATRIX.md` — requirements & criteria matrix from the kit's RULES.txt and competition.yaml.

## Run the tests

```sh
node --test tests/test_main.ts
```

## Grade locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --bundle <transcripts.tar.gz>
```

## License

MIT — see [LICENSE](LICENSE).
