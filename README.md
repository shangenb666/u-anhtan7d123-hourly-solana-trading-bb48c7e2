# u-anhtan7d123-hourly-solana-trading-bb48c7e2

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/shangenb666/u-anhtan7d123-hourly-solana-trading-bb48c7e2/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/shangenb666/u-anhtan7d123-hourly-solana-trading-bb48c7e2/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

## Ember Four — 12-bar momentum, 4 seats, sliding exit, breadth brake

A deterministic TypeScript paper-trading bot for the house `solana-bars-1h`
(`bars-forward-72h`) replay: hourly bars across FARTCOIN, JITOSOL, POPCAT,
RAY, SOL, WETH and WIF, ranked by net PnL against the buy-and-hold baseline.

One main signal, one risk gate:

- **Signal:** 12-bar cross-sectional momentum with a small fixed high-beta
  lean (FARTCOIN/POPCAT/WIF/RAY). Four seats weighted 30/27/23/18% of equity.
- **Sliding exit:** every 12 scored bars the weakest seat slides out and the
  strongest outsider slides in next bar; between rotations a seat down 7%
  from its peak close since entry (held ≥6 bars) is sold and replaced.
- **Gate:** a breadth crash brake — SOL down >4% over 6 bars with at least
  five of seven symbols red defers new buys and tightens the trail to 4.5%.
- A late-window guard forces a swap if the book is short of 8 trades, and no
  fresh seat opens after scored bar 66. Target shape: ~4 assets, ~12 trades.

## Run it

```sh
node main.ts
```

Speaks `agent-fun/bars-replay/v1` on stdin/stdout via the vendored
`vendor/makefun-bars.ts` shim (byte-identical copy of the kit SDK). No
network, no randomness, no secrets, paper only — two runs on the same bars
produce byte-identical action logs. Locally verified with a synthetic
64-bar warm-up + 72-bar scored replay (fills at next open, 25 bps fee):
the bot filled four seats, rotated on schedule, and stayed inside the
order/weight caps in uptrend, crash and flat scenarios.
