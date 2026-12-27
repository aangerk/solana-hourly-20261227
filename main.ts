// Hourly Solana trend bot (deterministic, long-only, no clock/random/network).
//
// Idea: buy-and-hold is fully invested in all 7 names from bar 0, so it eats the
// whole drawdown in a falling 72h window and dilutes winners in a rising one.
// This bot only pays for exposure when the tape has already proven itself:
// every 12 bars it ranks symbols by 12-bar return per unit of 24-bar hourly
// volatility, keeps those with return > 1.5% and EMA(3) > EMA(12), holds the
// top 4 inverse-volatility weighted (24.5% cap each, 96% total), and otherwise
// sits in cash. Evaluating twice a day instead of every bar was the single
// biggest dev-window win: hourly re-entry whipsaws (39 trades, about -$510
// in offline simulation) while the 12-bar cadence keeps the same signal at
// roughly a third of the turnover.
//
// Guardrails: 24.5% per-name cap (under the 25% harness cap), 3%-of-equity
// no-trade band so positions are not resized for noise, a -9% per-position
// stop versus cost, a 10% equity-drawdown kill switch that flattens and
// freezes entries for 24 bars, exposure halved when drawdown exceeds 6%,
// and small 1.5%-of-equity starter probes only when the filled-trade pace
// would otherwise miss the 8-trade minimum. Sells and buys never share a
// reply: buys wait one bar for sell proceeds to land in cash.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12; // bars for the momentum return
const VOL_WINDOW = 24; // bars for hourly-return volatility
const EVAL_EVERY = 12; // bars between portfolio evaluations
const ENTRY_RETURN = 0.015; // minimum 12-bar return to qualify
const TOP_K = 4;
const MAX_WEIGHT = 0.245; // per name, under the 0.25 harness cap
const MAX_EXPOSURE = 0.96;
const BAND = 0.03; // no-trade band, fraction of equity
const POSITION_STOP = 0.09; // sell a position down 9% versus cost (hourly vol makes 7% whipsaw-prone)
const DD_HALVE = 0.06; // halve target exposure beyond 6% drawdown
const DD_FLATTEN = 0.1; // flatten + freeze beyond 10% drawdown
const FREEZE_BARS = 24;
const PROBE_WEIGHT = 0.015; // starter probe size, fraction of equity
const MAX_SLIPPAGE_BPS = 400;

const closes = new Map<string, number[]>();
const emaFast = new Map<string, number>();
const emaSlow = new Map<string, number>();
let peakEquity = 0;
let filledTrades = 0;
let freezeUntil = -1;
let pendingBuys: Map<string, number> | null = null; // symbol -> target weight
let probe: { symbol: string; sellSeq: number } | null = null;
let lastTarget = new Map<string, number>();

const eqUsd = (s: BarsState) => Number(s.equity) / 1e6;
const posUsd = (s: BarsState, symbol: string) =>
  Number(s.value(symbol, s.positions.get(symbol)?.qty ?? 0n)) / 1e6;

