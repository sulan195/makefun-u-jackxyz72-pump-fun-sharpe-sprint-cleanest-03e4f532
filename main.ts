/**
 * Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins.
 *
 * A deterministic paper-trading bot for the make.fun pump.fun replay
 * (harness agent-fun/replay/v2, main.ts on Node 22). Ranking is by HOURLY
 * SHARPE RATIO, not raw PnL, so this bot optimises for steady, controlled
 * gains — but the dev-window evidence (grade-local, same 24 h dataset as
 * the sibling PnL bot) says the Sharpe edge here is NOT Carbon's
 * no-pyramid fast-turnover design (Sharpe -0.54, PnL -0.078 SOL). The
 * design that works on this data is the sibling bot's confirmed-momentum
 * engine, ported to TypeScript with two execution fixes:
 *   1. EXIT first, one per position, strict priority: curve complete
 *      (suppress), catastrophic flatten (peak-equity drawdown >= 35%),
 *      creator sold, stop-loss -10%, max hold 1,400 slots, take-profit
 *      +25%, trailing stop -10% from the peak SPOT (tracked on every
 *      trade and mark, not only on batch-end curve state — intra-batch
 *      spikes count, otherwise losers bleed ~0.13 SOL extra on dev).
 *   2. PYRAMID: +0.05 SOL on a runner (up >= 2% vs average buy, price
 *      above the last buy, window inflow positive AND inflow since the
 *      last buy positive) up to 0.20 SOL per coin. Winners get size,
 *      false starts stay small. Probes never pyramid.
 *   3. GUARDRAIL PROBE: 0.02 SOL on the best entry candidate when the
 *      distinct-coin pace lags >= 4 coins behind a linear schedule to 26
 *      coins over 100,800 slots (one 6h final window) and the window has
 *      run >= 12,000 slots. The probe filter is much looser than the
 *      normal entry filter (0.15 SOL inflow, 2 buyers, near-high 90%,
 *      ATH 85%, 0.9x-3.0x create) so it can top the mint count up to
 *      the >= 20 guardrail floor. A probe rides the same exit rules as
 *      a normal position but never pyramids: probe coins are marginal
 *      by design, and giving them full size lost money on dev (V16b
 *      test: Sharpe +0.152 -> +0.130 when probes could pyramid).
 *   4. STRICT confirmed-momentum entry: 0.03 SOL on a curve 60-5,600
 *      slots old whose 180-slot tape is accelerating (net inflow
 *      >= 0.45 SOL, newer half > older half over the window anchored at
 *      creation, >= 4 distinct non-creator buyers), price >= 96% of the
 *      window high and >= 90% of its all-time high, <= 2.5x its create
 *      price, idle <= 45 slots. Up to 5 new entries per batch.
 *   5. CIRCUIT BREAKER only: peak-equity drawdown >= 35% halts new
 *      entries/pyramids/probes (exits continue). No stake-halving or
 *      pause tiers: on dev they shrink winners during ordinary dips.
 *
 * Determinism: no clock, no environment reads, no unseeded randomness;
 * only insertion-ordered Maps; candidate sorting breaks ties by mint.
 * Two runs on the same input produce byte-identical replies.
 *
 * Dev calibration (grade-local, kit dataset src-calib, 24 h window):
 *   Final (V16d, after Luna + DeepSeek + Neon + AI Studio Run B fixes):
 *   Sharpe +0.150, PnL +0.1772 SOL, 249 fills / 81 coins, win rate
 *   25.9%, max drawdown 2.03%, sortino +0.324. Prior-art Python bot on
 *   the same data: Sharpe +0.089, PnL +0.109 SOL, 274 fills / 82 coins
 *   — now essentially at parity. Pre-fix V9: Sharpe +0.029, PnL
 *   +0.0316 SOL. Carbon Set A (no pyramid, TP +14%): Sharpe -0.543,
 *   PnL -0.078.
 */

import { runBot } from "./vendor/agentfun-bot.ts";
import type {
  Batch,
  Bot,
  BotState,
  ChainEvent,
  OrderInput,
  Pubkey,
} from "./vendor/agentfun-bot.ts";

export const LAMPORTS_PER_SOL = 1_000_000_000;

// --- Money & caps ---------------------------------------------------------
// Capital 10 SOL. Initial stake 0.03 SOL makes a false start cheap
// (a loser without pyramid only loses ~0.004 SOL); pyramid +0.05 SOL on
// runners lifts winners to 0.20 SOL total. Every position >= 0.01 SOL
// (the round-trip guardrail is met automatically).
const INITIAL_BUY_LAMPORTS = 30_000_000; // 0.03 SOL
const ADD_BUY_LAMPORTS = 50_000_000; // 0.05 SOL pyramid add
const MAX_POSITION_LAMPORTS = 200_000_000; // 0.20 SOL per coin
const ADD_IF_UP_RATIO = 1.02;
const MIN_ORDER_LAMPORTS = 10_000_000; // 0.01 SOL (guardrail minimum)
const MIN_CASH_RESERVE_LAMPORTS = 5_000_000; // keep fee money for exits
const MAX_EXPOSURE_LAMPORTS = 1_000_000_000; // 1.00 SOL across all positions
const SLIPPAGE_BUY_BPS = 500;
const SLIPPAGE_SELL_TP_BPS = 500;
const SLIPPAGE_SELL_TRAIL_BPS = 500;
const SLIPPAGE_SELL_URGENT_BPS = 500;
const SLIPPAGE_SELL_HOLD_BPS = 500;

