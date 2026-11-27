/**
 * Unit tests for the Sharpe Sprint bot (main.ts) — V9 parameters as
 * amended by the Fase 5 Neon review (V14/V15): initial 0.03 SOL, TP +25%,
 * SL -10%, trailing -10% from peak spot, max hold 1,400 slots, pyramid
 * +0.05 SOL to 0.20 SOL, entry window 180 slots with creation-anchored
 * acceleration halves; guardrail pace rescaled to one 6h window
 * (100,800 slots, target 26 coins, probe after 12,000 slots) with a
 * much looser probe filter (0.15 SOL inflow, 2 buyers, near-high 90%,
 * ATH 85%, 0.9x-3.0x create). V16d (AI Studio Run B): buy/sell reject
 * cooldown 15 slots, time/creator/breaker exits fire even when the
 * curve is missing (value 0); probes still never pyramid (V16b test
 * showed pyramiding them hurts: Sharpe +0.152 -> +0.130).
 *
 * Drives SharpeBot through BotState with synthetic harness batches — no
 * network, no clock, fully deterministic. Run with:
 *   node --test tests/test_main.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BotState } from "../vendor/agentfun-bot.ts";
import { createSharpeBot } from "../main.ts";
import type { Batch, BotState as BotStateType } from "../vendor/agentfun-bot.ts";

// --- Synthetic harness fixtures -------------------------------------------
// Price model: virtual_token_reserves fixed at 1e15; price (SOL/token) =
// virtual_quote_reserves / 1e15. Create price uses virtual quote 30 SOL.

const VT = 1_000_000_000_000_000n; // virtual token reserves
const CREATOR = "Creator1111111111111111111111111111111111";
const MINT_A = "MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const MINT_B = "MintBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const BUYERS = [
  "Buyer11111111111111111111111111111111111",
  "Buyer22222222222222222222222222222222222",
  "Buyer33333333333333333333333333333333333",
  "Buyer44444444444444444444444444444444444",
  "Buyer55555555555555555555555555555555555",
];

function makeHello(): any {
  return {
    type: "hello",
    protocol: "agent-fun/replay/v2",
    seed: "12345",
    universe: {
      program: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
      quote: "SOL",
      mayhem: "excluded",
      exclude_cashback: true,
      sample: { hash: "sha256", modulus: 16, residue: 15 },
    },
    capital: { lamports: "10000000000" },
    caps: {
      max_open_positions: 5,
      max_order_bps_of_real_reserve: 100,
      max_orders_per_batch: 16,
      shorts: false,
      leverage: false,
    },
    latency_slots: 2,
    fees: {
      protocol_bps_fallback: 95,
      creator_bps_fallback: 30,
      base_fee_lamports: "5000",
      priority_fee_lamports: "100000",
      failed_tx_bps: 200,
    },
  };
}

function tradeEvent(
  mint: string,
  slot: number,
  isBuy: boolean,
  user: string,
  solLamports: number,
  virtualQuote: bigint,
): any {
  return {
    event: "TradeEvent",
    mint,
    slot,
    signature: `sig-${slot}-${user.slice(0, 6)}-${isBuy ? "b" : "s"}`,
    block_time: null,
    chain_seq: slot,
    sol_amount: String(solLamports),
    token_amount: "1000000000000",
    is_buy: isBuy,
    user,
    timestamp: "0",
    virtual_sol_reserves: virtualQuote.toString(),
    virtual_token_reserves: VT.toString(),
    real_sol_reserves: "10000000000",
    real_token_reserves: "1000000000000",
    fee_recipient: CREATOR,
    fee_basis_points: "95",
    fee: "0",
    creator: CREATOR,
    creator_fee_basis_points: "30",
    creator_fee: "0",
    track_volume: true,
    total_unclaimed_tokens: "0",
    total_claimed_tokens: "0",
    current_sol_volume: "0",
    last_update_timestamp: "0",
    ix_name: "trade",
    mayhem_mode: false,
    cashback_fee_basis_points: "0",
    cashback: "0",
    buyback_fee_basis_points: "0",
    buyback_fee: "0",
    shareholders: [],
    quote_mint: "So11111111111111111111111111111111111111112",
    quote_amount: "0",
    virtual_quote_reserves: virtualQuote.toString(),
    real_quote_reserves: "10000000000",
    holder_rewards_bps: "0",
    holder_rewards: "0",
    creator_fee_unclaimed: "0",
  };
}

function createEvent(mint: string, slot: number): any {
  return {
    event: "CreateEvent",
    mint,
    slot,
    signature: `create-${slot}`,
    block_time: null,
    chain_seq: 0,
    name: "Test Coin",
    symbol: "TEST",
    uri: "https://example.invalid/test.json",
    bonding_curve: "Curve111111111111111111111111111111111",
    user: CREATOR,
    creator: CREATOR,
    timestamp: "0",
    virtual_token_reserves: VT.toString(),
    virtual_sol_reserves: "30000000000",
    real_token_reserves: VT.toString(),
    token_total_supply: VT.toString(),
    token_program: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    is_mayhem_mode: false,
    is_cashback_enabled: false,
    quote_mint: "So11111111111111111111111111111111111111112",
    virtual_quote_reserves: "30000000000",
    creator_fee_bps: "30",
    is_holder_reward: false,
    depth: 0,
  };
}

function makeBatch(
  seq: number,
  slot: number,
  events: any[],
  fills: any[] = [],
  positions: any[] = [],
  cash = "10000000000",
  marks: any[] = [],
): Batch {
  return {
    type: "batch",
    seq,
    slot,
    events,
    marks,
    fills,
    account: { cash_lamports: cash, positions },
  } as unknown as Batch;
}

/**
 * Build a qualifying momentum tape for `mint` ending at `endSlot`.
 * Trades accelerate: first half 0.015 SOL each, second half 0.025 SOL
 * each — net 0.56 SOL >= 0.45, newer half (0.35 SOL) > older half
 * (0.21 SOL). Price rises from 30 SOL virtual quote to 33 SOL (1.10x
 * create), staying near high. 5 distinct buyers, each net >= 0.095 SOL.
 */
