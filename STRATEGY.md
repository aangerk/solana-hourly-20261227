# Strategy — Hourly Solana Trading Bot Sprint (Dec 26)

## Setup

- Universe: FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF (hourly bars).
- Capital 10,000 USDC, long-only, no leverage, 25% max weight per name,
  10 bps fee + 5 bps slippage, orders decided on bar k fill at bar k+1 open.
- Final: unseen 72-hour window after the deadline; a prize needs net PnL
  above the equal-weight buy-and-hold baseline; guardrails are at least
  8 trades and maximum drawdown at most 25%.

## Rule

Evaluate every 12 bars (first at bar 12, once a 12-bar return exists):

1. Score each symbol by 12-bar return divided by 24-bar hourly-return
   volatility (volatility floored at 0.2%/bar).
2. Qualify only if 12-bar return > +1.5% and EMA(3) > EMA(12).
3. Hold the top 4 qualifiers, inverse-volatility weighted, 24.5% cap per
   name, 96% maximum total exposure. No qualifiers means all cash.
4. Rebalance toward target weights only outside a 3%-of-equity no-trade
   band. Sells go out on the evaluation bar; buys wait one bar so sell
   proceeds are in cash before they are spent.

Risk overlay, checked every bar:

- Sell any position down more than 9% versus its cost.
- Beyond 6% equity drawdown from peak, target exposure is halved.
- Beyond 10% drawdown, flatten everything and freeze new entries 24 bars
  (freeze set on the first crossing only).
- Starter probes: at mid-cycle bars (18, 30, 42, ...), if filled trades are
  behind the pace needed for the 8-trade floor and exposure is under 50%,
  buy 1.5% of equity in the best-scoring unheld symbol and sell it 6 bars
  later unless it was upgraded into a full target position.
- Slippage cap 400 bps on every order.

## Why

Buy-and-hold buys all seven names at bar 0 and never sells, so in a falling
72 hours it absorbs the full decline (dev window: -869 USDC, -8.7%) and in a
rising one it dilutes the winners with the laggards. This bot pays for
exposure only after a name has already risen 1.5% in 12 hours with a rising
short EMA, concentrates in the four strongest risk-adjusted names, and
otherwise keeps cash. The 12-bar evaluation cadence matters more than the
exact threshold: in offline simulation the same signal re-entered hourly
whipsawed to about -510 USDC over 39 trades on the dev window, while the
twice-daily cadence kept turnover near a third of that.

## Dev-window evidence (136 bars, all tokens down 3-14%)

- This bot (grade-local, process driver): net PnL -94.84 USDC, 15 trades over 5 symbols, maximum drawdown
  1.12%, exposure 6.2%, fees 25.51 USDC, 0 rejected orders, guardrails met,
  two executions byte-identical.
- Buy-and-hold baseline, same grader: -869.34 USDC, 7 trades, maximum
  drawdown 10.92%. Margin about +774 USDC.
- Offline rolling 72-hour subwindows of the dev set (9 windows, cold start):
  the rule beat buy-and-hold in 7-8 of 9; the losing case is the one
  strongly rising window, where waiting 12 bars for proof of trend gives up
  roughly 200 USDC versus being invested from bar 0. That is the accepted
  cost of not eating a falling tape.
- Variants tested and rejected on those subwindows: breadth-based threshold
  relaxation, a bar-6 early half-entry, 1.0% entry threshold, hourly
  re-entry, and a permanent 60-70% base exposure (surrenders most of the
  falling-tape margin for upside the signal does not reliably time).

## DeepSeek review

Reviewed before submission. Adopted: widen the per-position stop from -7%
to -9% (hourly volatility makes -7% whipsaw-prone), set the drawdown freeze
only on the first crossing, let starter probes exit on schedule regardless
of a stale target map, and raise the per-name cap to 24.5%. Rejected with
dev evidence: permanent base exposure and a 0.5% entry threshold, both of
which tested worse across the rolling subwindows.