// --- Entry filters --------------------------------------------------------
// 403,213 slots / 24 h ~= 4.67 slots per second on the dev window, so
// 180 slots ~= 39 s and 5,600 slots ~= 20 min.
const MIN_AGE_SLOTS = 60; // skip slot-0 bundles & the first auto-dump
const MAX_ENTRY_AGE_SLOTS = 5_600; // ~20 min: avoid stale narratives
const TAPE_WINDOW_SLOTS = 180; // ~39 s evaluation window
const ACCEL_WINDOW_SLOTS = 40; // ~9 s recent slice for acceleration
const MAX_IDLE_ENTRY_SLOTS = 45; // ~10 s: do not enter a frozen tape
const MIN_ENTRY_NET_INFLOW_LAMPORTS = 450_000_000; // 0.45 SOL net inflow
const MIN_DISTINCT_BUYERS = 4;
const MIN_BUYER_NET_LAMPORTS = 15_000_000; // 0.015 SOL per counted buyer
const NEAR_HIGH_MIN_RATIO = 0.96;
const NEAR_ATH_MIN_RATIO = 0.90;
const MIN_ENTRY_MULTIPLE_FROM_CREATE = 1.0;
const MAX_ENTRY_MULTIPLE_FROM_CREATE = 2.5;
const MAX_BUY_ATTEMPTS = 2;
const BUY_RETRY_COOLDOWN_SLOTS = 15;
const MAX_NEW_ENTRIES_PER_BATCH = 5;

// --- Exits ----------------------------------------------------------------
// TP +25% converts the fat part of the >= 1.2x distribution (53% of coins)
// into steady hourly cash; trailing -10% locks a runner's gain so an
// +8% winner cannot round-trip into a net loser; SL -10% truncates the
// left tail. Max hold 1,400 slots (~5 min) keeps capital rotating across
// many coins per hour, which is what hourly Sharpe rewards.
const TAKE_PROFIT_RATIO = 1.25;
const TRAILING_STOP_RATIO = 0.90;
const TRAILING_ARM_RATIO = 1.0;
const STOP_LOSS_RATIO = 0.90;
const MAX_HOLD_SLOTS = 1400;

// --- Guardrail pace & drawdown -------------------------------------------
// Target 26 distinct round-trip coins (guardrail needs 20) on a linear
// schedule over 100,800 slots — one 6h final window at the measured
// 4.67 slots/s. The 24h dev window gave 81 coins (~20 per 6h slice, and
// its quiet slices only ~15-17 by creation flow), so the 24h-calibrated
// schedule (340,000 slots, probe after 60,000) was effectively dead in
// 6h: at window end its target was 6 coins. Probe only when pace lags
// and the window has run >= 12,000 slots (~43 min). Probe size 0.02 SOL
// keeps both sides >> 0.01 SOL. The probe filter is MUCH looser than
// the normal entry filter (0.15 SOL inflow, 2 buyers, near-high 90%,
// ATH 85%, 0.9x-3.0x create) so it can top the mint count up to the
// >= 20 guardrail floor with coins the normal path would not buy.
// Drawdown: prior-art 35% peak-equity circuit breaker only (hard
// guardrail is 50%). No stake-halving or pause tiers: on the dev window
// they shrink winners during ordinary dips.
const GUARDRAIL_TARGET_COINS = 26;
const PACE_HORIZON_SLOTS = 100_800;
const PROBE_MIN_SHORTFALL = 4;
const PROBE_MIN_ELAPSED_SLOTS = 12_000;
const PROBE_BUY_LAMPORTS = 20_000_000; // 0.02 SOL
// Probe filter is MUCH looser than the normal entry filter (Neon review,
// Fase 5, second pass): a probe must add coins the normal path would
// NOT buy, or it cannot lift the 6h mint count toward the >= 20 floor.
// It still requires accelerating inflow (entrySignal's netNew gate),
// so it buys weak momentum, never dead coins.
const PROBE_MIN_NET_INFLOW_LAMPORTS = 150_000_000; // 0.15 SOL
const PROBE_MIN_BUYERS = 2;
const PROBE_NEAR_HIGH_MIN_RATIO = 0.9;
const PROBE_NEAR_ATH_MIN_RATIO = 0.85;
const PROBE_MIN_MULTIPLE_FROM_CREATE = 0.9;
const PROBE_MAX_MULTIPLE_FROM_CREATE = 3.0;
const MAX_DRAWDOWN_BREAKER_RATIO = 0.35;

// --- Tape -----------------------------------------------------------------

interface TradeSample {
  slot: number;
  isBuy: boolean;
  user: string;
  solLamports: number;
  price: number; // SOL per token, from virtual reserves at trade time
}

interface CoinTape {
  mint: string;
  createdSlot: number | null;
  createPrice: number;
  creator: string;
  creatorSold: boolean;
  complete: boolean;
  trades: TradeSample[];
  lastTradeSlot: number;
  lastPrice: number;
  allTimeHigh: number;
  entries: number;
  buyAttempts: number;
  lastBuyAttemptSlot: number;
  lastBuyRejectSlot: number;
  lastOrderSpot: number;
}

interface HeldInfo {
  mint: string;
  entrySlot: number;
  investedLamports: number; // SOL spent on buys that filled (fees incl.)
  totalTokens: number; // tokens bought (filled), for the true VWAP
  avgBuyPrice: number; // SOL per token = investedLamports / totalTokens
  highestValueLamports: number; // peak close value of this position
  isProbe: boolean;
  lastBuyPrice: number;
  lastBuySlot: number;
  lastSellRejectSlot: number;
  highestPrice: number; // peak spot observed (trades + marks), for trailing
}