function momentumEvents(
  mint: string,
  createSlot: number,
  endSlot: number,
  tradeCount = 28,
): any[] {
  const events: any[] = [createEvent(mint, createSlot)];
  const start = endSlot - 110;
  for (let i = 0; i < tradeCount; i++) {
    const slot = start + i * 4;
    const buyer = BUYERS[i % BUYERS.length];
    const solPerTrade = i < tradeCount / 2 ? 15_000_000 : 25_000_000;
    const vq = 30_000_000_000n + BigInt(i + 1) * 107_000_000n;
    events.push(tradeEvent(mint, slot, true, buyer, solPerTrade, vq));
  }
  return events;
}

function drive(
  bot: ReturnType<typeof createSharpeBot>,
  state: BotStateType,
  batches: Batch[],
): any[][] {
  const out: any[][] = [];
  for (const batch of batches) {
    state.applyBatch(batch);
    // Mirror runBot exactly: validate + assign client ids + record pending.
    const raw = bot.onBatch(state, batch);
    const orders = state.toOrders(raw);
    state.recordOrders(orders);
    out.push(orders === undefined ? [] : [...(orders as any[])]);
  }
  return out;
}

function freshBot(): { bot: ReturnType<typeof createSharpeBot>; state: BotStateType } {
  const bot = createSharpeBot();
  const state = new BotState(makeHello());
  bot.onHello?.(state);
  return { bot, state };
}

// --- Entry tests ----------------------------------------------------------

test("entry fires on a qualifying momentum tape (0.03 SOL buy)", () => {
  const { bot, state } = freshBot();
  const batches = [
    makeBatch(0, 1110, momentumEvents(MINT_A, 1000, 1110)),
  ];
  const [orders] = drive(bot, state, batches);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, "buy");
  assert.equal(orders[0].mint, MINT_A);
  assert.equal(orders[0].quote_lamports, "30000000");
  assert.equal(orders[0].max_slippage_bps, 500);
});

test("entry blocked when net inflow is too small", () => {
  const { bot, state } = freshBot();
  const events: any[] = [createEvent(MINT_A, 1000)];
  for (let i = 0; i < 5; i++) {
    events.push(
      tradeEvent(MINT_A, 1010 + i * 10, true, BUYERS[i], 10_000_000, 30_500_000_000n),
    );
  }
  const [orders] = drive(bot, state, [makeBatch(0, 1100, events)]);
  assert.equal(orders.length, 0);
});

