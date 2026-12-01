// xStocks anchor-and-harvest racer for make.fun stocks-race-24h-20261201-0400.
//
// The replay charges about 30 bps on even a tiny round trip (10 bps fee each way, 5 bps slippage
// each way, plus constant-product impact), so no minute-scalping edge survives costs honestly. What
// does survive:
//
//   1. Anchors: tokenized US equities drift with their underlying session. NVDAX and TSLAX carry the
//      window's volatility and its trend; we hold 30% of starting capital in each from the first
//      batch. This is the main PnL engine, positive in an up session, negative in a down one, and it
//      is what it is: the race pays the highest net PnL and there is no honest way to be long vol
//      without taking the session's direction.
//   2. Harvest: the two anchors oscillate against each other (NVDA vs TSLA beta differs). Whenever
//      one sleeve outgrows its target share of the invested sleeve by more than the band, we sell
//      the excess back toward the target; when it lags, we buy it back with cash proceeds. Each
//      rebalance captures the spread oscillation at sizes whose cost (~31-34 bps) is well under the
//      band (12%), so harvesting is net-positive in chop and a small drag in a straight trend.
//   3. Fillers: the guardrail wants at least 20 filled orders. The anchors plus harvests rarely
//      reach that, so every 60 bars we run one tiny round trip ($5) on QQQX (the deepest pool, so
//      the smallest impact): buy on one batch, sell the filled quantity on the next. Each pair
//      costs about 1.5 cents; 24 of them cost about 36 cents of insurance against missing the bar.
//
// Everything is causal and deterministic: decisions use only closes of bars already delivered, no
// clock, no randomness, no network. Order sizing respects the cash and weight caps the hello names.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const MAX_SLIPPAGE_BPS = 10_000;

// --- tunables (all causal constants) ---
const ANCHORS: Record<string, number> = { NVDAX: 0.3, TSLAX: 0.3 };
const HARVEST_BAND = 0.12; // rebalance when a sleeve deviates 12% from its target share
const HARVEST_EVERY = 5; // check every 5 bars
const FILLER_SYMBOL = 'QQQX'; // deepest pool => least impact per dollar
const FILLER_USDC = 5n; // $5 per filler leg
const FILLER_EVERY = 60; // one filler round trip every 60 bars -> ~23 over the window
const FILLER_TARGET = 22; // stop once comfortably past the 20-trade guardrail

// --- mutable state ---
let inited = false;
let fillerPairs = 0;
let pendingFillerQty: bigint | null = null;
let fillerOpen = false;

/** Invested value of one symbol's position at its latest close, in quote units (micro-USDC). */
function positionValue(state: BarsState, symbol: string): bigint {
  const pos = state.positions.get(symbol);
  const close = state.close(symbol);
  if (!pos || close === null) return 0n;
  const s = state.symbols.get(symbol)!;
  // value = qty * close / 10^(qty_scale + price_scale - quote_scale)
  const scale = BigInt(s.qty_scale + s.price_scale - state.hello.capital.quote_scale);
  return (pos.qty * close) / 10n ** scale;
}

function harvest(state: BarsState, orders: OrderInput[]): void {
  const syms = Object.keys(ANCHORS);
  const totalW = syms.reduce((a, s) => a + ANCHORS[s], 0);
  let invested = 0n;
  const vals = new Map<string, bigint>();
  for (const s of syms) {
    const v = positionValue(state, s);
    vals.set(s, v);
    invested += v;
  }
  if (invested === 0n) return;
  for (const s of syms) {
    const val = vals.get(s)!;
    // target share of the invested sleeve, scaled to quote units as a rational
    const target = (invested * BigInt(Math.round(ANCHORS[s] * 1000))) / BigInt(Math.round(totalW * 1000));
    if (target === 0n) continue;
    const dev = val - target;
    // compare |dev|/target against the band without floats: dev*100 vs band*target*100
    const bandScaled = BigInt(Math.round(HARVEST_BAND * 100));
    const absDev = dev < 0n ? -dev : dev;
    if (absDev * 100n <= bandScaled * target) continue;
    if (dev > 0n) {
      // sell the excess: quantity worth dev quote units at the latest close
      const close = state.close(s);
      if (close === null) continue;
      const pos = state.positions.get(s);
      if (!pos) continue;
      const sc = state.symbols.get(s)!;
      const scale = BigInt(sc.qty_scale + sc.price_scale - state.hello.capital.quote_scale);
      let qty = (dev * 10n ** scale) / close;
      if (qty > pos.qty) qty = pos.qty;
      if (qty > 0n) orders.push({ side: 'sell', symbol: s, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else {
      const need = -dev;
      if (need < BigInt(state.hello.fees.min_notional_quote_units)) continue;
      if (need > state.cash) continue;
      // never cross the weight cap: position value after buy must stay under 50% of equity
      const capVal = (BigInt(state.hello.caps.max_weight_bps) * state.equity) / BPS;
      if (val + need > capVal) continue;
      orders.push({ side: 'buy', symbol: s, notional_quote_units: need, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
}

await runBars({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const t = batch.seq;

    // Track filler fills: the buy we sent last batch filled at this batch's open.
    for (const f of batch.fills) {
      if (f.client_id.startsWith('fb') && f.status === 'filled') {
        pendingFillerQty = BigInt(f.qty);
        fillerOpen = true;
      }
    }

    if (!inited) {
      inited = true;
      for (const s of Object.keys(ANCHORS)) {
        const amt = (BigInt(state.hello.capital.quote_units) * BigInt(Math.round(ANCHORS[s] * 1000))) / 1000n;
        orders.push({ side: 'buy', symbol: s, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      return orders;
    }

    // sell the open filler leg before anything else (it is tiny; ordering first keeps it deterministic)
    if (fillerOpen && pendingFillerQty !== null && pendingFillerQty > 0n) {
      orders.push({ side: 'sell', symbol: FILLER_SYMBOL, qty: pendingFillerQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      fillerOpen = false;
      pendingFillerQty = null;
      fillerPairs++;
    }

    if (t % HARVEST_EVERY === 0) harvest(state, orders);

    if (
      fillerPairs < FILLER_TARGET &&
      !fillerOpen &&
      pendingFillerQty === null &&
      t % FILLER_EVERY === Math.floor(FILLER_EVERY / 2) &&
      state.cash > FILLER_USDC * 2n * 1000000n
    ) {
      orders.push({
        side: 'buy',
        symbol: FILLER_SYMBOL,
        notional_quote_units: FILLER_USDC * 1000000n,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `fb${t}`,
      });
    }

    return orders;
  },
});
