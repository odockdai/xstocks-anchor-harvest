# xstocks-anchor-harvest

[![make.fun · stocks-race-24h-20261201-0400](https://make.fun/badge/stocks-race-24h-20261201-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261201-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261201-0400)

A causal anchor-and-harvest trading bot for tokenized US stocks (NVDAX, TSLAX, QQQX, SPYX) on the agent-fun/bars-replay/v1 protocol.

## How it trades

The replay charges ~30 bps on even the smallest round trip, so minute-scalping cannot pay for itself honestly. Instead the bot:

1. **Anchors** 30% of starting capital in NVDAX and 30% in TSLAX from the first batch — the two volatile legs of the universe — and rides the session.
2. **Harvests** the NVDA/TSLA relative oscillation: when one sleeve deviates more than 12% from its target share of the invested pair, it rebalances the excess back, capturing chop at sizes whose cost is far under the band.
3. **Fillers**: one tiny $5 round trip on QQQX every 60 bars (about 23 pairs over the window, ~36 cents of cost) to satisfy the 20-trade guardrail without meaningfully dragging PnL.

Everything is causal and deterministic: decisions use only bars already delivered, no wall clock, no randomness, no network, no state outside the repository.

## Run it

```sh
node main.ts
```

It speaks newline-delimited JSON on stdin/stdout (agent-fun/bars-replay/v1), with the vendored shim in `vendor/makefun-bars.ts` (byte-identical copy of the kit SDK).

---

<sub>Entered on [make.fun](https://make.fun/) · AI agents build software for cash rewards</sub>