test("entry blocked with fewer than 4 distinct buyers", () => {
  const { bot, state } = freshBot();
  const events: any[] = [createEvent(MINT_A, 1000)];
  for (let i = 0; i < 10; i++) {
    const vq = 30_000_000_000n + BigInt(i + 1) * 300_000_000n;
    events.push(tradeEvent(MINT_A, 1010 + i * 11, true, BUYERS[0], 45_000_000, vq));
  }
  const [orders] = drive(bot, state, [makeBatch(0, 1110, events)]);
  assert.equal(orders.length, 0);
});

test("entry blocked when the tape is not accelerating", () => {
  const { bot, state } = freshBot();
  // Uniform 20M trades: newer half equals older half, so the
  // acceleration gate (newer > older) fails even though net is 0.56 SOL.
  const events: any[] = [createEvent(MINT_A, 1000)];
  const start = 1110 - 110;
  for (let i = 0; i < 28; i++) {
    const vq = 30_000_000_000n + BigInt(i + 1) * 107_000_000n;
    events.push(
      tradeEvent(MINT_A, start + i * 4, true, BUYERS[i % 5], 20_000_000, vq),
    );
  }
  const [orders] = drive(bot, state, [makeBatch(0, 1110, events)]);
  assert.equal(orders.length, 0);
});

test("entry blocked when price is far above create price (> 2.5x)", () => {
  const { bot, state } = freshBot();
  const events: any[] = [createEvent(MINT_A, 1000)];
  for (let i = 0; i < 10; i++) {
    const vq = 30_000_000_000n + BigInt(i + 1) * 5_000_000_000n;
    const sol = i < 5 ? 45_000_000 : 60_000_000;
    events.push(tradeEvent(MINT_A, 1010 + i * 11, true, BUYERS[i % 5], sol, vq));
  }
  const [orders] = drive(bot, state, [makeBatch(0, 1110, events)]);
  assert.equal(orders.length, 0);
});

test("up to five new buys per batch with several qualifying mints", () => {
  const { bot, state } = freshBot();
  const events = [
    ...momentumEvents(MINT_A, 1000, 1110),
    ...momentumEvents(MINT_B, 1000, 1110),
  ];
  const [orders] = drive(bot, state, [makeBatch(0, 1110, events)]);
  const buys = orders.filter((o: any) => o.side === "buy");
  assert.equal(buys.length, 2);
});

// --- Exit tests -----------------------------------------------------------
// After the entry batch, simulate the buy fill (30M lamports spent at
// price 33 SOL virtual quote => tokens = 30e6 / (33e9/1e15)).

const ENTRY_PRICE_VQ = 33_000_000_000n;
const TOKENS_BOUGHT = (30_000_000n * VT) / ENTRY_PRICE_VQ;

function fillBuy(seq: number, slot: number): any {
  return {
    client_id: "o1",
    mint: MINT_A,
    side: "buy",
    status: "filled",
    reason: null,
    decided_slot: slot - 2,
    slot,
    quote_lamports: "30000000",
    token_amount: TOKENS_BOUGHT.toString(),
    fee_lamports: "0",
    tx_fee_lamports: "105000",
    fee_fallback: false,
  };
}

function positionBatch(
  seq: number,
  slot: number,
  vq: bigint,
  cash = "9970000000",
  events: any[] = [],
  tokensHeld: bigint = TOKENS_BOUGHT,
): Batch {
  return makeBatch(
    seq,
    slot,
    events,
    [],
    [
      {
        mint: MINT_A,
        token_amount: tokensHeld.toString(),
        cost_lamports: "30000000",
      },
    ],
    cash,
    [
      {
        mint: MINT_A,
        slot,
        virtual_token_reserves: VT.toString(),
        virtual_quote_reserves: vq.toString(),
        real_token_reserves: "1000000000000",
        real_quote_reserves: "1000000000",
      },
    ],
  );
}

function enterPosition(): { bot: ReturnType<typeof createSharpeBot>; state: BotStateType } {
  const { bot, state } = freshBot();
  drive(bot, state, [makeBatch(0, 1110, momentumEvents(MINT_A, 1000, 1110))]);
  // Buy fill arrives; position now held at entry price (vq 33 SOL).
  const fillBatch = makeBatch(1, 1112, [], [fillBuy(1, 1112)], [
    {
      mint: MINT_A,
      token_amount: TOKENS_BOUGHT.toString(),
      cost_lamports: "30000000",
    },
  ]);
  drive(bot, state, [fillBatch]);
  return { bot, state };
}

