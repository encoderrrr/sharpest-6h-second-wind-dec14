// Second-wind paper scalper for the make.fun Pump.fun Paper Sprint.
//
// Idea: most fresh pump.fun coins die, but a coin that already attracted a
// broad crowd, dipped well under its high without falling through its launch
// price, and is now rebounding hard on buy-dominated flow has shown both
// demand and a shakeout. Those are the only strategy buys. Everything else
// is either ignored or used for minimum-size "pace" round trips that keep
// the >=20 distinct-coin guardrail comfortably met in a 6-hour final.
//
// Deterministic, no network, no secrets: decisions depend only on the
// replayed batches. Paper money only.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// --- strategy knobs (tuned on the dev window, plateau values preferred) ---
const DIP_MAX_OF_HIGH = 0.80; // price at most 80% of the coin's high
const FLOOR_MIN_OF_LAUNCH = 0.95; // ...yet at least 95% of launch price
const MIN_DISTINCT_BUYERS = 25;
const MIN_REAL_RESERVE_SOL = 4;
const REBOUND_LOOKBACK_SLOTS = 3000;
const REBOUND_MIN = 0.20; // +20% versus the sampled price 3,000 slots ago
const FLOW_WINDOW_SLOTS = 1500;
const FLOW_MIN_BUY_SOL = 1.2;
const FLOW_MAX_SELL_RATIO = 0.7; // sell volume at most 70% of buy volume
const STAKE_SOL = 0.2; // usually bound by the 1%-of-real-reserve cap
const MIN_STAKE_SOL = 0.05;

// --- exits (price ratio versus the decision-time price) ---
// Dev tuning: exits at +6%..+8% all graded clearly positive while +10% and
// above gave the gains back, so take the middle of that plateau. With
// ~1.25% curve fees per side, +7% gross still locks in a real net gain.
const TAKE_PROFIT = 1.07;
const TRAIL_ARM = 1.04; // peak at least +4% ...
const TRAIL_DROP = 0.96; // ...then exit 4% below that peak
const STOP_LOSS = 0.95;
const MAX_HOLD_SLOTS = 1000;
const STALE_SLOTS = 250;

// --- pace trades: cheap round trips for the distinct-coin guardrail ---
const PACE_TARGET = 22;
const PACE_STAKE_LAMPORTS = 10_300_000n; // 0.0103 SOL, just over the 0.01 floor
const PACE_INTERVAL_SLOTS = 1800;
const PACE_HOLD_SLOTS = 40;
const PACE_MIN_BUYERS = 10;
const PACE_MIN_RESERVE_SOL = 2;
const PACE_MAX_RESERVE_SOL = 40;

// --- loss budget ---
const HALVE_BELOW_SOL = -0.5; // halve stakes below this mark-to-market
const STOP_BELOW_SOL = -1.0; // no new strategy entries below this

interface Coin {
  creator: string | null;
  creatorSold: boolean;
  launchPrice: number | null;
  highPrice: number;
  lastPrice: number;
  lastTradeSlot: number;
  buyers: Set<string>;
  // Sampled (slot, price) history, pruned to just past the rebound lookback.
  samples: Array<[number, number]>;
  // Recent flow entries (slot, buySol, sellSol) inside the flow window.
  flow: Array<[number, number, number]>;
  buyFlowSol: number;
  sellFlowSol: number;
}

interface OpenTrade {
  kind: 'strategy' | 'pace';
  decisionPrice: number;
  peakRatio: number;
  entrySlot: number;
  sellSent: boolean;
}

interface PendingBuy {
  kind: 'strategy' | 'pace';
  mint: string;
  decisionPrice: number;
  entrySlot: number;
}

const coins = new Map<string, Coin>();
const openTrades = new Map<string, OpenTrade>();
const pendingBuys = new Map<string, PendingBuy>();
const everBought = new Set<string>(); // filled or in-flight buys; never re-buy
let paceDone = 0; // pace buys filled or in flight
let nextPaceSlot = -1;
let orderSeq = 0;