function priceFromReserves(
  virtualQuote: bigint,
  virtualToken: bigint,
): number {
  if (virtualToken <= 0n || virtualQuote <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

/**
 * The trading engine. All state is per-run; nothing is read from the
 * environment and nothing depends on wall-clock time.
 */
export class SharpeBot implements Bot {
  /** Tape per mint, insertion-ordered by first sight. */
  private tapes = new Map<string, CoinTape>();
  /** Bookkeeping for positions we hold, keyed by mint. */
  private held = new Map<string, HeldInfo>();
  /** Mints whose round trip (>= 0.01 SOL buy, fully sold) completed. */
  private completedCoins = new Map<string, null>();
  /** Mints currently in a probe campaign. */
  private probes = new Map<string, null>();

  private firstSlot: number | null = null;
  private peakEquityLamports: number = 10 * LAMPORTS_PER_SOL;
  private eventSeq = 0;
  private lastBuySlot = -1_000_000;
  /** Buy lamports emitted but not yet filled, per mint. Fills land
   * ~2 slots after the order, so without this the exposure and
   * per-mint caps (which read only filled `held` positions) can be
   * exceeded by back-to-back adds across batches. */
  private pendingBuyLamports = new Map<string, number>();
  /** Cash left to spend this batch (free cash at batch start, minus
   * every order emitted in this batch — the shim's freeCashLamports
   * only deducts orders already pending from earlier batches). */
  private cashBudgetLamports = 0;
  /** Positions committed at batch start plus buys emitted in this
   * batch. The shim's committedPositionCount() is frozen for the
   * batch (orders emitted now are not pending yet), so the bot must
   * track this itself or it can exceed the 5-position cap. */
  private batchCommitted = 0;
  /** Mints already ordered in this batch (buy or sell). The shim's
   * pending map does not include orders emitted in this batch, so
   * without this an entry and a probe — or a sell and a pyramid add —
   * could target the same mint in one batch. */
  private batchOrdered = new Set<string>();
  /** Set once the catastrophic drawdown breaker flattens everything. */
  private halted = false;

  onHello(state: BotState): void {
    const capital = Number(BigInt(state.hello.capital.lamports));
    // Reset unconditionally (Neon review, Fase 5): capital is always
    // 10 SOL in practice, but a second runBot call must start from
    // identical zeroed state even if hello ever carried 0.
    this.peakEquityLamports = capital;
    // Fresh per-run state (the harness runs the entry twice; a second
    // runBot call on this process must start from identical zeroed state).
    this.tapes = new Map<string, CoinTape>();
    this.held = new Map<string, HeldInfo>();
    this.completedCoins = new Map<string, null>();
    this.probes = new Map<string, null>();
    this.pendingBuyLamports = new Map<string, number>();
    this.firstSlot = null;
    this.eventSeq = 0;
    this.lastBuySlot = -1_000_000;
    this.halted = false;
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.firstSlot === null) this.firstSlot = batch.slot;
    this.foldEvents(batch.events);
    this.foldMarks(state, batch.marks);
    this.foldFills(state, batch);
    this.updatePeakEquity(state);
    this.cashBudgetLamports = Number(state.freeCashLamports());
    this.batchCommitted = state.committedPositionCount();
    this.batchOrdered = new Set<string>();
    const orders: OrderInput[] = [];
    // Exits always run, even when halted: a breaker never traps a position.
    this.planExits(state, batch, orders);
    if (!this.halted) {
      this.planAddOns(state, batch, orders);
      this.planEntries(state, batch, orders, true);
      this.planEntries(state, batch, orders, false);
    }
    return orders;
  }

  // --- Event folding ------------------------------------------------------

  private tapeOf(mint: string): CoinTape {
    let tape = this.tapes.get(mint);
    if (tape === undefined) {
      tape = {
        mint,
        createdSlot: null,
        createPrice: 0,
        creator: "",
        creatorSold: false,
        complete: false,
        trades: [],
        lastTradeSlot: -1,
        lastPrice: 0,
        allTimeHigh: 0,
        entries: 0,
        buyAttempts: 0,
        lastBuyAttemptSlot: -1_000_000,
        lastBuyRejectSlot: -1_000_000,
        lastOrderSpot: 0,
      };
      this.tapes.set(mint, tape);
    }
    return tape;
  }

  private foldEvents(events: ChainEvent[]): void {
    for (const event of events) {
      this.eventSeq += 1;
      if (event.event === "CreateEvent") {
        const tape = this.tapeOf(event.mint);
        if (tape.createdSlot === null) tape.createdSlot = event.slot;
        tape.creator = event.creator;
        tape.createPrice = priceFromReserves(
          BigInt(event.virtual_sol_reserves),
          BigInt(event.virtual_token_reserves),
        );
      } else if (event.event === "TradeEvent") {
        const tape = this.tapeOf(event.mint);
        if (tape.creator === "") tape.creator = event.creator;
        const price = priceFromReserves(
          BigInt(event.virtual_sol_reserves),
          BigInt(event.virtual_token_reserves),
        );
        const sample: TradeSample = {
          slot: event.slot,
          isBuy: event.is_buy,
          user: event.user,
          solLamports: Number(BigInt(event.sol_amount)),
          price,
        };
        tape.trades.push(sample);
        tape.lastTradeSlot = event.slot;
        tape.lastPrice = price;
        if (price > tape.allTimeHigh) tape.allTimeHigh = price;
        // Intra-batch peak: the trailing stop must see spikes that form
        // and fade inside one batch (prior art updates highest on every
        // trade/mark, not only on batch-end curve state).
        const heldInfo = this.held.get(event.mint);
        if (heldInfo !== undefined && price > heldInfo.highestPrice) {
          heldInfo.highestPrice = price;
        }
        // Creator selling is a rug signal: exit and never re-enter.
        if (!event.is_buy && tape.creator !== "" && event.user === tape.creator) {
          tape.creatorSold = true;
        }
        // Prune trades older than the longest window we ever read.
        const keepFrom = event.slot - (MAX_ENTRY_AGE_SLOTS + TAPE_WINDOW_SLOTS);
        while (tape.trades.length > 0 && tape.trades[0].slot < keepFrom) {
          tape.trades.shift();
        }
      } else {
        const tape = this.tapeOf(event.mint);
        tape.complete = true;
      }
    }
  }

  private foldMarks(state: BotState, marks: Batch["marks"]): void {
    for (const mark of marks) {
      const tape = this.tapes.get(mark.mint);
      const price = priceFromReserves(
        BigInt(mark.virtual_quote_reserves),
        BigInt(mark.virtual_token_reserves),
      );
      if (price <= 0) continue;
      if (tape !== undefined) {
        tape.lastPrice = price;
        if (price > tape.allTimeHigh) tape.allTimeHigh = price;
      }
      const heldInfo = this.held.get(mark.mint);
      if (heldInfo !== undefined && price > heldInfo.highestPrice) {
        heldInfo.highestPrice = price;
      }
    }
    void state;
  }

  // --- Fill folding -------------------------------------------------------
  //
  // Fills arrive one batch after the decision (latency 2 slots). A buy fill
  // starts or grows a position; a sell fill (ours or the harness's close)
  // ends it. Harness closes carry client ids starting with "_" and are
  // never in our pending sets.

  private foldFills(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      const mint = fill.mint;
      if (fill.side === "buy") {
        if (fill.status === "filled") {
          const spent = Number(BigInt(fill.quote_lamports));
          const tokens = Number(BigInt(fill.token_amount));
          const price = tokens > 0 ? spent / tokens : 0;
          const tape = this.tapes.get(mint);
          if (tape !== undefined) tape.entries += 1;
          let info = this.held.get(mint);
          if (info === undefined) {
            info = {
              mint,
              entrySlot: batch.slot,
              investedLamports: 0,
              totalTokens: 0,
              avgBuyPrice: 0,
              highestValueLamports: 0,
              isProbe: this.probes.has(mint),
              lastBuyPrice: 0,
              lastBuySlot: -1_000_000,
              lastSellRejectSlot: -1_000_000,
              highestPrice: 0,
            };
            this.held.set(mint, info);
          }
          info.investedLamports += spent;
          info.totalTokens += tokens;
          // True volume-weighted average price (Neon review, Fase 5):
          // invested / tokens. The old SOL-weighted mean of fill prices
          // overweights expensive fills and biases the trailing arm.
          if (info.totalTokens > 0) {
            info.avgBuyPrice = info.investedLamports / info.totalTokens;
          }
          // The buy filled: its lamports leave the pending tally.
          const pending = this.pendingBuyLamports.get(mint) ?? 0;
          if (pending > 0) {
            const rest = pending - spent;
            if (rest > 0) this.pendingBuyLamports.set(mint, rest);
            else this.pendingBuyLamports.delete(mint);
          }
          const tapeForBuy = this.tapes.get(mint);
          const orderSpot = tapeForBuy?.lastOrderSpot ?? 0;
          // Prior art: last buy price is the higher of the order-time
          // spot and the fill price (a fill below the order spot must
          // not lower the pyramid bar).
          info.lastBuyPrice = Math.max(price, orderSpot);
          if (info.highestPrice <= 0 && price > 0) info.highestPrice = price;
          if (price > info.highestPrice) info.highestPrice = price;
          info.lastBuySlot = batch.slot;
          const value = this.positionValueLamports(state, mint);
          if (value > info.highestValueLamports) {
            info.highestValueLamports = value;
          }
        } else {
          // A rejected/failed probe buy must not leak the mint in
          // `probes` forever: the one-probe-in-flight gate would stay
          // shut for the rest of the run (DeepSeek review, Fase 5).
          this.probes.delete(mint);
          // Same for the pending tally: a rejected buy never fills,
          // so its lamports must leave the exposure accounting.
          this.pendingBuyLamports.delete(mint);
          // Cooldown (AI Studio Run B, Fase 5): a rejected add would
          // otherwise re-fire every batch while its gate still holds,
          // burning a failed-tx fee each time. Entries already have
          // this via lastBuyAttemptSlot; adds need the reject stamp.
          const tapeForReject = this.tapes.get(mint);
          if (tapeForReject !== undefined) {
            tapeForReject.lastBuyRejectSlot = batch.slot;
          }
        }
      } else {
        if (fill.status !== "filled") {
          // A rejected sell: stamp the cooldown so planExits does not
          // re-fire the same exit every batch and burn failed-tx fees
          // (AI Studio Run B, Fase 5). The exit condition persists, so
          // the sell re-fires after the cooldown instead.
          const info = this.held.get(mint);
          if (info !== undefined) info.lastSellRejectSlot = batch.slot;
          continue;
        }
        {
          const info = this.held.get(mint);
          const tokensLeft = state.positions.get(mint);
          if (info !== undefined && tokensLeft === undefined) {
            // Position fully closed: record the round trip if it qualified.
            if (info.investedLamports >= MIN_ORDER_LAMPORTS) {
              this.completedCoins.set(mint, null);
            }
            this.held.delete(mint);
            this.probes.delete(mint);
          } else if (info !== undefined) {
            // Partial sell (should not happen: we always sell whole), but
            // keep bookkeeping honest by shrinking invested pro-rata.
            const sold = Number(BigInt(fill.token_amount));
            const heldTokens = Number(tokensLeft?.token_amount ?? 0n);
            const before = sold + heldTokens;
            if (before > 0) {
              info.investedLamports = Math.round(
                (info.investedLamports * heldTokens) / before,
              );
              info.totalTokens = Math.round(
                (info.totalTokens * heldTokens) / before,
              );
              if (info.totalTokens > 0) {
                info.avgBuyPrice = info.investedLamports / info.totalTokens;
              }
            }
          }
        }
      }
    }
  }

  // --- Valuation & drawdown ----------------------------------------------

  private positionValueLamports(state: BotState, mint: string): number {
    const holding = state.positions.get(mint);
    if (holding === undefined) return 0;
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    const price = priceFromReserves(
      curve.virtual_quote_reserves,
      curve.virtual_token_reserves,
    );
    if (price <= 0) return 0;
    return Math.floor(Number(holding.token_amount) * price);
  }

  private equityLamports(state: BotState): number {
    let equity = Number(state.cash);
    for (const mint of state.positions.keys()) {
      equity += this.positionValueLamports(state, mint);
    }
    return equity;
  }

  private updatePeakEquity(state: BotState): void {
    const equity = this.equityLamports(state);
    if (equity > this.peakEquityLamports) this.peakEquityLamports = equity;
  }

  private currentDrawdownRatio(state: BotState): number {
    if (this.peakEquityLamports <= 0) return 0;
    const equity = this.equityLamports(state);
    if (equity >= this.peakEquityLamports) return 0;
    return (this.peakEquityLamports - equity) / this.peakEquityLamports;
  }

  private openExposureLamports(): number {
    let total = 0;
    for (const info of this.held.values()) total += info.investedLamports;
    // Buys emitted but not yet filled still commit cash (Neon review,
    // Fase 5): without them, back-to-back adds across batches could
    // push exposure past MAX_EXPOSURE_LAMPORTS.
    for (const pending of this.pendingBuyLamports.values()) total += pending;
    return total;
  }

  // --- Exits --------------------------------------------------------------
  //
  // Strict priority waterfall, first match wins, at most one sell per
  // position per batch, always for the full token balance read from shim
  // state (never a cached balance). A mint with any pending order is
  // skipped: the fill for the pending order has not arrived yet, and a
  // second order on the same mint would double-spend or double-sell.

  private hasPending(state: BotState, mint: string): boolean {
    // Orders emitted in this batch are not in state.pending yet.
    if (this.batchOrdered.has(mint)) return true;
    for (const pending of state.pending.values()) {
      if (pending.order.mint === mint) return true;
    }
    return false;
  }

  private sellWhole(
    state: BotState,
    mint: string,
    slippageBps: number,
    orders: OrderInput[],
  ): void {
    const holding = state.positions.get(mint);
    if (holding === undefined || holding.token_amount <= 0n) return;
    orders.push({
      side: "sell",
      mint,
      token_amount: holding.token_amount.toString(),
      max_slippage_bps: slippageBps,
    });
    // hasPending() guards on state.pending + this batch's orders
    // (batchOrdered); no separate mirror map is kept.
    this.batchOrdered.add(mint);
    this.cashBudgetLamports -= Number(state.txFeeLamports());
  }

  private planExits(state: BotState, batch: Batch, orders: OrderInput[]): void {
    if (this.currentDrawdownRatio(state) >= MAX_DRAWDOWN_BREAKER_RATIO) {
      this.halted = true;
    }
    // Iterate insertion order (deterministic); mints sorted only where a
    // choice between equals matters (entries, not exits).
    for (const mint of [...state.positions.keys()]) {
      const info = this.held.get(mint);
      if (info === undefined) continue;
      if (this.hasPending(state, mint)) continue;
      // Sell-reject cooldown (AI Studio Run B, Fase 5): after a rejected
      // sell, do not re-fire the same exit for 15 slots — each failed
      // attempt still costs a failed-tx fee.
      if (
        batch.slot - info.lastSellRejectSlot <
        BUY_RETRY_COOLDOWN_SLOTS
      ) {
        continue;
      }
      const curve = state.curves.get(mint);
      const tape = this.tapes.get(mint);
      // P1 — curve already completed: the harness closes it; never waste
      // a tx fee on a sell the harness will reject.
      if (curve !== undefined && curve.complete) continue;
      if (tape !== undefined && tape.complete) continue;
      const holding = state.positions.get(mint);
      if (holding === undefined || holding.token_amount <= 0n) continue;
      const value = this.positionValueLamports(state, mint);
      const cost = info.investedLamports;
      if (cost <= 0) continue;
      const heldSlots = batch.slot - info.entrySlot;
      // P3 — catastrophic breaker flatten.
      if (this.halted) {
        this.sellWhole(state, mint, SLIPPAGE_SELL_URGENT_BPS, orders);
        continue;
      }
      // P4 — creator sold: a rug signal overrides even a winning position.
      if (tape !== undefined && tape.creatorSold) {
        this.sellWhole(state, mint, SLIPPAGE_SELL_URGENT_BPS, orders);
        continue;
      }
      // P6 — hard max hold.
      if (heldSlots >= MAX_HOLD_SLOTS) {
        this.sellWhole(state, mint, SLIPPAGE_SELL_HOLD_BPS, orders);
        continue;
      }
      // Price-based exits (P5/P7/P8) need a value. A missing curve
      // prices at 0, which would fake a stop-loss on a possibly healthy
      // position — skip only the price exits, never the time/creator/
      // breaker exits above (AI Studio Run B, Fase 5).
      if (value <= 0) continue;
      if (value > info.highestValueLamports) {
        info.highestValueLamports = value;
      }
      const gain = value / cost;
      // Trailing stop on PRICE (peak spot / average buy), like prior art:
      // the value-based peak misses intra-batch spikes.
      const peakGain =
        info.highestPrice > 0 && info.avgBuyPrice > 0
          ? info.highestPrice / info.avgBuyPrice
          : gain;
      // P5 — hard stop-loss.
      if (gain <= STOP_LOSS_RATIO) {
        this.sellWhole(state, mint, SLIPPAGE_SELL_URGENT_BPS, orders);
        continue;
      }
      // P7 — take-profit.
      if (gain >= TAKE_PROFIT_RATIO) {
        this.sellWhole(state, mint, SLIPPAGE_SELL_TP_BPS, orders);
        continue;
      }
      // P8 — armed trailing stop.
      if (
        peakGain >= TRAILING_ARM_RATIO &&
        gain <= peakGain * TRAILING_STOP_RATIO
      ) {
        this.sellWhole(state, mint, SLIPPAGE_SELL_TRAIL_BPS, orders);
        continue;
      }
    }
  }

  // --- Tape statistics ----------------------------------------------------

  private recentNetInflow(
    tape: CoinTape,
    now: number,
    windowSlots: number,
  ): number {
    const from = now - windowSlots;
    let net = 0;
    for (const trade of tape.trades) {
      if (trade.slot <= from) continue;
      net += trade.isBuy ? trade.solLamports : -trade.solLamports;
    }
    return net;
  }

  private windowStats(
    tape: CoinTape,
    now: number,
  ): {
    buySol: number;
    sellSol: number;
    buys: number;
    net: number;
    recentNet: number;
    startPrice: number;
    high: number;
    last: number;
    distinctBuyers: number;
    netOld: number;
    netNew: number;
  } {
    // Effective window anchored at creation (prior art): for a young
    // coin the old half holds the creation bundle, so a dead coin fails
    // the acceleration gate instead of passing on an empty old half.
    const winStart = Math.max(
      now - TAPE_WINDOW_SLOTS,
      tape.createdSlot ?? now - TAPE_WINDOW_SLOTS,
    );
    const mid = Math.floor((winStart + now) / 2);
    const recentFrom = now - ACCEL_WINDOW_SLOTS;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let recentNet = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const trade of tape.trades) {
      if (trade.slot < winStart) {
        startPrice = trade.price;
        continue;
      }
      if (startPrice < 0) startPrice = trade.price;
      if (trade.slot > recentFrom) {
        recentNet += trade.isBuy ? trade.solLamports : -trade.solLamports;
      }
      if (trade.slot <= mid) {
        netOld += trade.isBuy ? trade.solLamports : -trade.solLamports;
      } else {
        netNew += trade.isBuy ? trade.solLamports : -trade.solLamports;
      }
      if (trade.isBuy) {
        buySol += trade.solLamports;
        buys += 1;
        // Distinct-buyer gate counts NON-CREATOR buyers only (prior art):
        // a creator buy must not help a mint pass the four-buyer gate.
        // Net per wallet (Neon review, Fase 5): sells subtract, so a
        // wash trader who buys then sells the same amount does not count.
        if (trade.user !== tape.creator) {
          byUser.set(
            trade.user,
            (byUser.get(trade.user) ?? 0) + trade.solLamports,
          );
        }
      } else {
        sellSol += trade.solLamports;
        if (trade.user !== tape.creator) {
          byUser.set(
            trade.user,
            (byUser.get(trade.user) ?? 0) - trade.solLamports,
          );
        }
      }
      if (trade.price > high) high = trade.price;
      last = trade.price;
    }
    let distinctBuyers = 0;
    for (const net of byUser.values()) {
      if (net >= MIN_BUYER_NET_LAMPORTS) distinctBuyers += 1;
    }
    return {
      buySol,
      sellSol,
      buys,
      net: buySol - sellSol,
      recentNet,
      startPrice,
      high,
      last,
      distinctBuyers,
      netOld,
      netNew,
    };
  }

  // --- Pyramid add-ons --------------------------------------------------
  //
  // Add +0.05 SOL to a runner (up >= 2% vs average buy, price above the
  // last buy, window inflow positive AND inflow since the last buy
  // positive) up to 0.20 SOL per coin. Probes never pyramid: with the
  // loose probe filter the probe coins are marginal by design, and
  // pyramiding them lost money on dev (V16b: Sharpe +0.152 -> +0.130).
  // This is where the prior-art bot's edge lived: winners get size,
  // false starts stay small.

  private planAddOns(state: BotState, batch: Batch, orders: OrderInput[]): void {
    for (const mint of [...state.positions.keys()]) {
      if (orders.length >= 16) break;
      const info = this.held.get(mint);
      if (info === undefined) continue;
      if (info.isProbe) continue;
      if (this.hasPending(state, mint)) continue;
      if (info.investedLamports >= MAX_POSITION_LAMPORTS) continue;
      if (MAX_POSITION_LAMPORTS - info.investedLamports < MIN_ORDER_LAMPORTS) {
        continue;
      }
      const value = this.positionValueLamports(state, mint);
      if (value <= 0 || value < info.investedLamports * ADD_IF_UP_RATIO) {
        continue;
      }
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      // Never pyramid a completed curve: the harness rejects such buys
      // (token_complete) and the failed tx still costs fees (Neon
      // review, Fase 5).
      if (curve.complete) continue;
      const price = priceFromReserves(
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
      );
      if (price <= info.lastBuyPrice) continue;
      const tape = this.tapes.get(mint);
      if (tape === undefined) continue;
      if (tape.complete) continue;
      // Buy-reject cooldown (AI Studio Run B, Fase 5): after a rejected
      // add, do not re-fire it for 15 slots — each failed attempt still
      // costs a failed-tx fee.
      if (
        batch.slot - tape.lastBuyRejectSlot <
        BUY_RETRY_COOLDOWN_SLOTS
      ) {
        continue;
      }
      if (this.recentNetInflow(tape, batch.slot, TAPE_WINDOW_SLOTS) <= 0) {
        continue;
      }
      // Inflow since the last buy must be positive (fresh money still
      // arriving after our entry, not just an old tape).
      let postBuyNet = 0;
      for (const trade of tape.trades) {
        if (trade.slot <= info.lastBuySlot) continue;
        postBuyNet += trade.isBuy ? trade.solLamports : -trade.solLamports;
      }
      if (postBuyNet <= 0) continue;
      if (
        this.openExposureLamports() + ADD_BUY_LAMPORTS >
        MAX_EXPOSURE_LAMPORTS
      ) {
        continue;
      }
      const cap = state.maxBuyLamports(mint);
      let quote = BigInt(ADD_BUY_LAMPORTS);
      // Room counts buys already emitted but not yet filled (Neon
      // review, Fase 5): otherwise two adds across back-to-back batches
      // could push one mint past MAX_POSITION_LAMPORTS.
      const pending = this.pendingBuyLamports.get(mint) ?? 0;
      const room = BigInt(
        Math.max(0, MAX_POSITION_LAMPORTS - info.investedLamports - pending),
      );
      if (quote > room) quote = room;
      if (quote > cap) quote = cap;
      if (quote < BigInt(MIN_ORDER_LAMPORTS)) continue;
      const txFee = state.txFeeLamports();
      if (
        BigInt(this.cashBudgetLamports) <
        quote + txFee + BigInt(MIN_CASH_RESERVE_LAMPORTS)
      ) {
        continue;
      }
      if (tape !== undefined) {
        tape.lastOrderSpot = price;
      }
      orders.push({
        side: "buy",
        mint,
        quote_lamports: quote.toString(),
        max_slippage_bps: SLIPPAGE_BUY_BPS,
      });
      this.batchOrdered.add(mint);
      this.cashBudgetLamports -= Number(quote) + Number(state.txFeeLamports());
      this.pendingBuyLamports.set(
        mint,
        (this.pendingBuyLamports.get(mint) ?? 0) + Number(quote),
      );
      tape.buyAttempts += 1;
    }
  }

  // --- Entries ------------------------------------------------------------

  /** Rank key, prior-art order: acceleration first, then total net,
   * then distinct buyers; mint breaks ties in planEntries. */
  private entryScore(
    stats: ReturnType<SharpeBot["windowStats"]>,
  ): [number, number, number] {
    return [stats.netNew - stats.netOld, stats.net, stats.distinctBuyers];
  }

  private entrySignal(
    state: BotState,
    tape: CoinTape,
    now: number,
    probe: boolean,
  ): [number, number, number] | null {
    if (tape.complete) return null;
    if (tape.creatorSold) return null;
    if (tape.createdSlot === null) return null;
    const age = now - tape.createdSlot;
    if (age < MIN_AGE_SLOTS || age > MAX_ENTRY_AGE_SLOTS) return null;
    if (now - tape.lastTradeSlot > MAX_IDLE_ENTRY_SLOTS) return null;
    if (tape.entries >= 1) return null; // never re-enter a traded mint
    if (tape.buyAttempts >= MAX_BUY_ATTEMPTS) return null;
    if (now - tape.lastBuyAttemptSlot < BUY_RETRY_COOLDOWN_SLOTS) return null;
    if (this.held.has(tape.mint)) return null;
    if (this.hasPending(state, tape.mint)) return null;
    const curve = state.curves.get(tape.mint);
    if (curve !== undefined && curve.complete) return null;
    const stats = this.windowStats(tape, now);
    if (stats.last <= 0 || stats.startPrice <= 0) return null;
    const minNet = probe
      ? PROBE_MIN_NET_INFLOW_LAMPORTS
      : MIN_ENTRY_NET_INFLOW_LAMPORTS;
    const minBuyers = probe ? PROBE_MIN_BUYERS : MIN_DISTINCT_BUYERS;
    if (stats.net < minNet) return null;
    if (stats.buys < minBuyers) return null;
    if (stats.distinctBuyers < minBuyers) return null;
    // Acceleration: the newer half of the effective window must inflow
    // more than the older half (prior-art filter).
    if (stats.netNew <= 0 || stats.netNew <= stats.netOld) return null;
    const nearHighMin = probe
      ? PROBE_NEAR_HIGH_MIN_RATIO
      : NEAR_HIGH_MIN_RATIO;
    const nearAthMin = probe ? PROBE_NEAR_ATH_MIN_RATIO : NEAR_ATH_MIN_RATIO;
    const minMultiple = probe
      ? PROBE_MIN_MULTIPLE_FROM_CREATE
      : MIN_ENTRY_MULTIPLE_FROM_CREATE;
    const maxMultiple = probe
      ? PROBE_MAX_MULTIPLE_FROM_CREATE
      : MAX_ENTRY_MULTIPLE_FROM_CREATE;
    if (stats.last < stats.high * nearHighMin) return null;
    if (stats.last < tape.allTimeHigh * nearAthMin) return null;
    if (tape.createPrice > 0) {
      const multiple = stats.last / tape.createPrice;
      if (multiple < minMultiple || multiple > maxMultiple) {
        return null;
      }
    }
    return this.entryScore(stats);
  }

  private planEntries(
    state: BotState,
    batch: Batch,
    orders: OrderInput[],
    probe: boolean,
  ): void {
    const now = batch.slot;
    // Probe mode only when the distinct-coin pace lags the schedule.
    if (probe) {
      if (this.firstSlot === null) return;
      const elapsed = now - this.firstSlot;
      if (elapsed < PROBE_MIN_ELAPSED_SLOTS) return;
      const target = Math.min(
        GUARDRAIL_TARGET_COINS,
        Math.floor((GUARDRAIL_TARGET_COINS * elapsed) / PACE_HORIZON_SLOTS),
      );
      const done = this.completedCoins.size;
      if (done + PROBE_MIN_SHORTFALL > target) return;
      if (this.probes.size >= 1) return; // at most one probe in flight
    } else {
      if (this.batchCommitted >= 5) return;
      if (this.openExposureLamports() >= MAX_EXPOSURE_LAMPORTS) return;
    }
    // Collect candidates in deterministic order (insertion order of the
    // tape map), score them, then sort by score desc, mint asc.
    const scored: {
      mint: string;
      score: [number, number, number];
      tape: CoinTape;
    }[] = [];
    for (const tape of this.tapes.values()) {
      const score = this.entrySignal(state, tape, now, probe);
      if (score !== null) scored.push({ mint: tape.mint, score, tape });
    }
    scored.sort((a, b) => {
      for (let i = 0; i < 3; i++) {
        if (b.score[i] !== a.score[i]) return b.score[i] - a.score[i];
      }
      return a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0;
    });
    let bought = 0;
    for (const candidate of scored) {
      if (bought >= MAX_NEW_ENTRIES_PER_BATCH) break;
      if (orders.length >= 16) break;
      if (this.batchCommitted >= 5) break;
      const stake = probe ? PROBE_BUY_LAMPORTS : INITIAL_BUY_LAMPORTS;
      if (stake < MIN_ORDER_LAMPORTS) continue;
      if (
        this.openExposureLamports() + stake > MAX_EXPOSURE_LAMPORTS &&
        !probe
      ) {
        continue;
      }
      const cap = state.maxBuyLamports(candidate.mint);
      if (cap < BigInt(MIN_ORDER_LAMPORTS)) continue;
      let quote = BigInt(stake);
      if (quote > cap) quote = cap;
      if (quote < BigInt(MIN_ORDER_LAMPORTS)) continue;
      // Cash check against this batch's budget: the buy plus its tx
      // fee plus the exit reserve.
      const txFee = state.txFeeLamports();
      const need =
        quote + txFee + BigInt(MIN_CASH_RESERVE_LAMPORTS);
      if (BigInt(this.cashBudgetLamports) < need) continue;
      const entryCurve = state.curves.get(candidate.mint);
      if (entryCurve !== undefined) {
        candidate.tape.lastOrderSpot = priceFromReserves(
          entryCurve.virtual_quote_reserves,
          entryCurve.virtual_token_reserves,
        );
      }
      orders.push({
        side: "buy",
        mint: candidate.mint,
        quote_lamports: quote.toString(),
        max_slippage_bps: SLIPPAGE_BUY_BPS,
      });
      this.batchOrdered.add(candidate.mint);
      this.batchCommitted += 1;
      this.cashBudgetLamports -= Number(quote) + Number(txFee);
      this.pendingBuyLamports.set(
        candidate.mint,
        (this.pendingBuyLamports.get(candidate.mint) ?? 0) + Number(quote),
      );
      candidate.tape.buyAttempts += 1;
      candidate.tape.lastBuyAttemptSlot = now;
      if (probe) this.probes.set(candidate.mint, null);
      this.lastBuySlot = now;
      bought += 1;
      // Probe mode schedules exactly one probe per batch.
      if (probe) break;
    }
  }

  onDone(_state: BotState, _done: unknown): void {
    // Nothing to do: the harness flattens positions itself.
  }
}

/** Build the bot the grader runs. */
export function createSharpeBot(): SharpeBot {
  return new SharpeBot();
}

import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";

// Only speak the harness protocol when executed as the entrypoint, so the
// test suite can import this module without starting the line loop.
// Compare resolved paths (Neon review, Fase 5): if the harness invokes
// the entry through a symlink, import.meta.url is the real path while
// process.argv[1] is the link, and a naive comparison would silently
// skip the whole run.
let entryIsMain = false;
if (process.argv[1] !== undefined) {
  try {
    entryIsMain =
      import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    entryIsMain =
      import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}
if (entryIsMain) {
  await runBot(createSharpeBot());
}