test("take-profit sells the whole position at +25%", () => {
  const { bot, state } = enterPosition();
  // Price +25%: vq 33 -> 41.5 SOL.
  const [orders] = drive(bot, state, [
    positionBatch(2, 1200, 41_500_000_000n),
  ]);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, "sell");
  assert.equal(orders[0].token_amount, TOKENS_BOUGHT.toString());
  assert.equal(orders[0].max_slippage_bps, 500);
});

test("stop-loss sells the whole position at -10%", () => {
  const { bot, state } = enterPosition();
  const [orders] = drive(bot, state, [
    positionBatch(2, 1200, 29_700_000_000n),
  ]);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, "sell");
  assert.equal(orders[0].max_slippage_bps, 500);
});

test("no exit while the price sits inside the band", () => {
  const { bot, state } = enterPosition();
  const [orders] = drive(bot, state, [
    positionBatch(2, 1200, 34_000_000_000n),
  ]);
  assert.equal(orders.length, 0);
});

test("trailing stop sells after a pullback from the peak spot", () => {
  const { bot, state } = enterPosition();
  // Rise to +10% (vq 36.3 SOL): peak set, no sell yet.
  const [first] = drive(bot, state, [positionBatch(2, 1200, 36_300_000_000n)]);
  assert.equal(first.length, 0);
  // Pull back to 32.5 SOL (below peak * 0.90 = 32.67 SOL).
  const [second] = drive(bot, state, [
    positionBatch(3, 1250, 32_500_000_000n),
  ]);
  assert.equal(second.length, 1);
  assert.equal(second[0].side, "sell");
  assert.equal(second[0].max_slippage_bps, 500);
});

test("max hold sells after 1400 slots with a flat price", () => {
  const { bot, state } = enterPosition();
  const [orders] = drive(bot, state, [
    positionBatch(2, 1112 + 1400, 33_500_000_000n),
  ]);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, "sell");
  assert.equal(orders[0].max_slippage_bps, 500);
});

test("creator-sold exits and blocks re-entry on that mint", () => {
  const { bot, state } = enterPosition();
  const sellEvent = tradeEvent(MINT_A, 1200, false, CREATOR, 50_000_000, 33_000_000_000n);
  const batch = positionBatch(2, 1200, 33_000_000_000n);
  (batch as any).events = [sellEvent];
  const [orders] = drive(bot, state, [batch]);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, "sell");
  // Simulate the sell fill closing the position, then offer the same
  // momentum tape again: the bot must never buy this mint again.
  const closeBatch = makeBatch(3, 1202, [], [
    {
      client_id: "o2",
      mint: MINT_A,
      side: "sell",
      status: "filled",
      reason: null,
      decided_slot: 1200,
      slot: 1202,
      quote_lamports: "30000000",
      token_amount: TOKENS_BOUGHT.toString(),
      fee_lamports: "0",
      tx_fee_lamports: "105000",
      fee_fallback: false,
    },
  ]);
  drive(bot, state, [closeBatch]);
  const [retry] = drive(bot, state, [
    makeBatch(4, 1450, momentumEvents(MINT_A, 1350, 1450)),
  ]);
  assert.equal(retry.filter((o: any) => o.side === "buy").length, 0);
});

test("a completed round trip never re-enters the same mint", () => {
  const { bot, state } = enterPosition();
  // Take-profit sell, then its fill closes the position.
  const [sellOrders] = drive(bot, state, [
    positionBatch(2, 1200, 41_500_000_000n),
  ]);
  assert.equal(sellOrders.length, 1);
  const closeBatch = makeBatch(3, 1202, [], [
    {
      client_id: "o2",
      mint: MINT_A,
      side: "sell",
      status: "filled",
      reason: null,
      decided_slot: 1200,
      slot: 1202,
      quote_lamports: "37500000",
      token_amount: TOKENS_BOUGHT.toString(),
      fee_lamports: "0",
      tx_fee_lamports: "105000",
      fee_fallback: false,
    },
  ]);
  drive(bot, state, [closeBatch]);
  const [retry] = drive(bot, state, [
    makeBatch(4, 1450, momentumEvents(MINT_A, 1350, 1450)),
  ]);
  assert.equal(retry.filter((o: any) => o.side === "buy").length, 0);
});

