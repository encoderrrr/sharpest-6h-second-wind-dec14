# sharpest-6h-second-wind-dec14

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/encoderrrr/sharpest-6h-second-wind-dec14/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/encoderrrr/sharpest-6h-second-wind-dec14/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Entry for the [make.fun "Pump.fun Paper Sprint: Sharpest 6h Trader Wins" bounty](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe).

## The bot

A second-wind paper scalper. It starts with 10 SOL of paper money on a
replay of pump.fun bonding-curve data and only makes strategy buys on coins
that have already attracted a broad crowd (at least 25 distinct buyers,
at least 4 SOL of real reserve, creator has not sold), dipped to at most
80% of their high without falling below 95% of their launch price, and are
rebounding at least 20% versus their price 3,000 slots earlier on
buy-dominated flow. Stakes target 0.2 SOL and are usually bound by the
1%-of-real-reserve order cap; at most five positions are open at once, one
per coin, never re-bought.

Exits key off the price ratio versus the decision price: +7% take-profit,
a trailing exit once the peak reaches +4%, a -5% stop, a 1,000-slot maximum
hold, and immediate exits if the creator sells or the tape goes stale.
Minimum-size pace trades (0.0103 SOL on liquid, creator-unsold coins scored
by recent buy-minus-sell flow) keep round trips on pace for the
at-least-20-coins guardrail. A loss budget halves stakes below -0.5 SOL
mark-to-market and stops new strategy entries below -1 SOL.

Deterministic, no network, no secrets, paper money only. The entrypoint is
`main.ts`, run by the grader as `node main.ts`; `vendor/makefun-bot.ts` is
the make.fun SDK shim from the competition kit.