function coinFor(mint: string): Coin {
  let coin = coins.get(mint);
  if (coin === undefined) {
    coin = {
      creator: null,
      creatorSold: false,
      launchPrice: null,
      highPrice: 0,
      lastPrice: 0,
      lastTradeSlot: -1,
      buyers: new Set<string>(),
      samples: [],
      flow: [],
      buyFlowSol: 0,
      sellFlowSol: 0,
    };
    coins.set(mint, coin);
  }
  return coin;
}

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function prune(coin: Coin, slot: number): void {
  // Keep one sample at or before the lookback edge so the rebound can be
  // measured against the price roughly REBOUND_LOOKBACK_SLOTS ago.
  const sampleEdge = slot - REBOUND_LOOKBACK_SLOTS;
  while (coin.samples.length > 1 && coin.samples[1][0] <= sampleEdge) {
    coin.samples.shift();
  }
  const flowEdge = slot - FLOW_WINDOW_SLOTS;
  while (coin.flow.length > 0 && coin.flow[0][0] <= flowEdge) {
    const [, buy, sell] = coin.flow.shift() as [number, number, number];
    coin.buyFlowSol -= buy;
    coin.sellFlowSol -= sell;
  }
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (nextPaceSlot < 0) nextPaceSlot = slot;
    const orders: OrderInput[] = [];
    const touched = new Set<string>();

    // Resolve our pending buys from the fills that arrived with this batch.
    // A rejected or failed buy never traded, so the coin (and the pace
    // budget) becomes available again.
    for (const fill of batch.fills) {
      const pending = pendingBuys.get(fill.client_id);
      if (pending === undefined) continue;
      pendingBuys.delete(fill.client_id);
      if (fill.status === 'filled') {
        openTrades.set(pending.mint, {
          kind: pending.kind,
          decisionPrice: pending.decisionPrice,
          peakRatio: 1,
          entrySlot: pending.entrySlot,
          sellSent: false,
        });
      } else {
        everBought.delete(pending.mint);
        if (pending.kind === 'pace') paceDone -= 1;
      }
    }
    // Positions the harness closed itself (curve complete / flatten) are gone.
    for (const mint of [...openTrades.keys()]) {
      if (!state.positions.has(mint) && !pendingBuys.size) openTrades.delete(mint);
      else if (!state.positions.has(mint)) {
        let stillPending = false;
        for (const p of pendingBuys.values()) if (p.mint === mint) stillPending = true;
        if (!stillPending) openTrades.delete(mint);
      }
    }

    // Fold this batch's events into the per-coin picture.
    for (const e of batch.events) {
      touched.add(e.mint);
      const coin = coinFor(e.mint);
      if (e.event === 'CreateEvent') {
        coin.creator = e.creator;
        coin.launchPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (coin.lastPrice === 0) coin.lastPrice = coin.launchPrice;
        if (coin.highPrice === 0) coin.highPrice = coin.launchPrice;
      } else if (e.event === 'TradeEvent') {
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        coin.lastPrice = price;
        if (price > coin.highPrice) coin.highPrice = price;
        coin.lastTradeSlot = e.slot;
        if (coin.creator === null) coin.creator = e.creator;
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        if (e.is_buy) {
          coin.buyers.add(e.user);
          coin.flow.push([e.slot, sol, 0]);
          coin.buyFlowSol += sol;
        } else {
          coin.flow.push([e.slot, 0, sol]);
          coin.sellFlowSol += sol;
          if (coin.creator !== null && e.user === coin.creator) coin.creatorSold = true;
        }
        const last = coin.samples[coin.samples.length - 1];
        if (last === undefined || e.slot - last[0] >= 25) coin.samples.push([e.slot, price]);
        else last[1] = price;
        prune(coin, slot);
      }
    }

    const txFee = state.txFeeLamports();
    let freeCash = state.freeCashLamports();
    let room = state.hello.caps.max_open_positions - state.committedPositionCount();

    // --- exits first: free up slots before considering new buys ---
    for (const [mint, trade] of openTrades) {
      if (trade.sellSent) continue;
      const holding = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (holding === undefined || curve === undefined || curve.complete) continue;
      const coin = coins.get(mint);
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || trade.decisionPrice <= 0) continue;
      const ratio = price / trade.decisionPrice;
      if (ratio > trade.peakRatio) trade.peakRatio = ratio;
      const held = slot - trade.entrySlot;
      const creatorGone = coin !== undefined && coin.creatorSold;
      const stale = coin !== undefined && slot - coin.lastTradeSlot > STALE_SLOTS;
      let exit = false;
      if (trade.kind === 'pace') {
        exit = held >= PACE_HOLD_SLOTS || ratio >= TAKE_PROFIT || ratio <= STOP_LOSS || creatorGone;
      } else {
        exit =
          ratio >= TAKE_PROFIT ||
          (trade.peakRatio >= TRAIL_ARM && ratio <= trade.peakRatio * TRAIL_DROP) ||
          ratio <= STOP_LOSS ||
          held >= MAX_HOLD_SLOTS ||
          creatorGone ||
          stale;
      }
      if (!exit) continue;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      orderSeq += 1;
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: 10_000,
        client_id: `s${orderSeq}`,
      });
      trade.sellSent = true;
    }

    // Mark-to-market for the loss budget (positions at curve price, net of
    // roughly one side of curve fees).
    let equitySol = Number(state.cash) / SOL;
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      equitySol += (Number(holding.token_amount) * price * 0.987) / SOL;
    }
    const pnlSol = equitySol - Number(BigInt(state.hello.capital.lamports)) / SOL;
    const stakeScale = pnlSol < HALVE_BELOW_SOL ? 0.5 : 1;

    const placeBuy = (mint: string, kind: 'strategy' | 'pace', lamports: bigint, price: number): boolean => {
      if (room <= 0 || orders.length >= state.hello.caps.max_orders_per_batch) return false;
      if (freeCash < lamports + txFee) return false;
      orderSeq += 1;
      const clientId = `b${orderSeq}`;
      orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: 500, client_id: clientId });
      pendingBuys.set(clientId, { kind, mint, decisionPrice: price, entrySlot: slot });
      everBought.add(mint);
      freeCash -= lamports + txFee;
      room -= 1;
      return true;
    };

    // --- strategy entries: second-wind candidates touched this batch ---
    if (pnlSol >= STOP_BELOW_SOL && room > 0) {
      interface Candidate { mint: string; price: number; rebound: number; reserveSol: number }
      const candidates: Candidate[] = [];
      for (const mint of touched) {
        if (everBought.has(mint) || openTrades.has(mint)) continue;
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (coin === undefined || curve === undefined || curve.complete) continue;
        if (coin.creatorSold || coin.launchPrice === null || coin.launchPrice <= 0) continue;
        if (coin.buyers.size < MIN_DISTINCT_BUYERS) continue;
        const reserveSol = Number(curve.real_quote_reserves) / SOL;
        if (reserveSol < MIN_REAL_RESERVE_SOL) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || coin.highPrice <= 0) continue;
        if (price > coin.highPrice * DIP_MAX_OF_HIGH) continue;
        if (price < coin.launchPrice * FLOOR_MIN_OF_LAUNCH) continue;
        prune(coin, slot);
        if (coin.buyFlowSol < FLOW_MIN_BUY_SOL) continue;
        if (coin.sellFlowSol > coin.buyFlowSol * FLOW_MAX_SELL_RATIO) continue;
        const anchor = coin.samples[0];
        if (anchor === undefined || anchor[1] <= 0) continue;
        // The anchor must be a full lookback old: a younger coin has no
        // 3,000-slot history to rebound from, however hot its first minutes.
        if (slot - anchor[0] < REBOUND_LOOKBACK_SLOTS) continue;
        const rebound = price / anchor[1] - 1;
        if (rebound < REBOUND_MIN) continue;
        candidates.push({ mint, price, rebound, reserveSol });
      }
      candidates.sort((a, b) => b.rebound - a.rebound || (a.mint < b.mint ? -1 : 1));
      for (const c of candidates) {
        const cap = state.maxBuyLamports(c.mint);
        const target = BigInt(Math.floor(STAKE_SOL * stakeScale * SOL));
        const lamports = cap < target ? cap : target;
        if (Number(lamports) / SOL < MIN_STAKE_SOL) continue;
        placeBuy(c.mint, 'strategy', lamports, c.price);
      }
    }

    // --- pace entry: one cheap round trip per interval until targeted ---
    if (paceDone < PACE_TARGET && slot >= nextPaceSlot && room > 0) {
      let bestMint: string | null = null;
      let bestPrice = 0;
      let bestScore = 0;
      for (const [mint, coin] of coins) {
        if (everBought.has(mint) || openTrades.has(mint)) continue;
        if (coin.creatorSold || coin.buyers.size < PACE_MIN_BUYERS) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / SOL;
        if (reserveSol < PACE_MIN_RESERVE_SOL || reserveSol > PACE_MAX_RESERVE_SOL) continue;
        if (state.maxBuyLamports(mint) < PACE_STAKE_LAMPORTS) continue;
        prune(coin, slot);
        const score = coin.buyFlowSol - coin.sellFlowSol;
        if (score <= bestScore) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0) continue;
        bestMint = mint;
        bestPrice = price;
        bestScore = score;
      }
      if (bestMint !== null && placeBuy(bestMint, 'pace', PACE_STAKE_LAMPORTS, bestPrice)) {
        paceDone += 1;
        nextPaceSlot = slot + PACE_INTERVAL_SLOTS;
      } else if (bestMint === null) {
        nextPaceSlot = slot + 100; // retry soon; a suitable coin will appear
      }
    }

    return orders;
  },
});