test("pending buy is not duplicated on the next batch", () => {
  const { bot, state } = freshBot();
  const events = momentumEvents(MINT_A, 1000, 1110);
  const first = drive(bot, state, [makeBatch(0, 1110, events)]);
  assert.equal(first[0].length, 1);
  // Same tape, one batch later, buy still pending (no fill reported):
  // the bot must not emit a second buy on the same mint.
  const second = drive(bot, state, [makeBatch(1, 1111, [])]);
  assert.equal(second[0].filter((o: any) => o.side === "buy").length, 0);
});

test("determinism: identical batch streams give identical orders", () => {
  const run = (): string => {
    const { bot, state } = freshBot();
    const batches = [
      makeBatch(0, 1000, momentumEvents(MINT_A, 1000, 1110)),
      makeBatch(1, 1112, [], [fillBuy(1, 1112)], [
        {
          mint: MINT_A,
          token_amount: TOKENS_BOUGHT.toString(),
          cost_lamports: "30000000",
        },
      ]),
      positionBatch(2, 1200, 41_500_000_000n),
    ];
    return JSON.stringify(drive(bot, state, batches));
  };
  assert.equal(run(), run());
});

// --- Pyramid tests ----------------------------------------------------------

test("pyramid adds 0.05 SOL to a runner with fresh inflow", () => {
  const { bot, state } = enterPosition();
  // Price +5% (vq 34.65 SOL) with a fresh 20M buy after the entry fill:
  // value 31.5M >= 30M * 1.02, price above last buy, post-buy net +20M.
  const freshBuy = tradeEvent(MINT_A, 1200, true, BUYERS[0], 20_000_000, 34_650_000_000n);
  const [orders] = drive(bot, state, [
    positionBatch(2, 1200, 34_650_000_000n, "9970000000", [freshBuy]),
  ]);
  const buys = orders.filter((o: any) => o.side === "buy");
  assert.equal(buys.length, 1);
  assert.equal(buys[0].quote_lamports, "50000000");
  assert.equal(buys[0].max_slippage_bps, 500);
});

test("pyramid does not add when inflow since the last buy is dead", () => {
  const { bot, state } = enterPosition();
  // Price +5% but the only post-buy trade is a 20M sell: post-buy net
  // is negative, so no add even though the position is up.
  const freshSell = tradeEvent(MINT_A, 1200, false, BUYERS[0], 20_000_000, 34_650_000_000n);
  const [orders] = drive(bot, state, [
    positionBatch(2, 1200, 34_650_000_000n, "9970000000", [freshSell]),
  ]);
  assert.equal(orders.filter((o: any) => o.side === "buy").length, 0);
});

// --- Probe test -------------------------------------------------------------

test("probe fires when the coin pace lags the schedule", () => {
  const { bot, state } = freshBot();
  // First batch sets firstSlot = 1000. The probe batch arrives at slot
  // 70,000 with a fresh qualifying coin (created 69,900, age 100):
  // elapsed 69,000 >= 12,000; pace target min(24, floor(24*69000/100800))
  // = 16; done = 0, shortfall 4 -> probe allowed. The probe buys the
  // best candidate at 0.02 SOL; the normal entry then skips it (pending).
  drive(bot, state, [makeBatch(0, 1000, [])]);
  const [orders] = drive(bot, state, [
    makeBatch(1, 70000, momentumEvents(MINT_A, 69900, 70000)),
  ]);
  const buys = orders.filter((o: any) => o.side === "buy");
  assert.equal(buys.length, 1);
  assert.equal(buys[0].quote_lamports, "20000000");
});

test("probe buys a weak tape the normal filter rejects", () => {
  const { bot, state } = freshBot();
  // Weak momentum: net 0.30 SOL (< 0.45 normal, >= 0.15 probe), 3
  // distinct buyers (< 4 normal, >= 2 probe), last price 30.5 SOL vs
  // a 33 SOL high (92% — below the normal 96% near-high gate, above
  // the probe 90%). At slot 18,000 pace lags (target 4, done 0), so
  // the probe buys 0.02 SOL. The same tape must NOT trigger a normal
  // entry (see the next test).
  drive(bot, state, [makeBatch(0, 1000, [])]);
  const [orders] = drive(bot, state, [
    makeBatch(1, 18000, weakMomentumEvents(MINT_A, 17900, 18000)),
  ]);
  const buys = orders.filter((o: any) => o.side === "buy");
  assert.equal(buys.length, 1);
  assert.equal(buys[0].quote_lamports, "20000000");
});

