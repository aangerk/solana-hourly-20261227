# solana-hourly-20261227

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/aangerk/solana-hourly-20261227/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/aangerk/solana-hourly-20261227/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Deterministic TypeScript trading bot for the make.fun hourly Solana bars
replay (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF). It evaluates the
portfolio every 12 bars, ranks symbols by 12-bar return per unit of 24-bar
hourly volatility, and holds the top 4 names that clear a +1.5% 12-bar return
with EMA(3) above EMA(12), inverse-volatility weighted at a 24.5% per-name
cap and 96% maximum exposure. When nothing qualifies it holds cash instead
of diluting into a falling tape — the main way it aims to beat the
equal-weight buy-and-hold baseline, which is fully invested from bar 0.

Guardrails: 3%-of-equity no-trade band, -9% per-position stop versus cost,
exposure halved beyond 6% equity drawdown, flatten-and-freeze beyond 10%,
and 1.5% starter probes only when the filled-trade pace would otherwise miss
the 8-trade minimum. Sells and buys never share a reply; buys wait one bar
for sell proceeds. No clock, randomness, network, or environment reads, so
two runs produce byte-identical action logs.

Dev window (136 hourly bars, all seven tokens down 3-14%): net PnL about
-95 USDC on 10,000 USDC capital versus about -869 USDC for buy-and-hold,
15 trades, 1.1% maximum drawdown, guardrails met. See STRATEGY.md.

## Run it

```sh
node main.ts
```

Speaks the agent-fun/bars-replay/v1 line protocol on stdin/stdout via the
vendored `vendor/makefun-bars.ts` shim.