function stats(symbol: string): { ret: number; vol: number; score: number } | null {
  const c = closes.get(symbol);
  if (!c || c.length <= LOOKBACK) return null;
  const now = c[c.length - 1];
  const ret = now / c[c.length - 1 - LOOKBACK] - 1;
  const rets: number[] = [];
  for (let i = Math.max(1, c.length - VOL_WINDOW); i < c.length; i++) {
    rets.push(Math.log(c[i] / c[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
  return { ret, vol, score: ret / Math.max(vol, 0.002) };
}

function desiredWeights(state: BarsState, drawdown: number): Map<string, number> {
  const ranked = state.hello.symbols
    .map((s) => s.symbol)
    .map((symbol) => ({ symbol, st: stats(symbol) }))
    .filter(
      (x) =>
        x.st !== null &&
        x.st.ret > ENTRY_RETURN &&
        (emaFast.get(x.symbol) ?? 0) > (emaSlow.get(x.symbol) ?? 0),
    )
    .sort((a, b) => b.st!.score - a.st!.score || (a.symbol < b.symbol ? -1 : 1))
    .slice(0, TOP_K);
  const out = new Map<string, number>();
  if (ranked.length === 0) return out;
  const exposure = drawdown > DD_HALVE ? MAX_EXPOSURE / 2 : MAX_EXPOSURE;
  const inv = ranked.map((x) => 1 / Math.max(x.st!.vol, 0.003));
  const total = inv.reduce((a, b) => a + b, 0);
  ranked.forEach((x, i) => out.set(x.symbol, Math.min(MAX_WEIGHT, (exposure * inv[i]) / total)));
  return out;
}

function buyOrders(state: BarsState, targets: Map<string, number>): OrderInput[] {
  const equity = eqUsd(state);
  const orders: OrderInput[] = [];
  let cashLeft = Number(state.cash) / 1e6;
  for (const symbol of [...targets.keys()].sort()) {
    const want = targets.get(symbol)! * equity;
    const cur = posUsd(state, symbol);
    if (want - cur <= BAND * equity) continue;
    const room = Number(state.weightRoom(symbol)) / 1e6;
    const amount = Math.min(want - cur, cashLeft * 0.99, room * 0.99);
    if (amount < 50) continue;
    cashLeft -= amount;
    orders.push({
      side: 'buy',
      symbol,
      notional_quote_units: BigInt(Math.floor(amount * 1e6)),
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
    if (probe?.symbol === symbol) probe = null; // upgraded to a real position
  }
  return orders;
}

function sellAll(state: BarsState, symbol: string): OrderInput {
  return {
    side: 'sell',
    symbol,
    qty: state.positions.get(symbol)!.qty,
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  };
}

await runBars({
  onBatch(state, batch) {
    const seq = batch.seq - state.warmupBars;
    for (const f of batch.fills) if (f.status === 'filled') filledTrades++;
    for (const bar of batch.bars) {
      const c = Number(BigInt(bar.c));
      const arr = closes.get(bar.symbol) ?? [];
      arr.push(c);
      closes.set(bar.symbol, arr);
      const kf = 2 / (3 + 1);
      const ks = 2 / (12 + 1);
      emaFast.set(bar.symbol, emaFast.has(bar.symbol) ? emaFast.get(bar.symbol)! + kf * (c - emaFast.get(bar.symbol)!) : c);
      emaSlow.set(bar.symbol, emaSlow.has(bar.symbol) ? emaSlow.get(bar.symbol)! + ks * (c - emaSlow.get(bar.symbol)!) : c);
    }
    if (state.warmingUp) return [];

    const equity = eqUsd(state);
    peakEquity = Math.max(peakEquity, equity);
    const drawdown = peakEquity > 0 ? 1 - equity / peakEquity : 0;

    // Risk overlay, checked every bar. The freeze is set on the first
    // crossing only, so it cannot be pushed forward bar after bar.
    if (drawdown > DD_FLATTEN && state.positions.size > 0) {
      if (seq >= freezeUntil) freezeUntil = seq + FREEZE_BARS;
      pendingBuys = null;
      probe = null;
      lastTarget = new Map();
      return [...state.positions.keys()].sort().map((s) => sellAll(state, s));
    }
    const stopped = [...state.positions.entries()]
      .filter(([symbol, p]) => {
        const cost = Number(p.cost) / 1e6;
        return cost > 0 && posUsd(state, symbol) < cost * (1 - POSITION_STOP);
      })
      .map(([symbol]) => symbol)
      .sort();
    if (stopped.length > 0) {
      pendingBuys = null;
      if (probe && stopped.includes(probe.symbol)) probe = null;
      return stopped.map((s) => sellAll(state, s));
    }

    // Buys deferred from the previous bar's sells.
    if (pendingBuys !== null) {
      const targets = pendingBuys;
      pendingBuys = null;
      return buyOrders(state, targets);
    }

    // Starter-probe exit: 6 bars after entry unless upgraded into the target.
    if (probe && seq >= probe.sellSeq && state.positions.has(probe.symbol)) {
      const symbol = probe.symbol;
      probe = null;
      if (posUsd(state, symbol) < 0.04 * equity) {
        return [sellAll(state, symbol)];
      }
    }

    // Portfolio evaluation twice a day.
    if (seq >= LOOKBACK && seq % EVAL_EVERY === 0 && seq >= freezeUntil) {
      const targets = desiredWeights(state, drawdown);
      lastTarget = targets;
      const sells: OrderInput[] = [];
      for (const symbol of [...state.positions.keys()].sort()) {
        const want = (targets.get(symbol) ?? 0) * equity;
        const cur = posUsd(state, symbol);
        if (cur - want <= BAND * equity) continue;
        const qty = state.positions.get(symbol)!.qty;
        if (want <= 0) {
          sells.push(sellAll(state, symbol));
          if (probe?.symbol === symbol) probe = null;
        } else {
          const fracBps = BigInt(Math.min(9999, Math.floor(((cur - want) / cur) * 10000)));
          sells.push({ side: 'sell', symbol, qty: (qty * fracBps) / 10000n, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      if (sells.length > 0) {
        pendingBuys = targets;
        return sells;
      }
      return buyOrders(state, targets);
    }

    // Starter probe: only when the trade pace would miss the 8-trade floor.
    if (seq >= 18 && seq % EVAL_EVERY === EVAL_EVERY / 2 && seq >= freezeUntil && probe === null) {
      const needed = seq < 54 ? (seq - 6) / 6 : 8;
      const exposure = [...state.positions.keys()].reduce((a, s) => a + posUsd(state, s), 0) / equity;
      if (filledTrades < needed && exposure < 0.5) {
        const candidate = state.hello.symbols
          .map((s) => s.symbol)
          .filter((symbol) => !state.positions.has(symbol))
          .map((symbol) => ({ symbol, st: stats(symbol) }))
          .filter((x) => x.st !== null)
          .sort((a, b) => b.st!.score - a.st!.score || (a.symbol < b.symbol ? -1 : 1))[0];
        if (candidate) {
          probe = { symbol: candidate.symbol, sellSeq: seq + 6 };
          return [{
            side: 'buy',
            symbol: candidate.symbol,
            notional_quote_units: BigInt(Math.floor(PROBE_WEIGHT * equity * 1e6)),
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          }];
        }
      }
    }
    return [];
  },
});