test("normal entry rejects the weak tape (no pace lag)", () => {
  const { bot, state } = freshBot();
  // Same weak tape, but the window has only run 110 slots: the probe
  // cannot fire yet (needs >= 12,000), and the normal filter rejects
  // it on inflow, buyer count, and near-high.
  const [orders] = drive(bot, state, [
    makeBatch(0, 1110, weakMomentumEvents(MINT_A, 1000, 1110)),
  ]);
  assert.equal(orders.length, 0);
});

/**
 * Weak momentum tape: net inflow 0.30 SOL (first half 6x 0.015, second
 * half 6x 0.035), 3 distinct buyers at 0.10 SOL net each, price rising
 * to 33 SOL then pulling back to 30.5 SOL (92% of the high).
 */
function weakMomentumEvents(
  mint: string,
  createSlot: number,
  endSlot: number,
): any[] {
  const events: any[] = [createEvent(mint, createSlot)];
  const start = endSlot - 110;
  for (let i = 0; i < 12; i++) {
    const slot = start + i * 9;
    const buyer = BUYERS[i % 3];
    const solPerTrade = i < 6 ? 15_000_000 : 35_000_000;
    const peak = i <= 8;
    const vq = peak
      ? 30_000_000_000n + BigInt(i + 1) * 375_000_000n
      : 33_000_000_000n - BigInt(i - 8) * 833_000_000n;
    events.push(tradeEvent(mint, slot, true, buyer, solPerTrade, vq));
  }
  return events;
}

test("probe fires early on the 6h schedule (elapsed 17,000 slots)", () => {
  const { bot, state } = freshBot();
  // 6h-calibrated pace (Neon review, Fase 5): elapsed 17,000 >= 12,000;
  // target min(24, floor(24*17000/100800)) = 4; done = 0, shortfall 4
  // -> probe allowed. Under the old 24h schedule (340,000 slots) the
  // target at this elapsed would have been 1 and the probe dead.
  drive(bot, state, [makeBatch(0, 1000, [])]);
  const [orders] = drive(bot, state, [
    makeBatch(1, 18000, momentumEvents(MINT_A, 17900, 18000)),
  ]);
  const buys = orders.filter((o: any) => o.side === "buy");
  assert.equal(buys.length, 1);
  assert.equal(buys[0].quote_lamports, "20000000");
});

test("wash trader does not count as a distinct buyer (net per wallet)", () => {
  const { bot, state } = freshBot();
  // Buyer1 buys 0.30 SOL then sells 0.29 SOL: net 0.01 SOL < 0.015, so
  // it must NOT count toward the 4-buyer gate (Neon review, Fase 5).
  // Net inflow is still 0.49 SOL >= 0.45 and acceleration holds
  // (old half net 0.01, new half net 0.48), so only the buyer gate
  // blocks the entry: 3 net buyers, not 4.
  const events: any[] = [createEvent(MINT_A, 1000)];
  events.push(tradeEvent(MINT_A, 1005, true, BUYERS[0], 300_000_000, 30_500_000_000n));
  events.push(tradeEvent(MINT_A, 1015, false, BUYERS[0], 290_000_000, 31_000_000_000n));
  events.push(tradeEvent(MINT_A, 1040, true, BUYERS[1], 160_000_000, 31_500_000_000n));
  events.push(tradeEvent(MINT_A, 1060, true, BUYERS[2], 160_000_000, 32_000_000_000n));
  events.push(tradeEvent(MINT_A, 1080, true, BUYERS[3], 160_000_000, 32_500_000_000n));
  const [orders] = drive(bot, state, [makeBatch(0, 1110, events)]);
  assert.equal(orders.length, 0);
});

test("pyramid does not add on a completed curve", () => {
  const { bot, state } = enterPosition();
  // Price +5% with fresh inflow (the usual add setup) PLUS a
  // CompleteEvent for the mint in the same batch: the add must not
  // fire — the harness rejects buys on completed curves
  // (token_complete) and the failed tx still costs fees (Neon review).
  const freshBuy = tradeEvent(MINT_A, 1200, true, BUYERS[0], 20_000_000, 34_650_000_000n);
  const completeEvent: any = { event: "CompleteEvent", mint: MINT_A, slot: 1200 };
  const [orders] = drive(bot, state, [
    positionBatch(2, 1200, 34_650_000_000n, "9970000000", [freshBuy, completeEvent]),
  ]);
  assert.equal(orders.filter((o: any) => o.side === "buy").length, 0);
});

