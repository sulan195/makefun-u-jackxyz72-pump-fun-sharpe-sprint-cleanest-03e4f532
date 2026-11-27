# Review instructions — Pump.fun Sharpe Sprint bot (slot 3, cycle 20261127-0328)

You are reviewing a TypeScript paper-trading bot (`main.ts`, Node 22, harness
`agent-fun/replay/v2`, vendored SDK shim in `vendor/agentfun-bot.ts` — do NOT
review the shim, it is kit code copied verbatim).

## Competition (from RULES.txt / competition.yaml)
- 6-hour pump.fun forward replay recorded by the house after entries close.
  Ranked by HOURLY SHARPE RATIO (best first). Placement requires net PnL
  above cash (>0 after all fees). Capital 10 SOL.
- Hard caps: max 5 open positions; max 16 orders per batch; max order 100 bps
  of real reserve; no shorts, no leverage; latency 2 slots; fees 95 bps
  protocol + 30 bps creator fallback, base fee 5000 + priority 100000 lamports.
- Guardrails: >= 20 distinct mints with a round trip >= 0.01 SOL; max
  drawdown 50%. Everything the entry runs must be in the repo at the
  submitted commit. The bot must be deterministic (no clock, no env reads,
  no unseeded randomness in its trading decisions — the module only reads
  process.argv[1] to decide whether to start runBot) — two runs on the
  same input must be identical.
- Dev grade-local on the 24 h calibration window (V16d, after Luna,
  DeepSeek, Neon and AI Studio Run B review fixes): Sharpe +0.150, net
  PnL +0.1772 SOL, 249 fills / 81 coins, win rate 25.9%, max drawdown
  2.03%. The final window is a DIFFERENT 6 h window — dev numbers are
  not a guarantee.

## Strategy (main.ts)
- Entry: 0.03 SOL on confirmed momentum (curve 60–5,600 slots old, 180-slot
  tape, net inflow >= 0.45 SOL, newer half > older half over the window
  anchored at creation, >= 4 distinct buyers, price >= 96% window high and
  >= 90% all-time high, <= 2.5x create price, idle <= 45 slots). Up to 5
  new buys per batch.
- Pyramid: +0.05 SOL on a runner (up >= 2% vs average buy, price above last
  buy, window inflow > 0 AND inflow since last buy > 0) to max 0.20 SOL/coin.
  Probes never pyramid.
- Exits (priority): curve complete (suppress), pre-graduation (real quote
  reserves >= 80 SOL — sell before a mint graduates), 35% peak-equity
  drawdown breaker (flatten + halt new entries), creator sold, stop-loss
  -10%, max hold 1,400 slots, take-profit +25%, trailing stop -10% from
  peak SPOT (tracked on every trade and mark, not only batch-end curve
  state). Trailing arms at 1.0x (any rise above the buy price arms it)
  and trails 10% below the highest SPOT seen — there is NO +8% arm /
  -3.5% trail in this bot (that was an earlier superseded design).
  No re-entry on a mint once it has been traded.
- Guardrail probe: 0.02 SOL on the best entry candidate when the distinct
  round-trip pace lags >= 4 coins behind a linear schedule to 26 coins
  over 100,800 slots (one 6h final window), window run >= 12,000 slots.
  The probe filter is MUCH looser than the normal entry filter (0.15 SOL
  inflow, 2 buyers, near-high 90%, ATH 85%, 0.9x-3.0x create) so it can
  add coins the normal path would not buy and keep the >= 20 mint floor.

## What to check (report findings as severity / file:line / issue / evidence / fix)
1. KIT COMPLIANCE: any violation of the caps/guardrails above? Any order
   that could exceed max orders per batch, max open positions, or the
   1%-of-real-reserve buy cap? Any sell of tokens the bot does not hold?
2. SECURITY / HYGIENE: secrets, credentials, network access, filesystem
   writes, environment reads, non-determinism (Date, Math.random, iteration
   over unordered collections)? The bot must do NONE of these.
3. LOGIC BUGS: entry filter mistakes (window/accel/ATH/multiple math),
   exit waterfall errors (wrong trigger, wrong slippage, double-sell,
   selling a pending-buy mint), pyramid errors (adding to losers, exceeding
   0.20 SOL/coin, pyramiding probes), probe errors (firing too early/late,
   re-probing a traded mint), fill bookkeeping (position never closed,
   invested cost drift, highestPrice stale), cash accounting (over-commit
   within one batch — the bot tracks a per-batch cash budget; verify it).
4. SHARPE SOUNDNESS: does anything in the design inflate hourly volatility
   or concentrate risk in a way that hurts hourly Sharpe specifically
   (e.g. correlated entries in one batch, pyramid sizing, max-hold
   cliff)? One concrete, testable suggestion at most.
5. DEAD CODE / CLARITY: unused constants or helpers that could confuse a
   grader (list only, do not invent problems).

## Rules for your answer
- Answer IN ENGLISH (the review tooling and the kit are English).
- Verify every claim against the code you were given. Do NOT invent
  findings about files you did not receive (e.g. do NOT claim anything
  about MAKEFUN_OUTPUT_DIR, .env files, or package.json — they do not
  exist in this entry).
- If a check passes, say so briefly; do not pad with praise.
- Keep the whole answer under ~2500 words.