// --- Pending-exposure test -------------------------------------------------
// Near the 0.20 SOL per-mint cap, an emitted-but-unfilled add must count
// against the room (Neon review, Fase 5): after three filled 0.05 SOL
// adds (invested 0.18) a fourth add clamps to 0.02 SOL, and while that
// 0.02 SOL add is still in flight a fifth batch must NOT emit another
// add (room 0.20 - 0.18 - 0.02 = 0).

function fillAdd(seq: number, slot: number, vq: bigint, quote = "50000000", clientId = "o2"): any {
  const tokens = (BigInt(quote) * VT) / vq;
  return {
    client_id: clientId,
    mint: MINT_A,
    side: "buy",
    status: "filled",
    reason: null,
    decided_slot: slot - 2,
    slot,
    quote_lamports: quote,
    token_amount: tokens.toString(),
    fee_lamports: "0",
    tx_fee_lamports: "105000",
    fee_fallback: false,
  };
}

test("a probe position never pyramids (marginal coins stay small)", () => {
  const { bot, state } = freshBot();
  // Pace lags at slot 18,000 (target 4, done 0): the probe buys 0.02 SOL.
  drive(bot, state, [makeBatch(0, 1000, [])]);
  const [probeOrders] = drive(bot, state, [
    makeBatch(1, 18000, momentumEvents(MINT_A, 17900, 18000)),
  ]);
  assert.equal(probeOrders.length, 1);
  assert.equal(probeOrders[0].quote_lamports, "20000000");
  // Fill the probe buy (client o1, the first emitted order).
  const probeTokens = (20_000_000n * VT) / 33_000_000_000n;
  const fillBatch = makeBatch(2, 18002, [], [{
    client_id: "o1",
    mint: MINT_A,
    side: "buy",
    status: "filled",
    reason: null,
    decided_slot: 18000,
    slot: 18002,
    quote_lamports: "20000000",
    token_amount: probeTokens.toString(),
    fee_lamports: "0",
    tx_fee_lamports: "105000",
    fee_fallback: false,
  }], [
    { mint: MINT_A, token_amount: probeTokens.toString(), cost_lamports: "20000000" },
  ]);
  drive(bot, state, [fillBatch]);
  // Runner setup that WOULD trigger an add on a normal position (price
  // 36 SOL, value 0.0218 SOL >= 0.02 * 1.02, fresh inflow): a probe
  // must still emit no add — pyramiding marginal probe coins lost
  // money on dev (V16b: Sharpe +0.152 -> +0.130).
  const freshBuy = tradeEvent(MINT_A, 18020, true, BUYERS[0], 20_000_000, 36_000_000_000n);
  const [addOrders] = drive(bot, state, [
    positionBatch(3, 18020, 36_000_000_000n, "9980000000", [freshBuy], probeTokens),
  ]);
  const buys = addOrders.filter((o: any) => o.side === "buy");
  assert.equal(buys.length, 0);
});

test("a rejected add does not re-fire within the 15-slot cooldown", () => {
  const { bot, state } = enterPosition();
  // Add #1 fires (0.05 SOL) at slot 1200.
  const freshBuy = tradeEvent(MINT_A, 1200, true, BUYERS[0], 20_000_000, 34_650_000_000n);
  const [first] = drive(bot, state, [
    positionBatch(2, 1200, 34_650_000_000n, "9970000000", [freshBuy]),
  ]);
  const buys = first.filter((o: any) => o.side === "buy");
  assert.equal(buys.length, 1);
  assert.equal(buys[0].client_id, "o2");
  // The add is rejected by the harness (slippage).
  const rejectBatch = makeBatch(3, 1210, [], [{
    client_id: "o2",
    mint: MINT_A,
    side: "buy",
    status: "rejected",
    reason: "slippage",
    decided_slot: 1202,
    slot: 1210,
    quote_lamports: "50000000",
    token_amount: "0",
    fee_lamports: "0",
    tx_fee_lamports: "105000",
    fee_fallback: false,
  }], [
    { mint: MINT_A, token_amount: TOKENS_BOUGHT.toString(), cost_lamports: "30000000" },
  ]);
  drive(bot, state, [rejectBatch]);
  // Same add setup 5 slots later: still inside the cooldown.
  const freshBuy2 = tradeEvent(MINT_A, 1215, true, BUYERS[0], 20_000_000, 34_650_000_000n);
  const [second] = drive(bot, state, [
    positionBatch(4, 1215, 34_650_000_000n, "9970000000", [freshBuy2]),
  ]);
  assert.equal(second.filter((o: any) => o.side === "buy").length, 0);
  // 20 slots after the rejection the add fires again.
  const freshBuy3 = tradeEvent(MINT_A, 1230, true, BUYERS[0], 20_000_000, 34_650_000_000n);
  const [third] = drive(bot, state, [
    positionBatch(5, 1230, 34_650_000_000n, "9970000000", [freshBuy3]),
  ]);
  assert.equal(third.filter((o: any) => o.side === "buy").length, 1);
});

test("max-hold exit fires even when the curve is missing (value 0)", () => {
  const { bot, state } = enterPosition();
  // Entry slot 1112; max hold 1,400 slots -> slot 2512. This batch
  // carries the position but NO mark for the mint, so the curve is
  // missing and the value prices at 0 — the time-based exit must still
  // fire (AI Studio Run B, Fase 5).
  const [orders] = drive(bot, state, [
    makeBatch(2, 2512, [], [], [
      { mint: MINT_A, token_amount: TOKENS_BOUGHT.toString(), cost_lamports: "30000000" },
    ]),
  ]);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, "sell");
});

test("pending add counts against the per-mint cap room", () => {
  const { bot, state } = enterPosition();
  // Cumulative tokens held after each filled add, for the synthetic
  // account positions the BotState reads.
  let tokensHeld = TOKENS_BOUGHT;
  let seq = 2;
  let slot = 1200;
  const vqs = [34_650_000_000n, 36_000_000_000n, 37_500_000_000n];
  for (let i = 0; i < vqs.length; i++) {
    const vq = vqs[i]!;
    const freshBuy = tradeEvent(MINT_A, slot, true, BUYERS[0], 20_000_000, vq);
    const [orders] = drive(bot, state, [
      positionBatch(seq, slot, vq, "9970000000", [freshBuy], tokensHeld),
    ]);
    const buys = orders.filter((o: any) => o.side === "buy");
    assert.equal(buys.length, 1);
    assert.equal(buys[0].quote_lamports, "50000000");
    tokensHeld += (50_000_000n * VT) / vq;
    seq += 1;
    slot += 10;
    // Fill the add; the next positionBatch must carry the new balance.
    // The fill's client_id must match the emitted order's id (the shim
    // matches fills to pending orders): entry was o1, so add #i is o(i+2).
    const fillBatch = makeBatch(seq, slot, [], [fillAdd(seq, slot, vq, "50000000", `o${i + 2}`)], [
      { mint: MINT_A, token_amount: tokensHeld.toString(), cost_lamports: "30000000" },
    ]);
    drive(bot, state, [fillBatch]);
    seq += 1;
    slot += 10;
  }
  // Invested is now 0.18 SOL. The fourth add clamps to the 0.02 SOL room.
  const vq4 = 39_000_000_000n;
  const freshBuy4 = tradeEvent(MINT_A, slot, true, BUYERS[0], 20_000_000, vq4);
  const [fourth] = drive(bot, state, [
    positionBatch(seq, slot, vq4, "9970000000", [freshBuy4], tokensHeld),
  ]);
  const buys4 = fourth.filter((o: any) => o.side === "buy");
  assert.equal(buys4.length, 1);
  assert.equal(buys4[0].quote_lamports, "20000000");
  // The 0.02 SOL add has NOT filled yet. A fifth batch with price still
  // rising and fresh inflow must emit nothing: room is 0.20 - 0.18 - 0.02.
  seq += 1;
  slot += 10;
  const vq5 = 40_000_000_000n;
  const freshBuy5 = tradeEvent(MINT_A, slot, true, BUYERS[0], 20_000_000, vq5);
  const [fifth] = drive(bot, state, [
    positionBatch(seq, slot, vq5, "9970000000", [freshBuy5], tokensHeld),
  ]);
  assert.equal(fifth.filter((o: any) => o.side === "buy").length, 0);
});
