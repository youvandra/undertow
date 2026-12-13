# Undertow

**Was it the market, or the coin?** A lean charting library written from scratch for the Twelve Data hackathon
(full-stack track, 13 Dec 2026). Every chart colours direction; this one shows cause.
No charting dependency, no framework, no build step, **zero npm dependencies** (library, demo and server).

```bash
npm start                 # uses TWELVE_DATA_API_KEY from .env, live Twelve Data feed
FEED=sim npm start        # offline: a clearly labelled simulated market
npm test                  # core tests, in plain Node (no DOM)
```

Open http://localhost:8787 for the demo, and http://localhost:8787/demo/harness.html for the in-browser contract checks.

**Full API reference: [docs/API.md](docs/API.md).** Types: [lib/index.d.ts](lib/index.d.ts).

## Using it

```js
import { createChart } from './lib/chart.js'

const chart = createChart(document.getElementById('chart'), {
  timeframe: '1min',
  loadHistory: ({ timeframe, before, limit }) => fetchBars(timeframe, before, limit) // older pages + timeframe switches
})
chart.setHistory(bars)                 // [{ t, o, h, l, c }], t = period start, Unix seconds UTC
chart.push({ price: 101234.5, t: 1797168300.42 })  // -> 'append' | 'update' | 'insert' | 'late' | 'duplicate' | 'invalid'
chart.merge(backfill)                  // after a reconnect; overlap is harmless
chart.setStatus('reconnecting')        // the chart shows feed state; a stale price is never drawn as live
await chart.setTimeframe('5min')       // keeps the same moment in the middle of the screen
chart.resize()                         // also automatic via ResizeObserver
chart.describe()                       // what is on screen, as plain data
chart.destroy()                        // removes every listener, the frame loop, the timer, the canvases
```

Types for TypeScript hosts: [`lib/index.d.ts`](lib/index.d.ts).

## Architecture

```
lib/core/series.js   data: the only owner of bars, with explicit update rules     no DOM
lib/core/scales.js   coordinate math: index time scale, price scale, ticks        no DOM
lib/core/studies.js  EMA, SMA, Bollinger, RSI (Wilder), move detection            no DOM
lib/core/cause.js    market index, beta/fit, market-vs-own split                  no DOM
lib/core/changes.js  behaviour change points (Bayesian online, Adams & MacKay)    no DOM
lib/core/model.js    chart state + scene builder -> a display list               no DOM
lib/render/canvas.js draws a display list; knows nothing about bars or scales
lib/chart.js         the only DOM file: canvases, input, frame loop, public API
```

The core (`lib/core`) runs unchanged in Node: `npm test` builds full scenes there. The model emits a display list of
six primitives (`rect`, `rects`, `segments`, `polyline`, `area`, `text`). **Porting to Flutter** means porting
`lib/core` line by line (plain classes, arrays and numbers, no JS-specific magic) and writing a ~60-line
`CustomPainter` that plays the same display list. Input in Flutter maps to the same five model calls:
`pan(dx)`, `zoom(factor, x)`, `pointer(x, y)`, `pin(x)`, `scalePrice(f)`.

### Update rules (each is a test)

1. Bars are sorted and unique by `t`. A history bar with an existing `t` replaces ours (the source of truth wins),
   except the live bar keeps the close of a newer tick.
2. A tick goes to bucket `floor(t / step) * step`.
3. A duplicate tick (same time and price) changes nothing and causes no redraw.
4. A late tick inside a bar widens high/low but only moves the close if it is newer than the newest tick in that bar.
   Reordering on the wire can never show a wrong close.
5. A late tick for a bucket we do not have inserts a bar in place; the view shifts by one so nothing jumps.
6. Missing intervals are never invented. `gaps()` reports them, and the chart draws them (see below).

Reconnect contract (demo `feed.js`): on every reconnect, fetch the newest page and `merge` it, then keep pushing
ticks. Rules 1 and 3 make the overlap harmless. Rule 4 makes reordering harmless. Rule 6 keeps what could not be
backfilled visible.

### Rendering

Two stacked canvases: the scene and an overlay (crosshair, legend, feed state). One `requestAnimationFrame`, only
when something changed. Only the visible bars are turned into primitives, and candles are batched (one fill per
colour, one stroke for all wicks), so cost follows the screen, not the history length. Indicators are recomputed
over the loaded series when the data changes: at ~5k bars that is well under a millisecond, so we chose obviously
correct code over incremental state that would have to survive out-of-order ticks.

### Cleanup

Every DOM listener is registered with one `AbortController`; `destroy()` aborts it, disconnects the
`ResizeObserver`, clears the 1 s timer, cancels the pending frame, removes the DOM and zeroes the canvas backing
stores. The harness mounts and destroys 25 charts and checks that no node and no interval is left.

## What we built, and why

Reasoning from how TradingView, Lightweight Charts, Highcharts Stock, ECharts, uPlot, amCharts and D3 behave
(a short comparison, not a user study). What people actually do on a price chart: look at the latest candles, zoom out for context, hover a candle, compare two
moments. Where they hit friction:

- **Gaps are hidden.** Index-based charts (TradingView, Lightweight Charts) place the bar after an outage next to
  the bar before it. You cannot tell a quiet market from a broken feed.
- **Stale data looks live.** When a socket dies, most charts keep the last price line coloured and confident.
- **Measuring needs a tool.** "How much did it move since that candle, and how long did it take?" needs a drawing
  tool, drags, and cleanup.
- **Swings are drawn by hand.** People draw the same zigzag on every chart to read the trend's legs.

So the focused core set is: candles, pan/zoom (wheel, drag, pinch, keyboard), crosshair with OHLC + study values,
six timeframes, EMA, Bollinger, RSI, last-price line with countdown, history paging. Then, beyond standard tools:

1. **Market or the coin itself.** The question people ask after every big candle ("is it just BTC dragging
   everything?") has no answer on TradingView without opening a second chart and doing the maths. Here:
   - the market is the **median** bar return of the other assets (one wild coin cannot be "the market");
   - beta weights recent bars more and is pulled toward 1 when history is short; `fit` says how much it explains;
   - a **blue line** shows where price would be if it had only followed the market, from the left edge or from
     your pin; the **orange gap** between it and the candles is the coin alone;
   - every move gets a label with who made it: `+5.4% SOL alone, 1h 15m`.
   Colour means cause and nothing else: blue = market, orange = this asset. Candles are neutral (hollow up,
   filled down) and there is no red; red pushes people toward expecting further falls. Classic up/down colours
   are one click away for people who want them.
2. **Moves that follow zoom.** The swings a trader would draw by hand, found automatically, with size, duration
   and cause. The minimum size is chosen from what is on screen (the smallest step on a 1.25× ladder that keeps at
   most 7 moves visible), so zoomed in you read the small legs, zoomed out only the big ones, and the chart says
   which size it used ("Moves ≥ 1.2% · follows zoom"). TradingView's ZigZag has one fixed percent that is wrong
   at every other zoom level. The running leg is marked "so far".
3. **Honest data.** Missing intervals are shaded and labelled ("7m no data") instead of bridged. The feed state
   is on the chart; after 10 s without a tick the last price turns grey and says how old it is.
4. **Behaviour changes.** Auto-scaling makes every chart look equally dramatic, so people miss the moment an asset
   started moving differently. A Bayesian online change point detector (Adams & MacKay 2007, Normal-Inverse-Gamma
   on log returns) marks where volatility or direction changed: `wilder ×2.8`, `calmer ×0.6`, with "likely" or
   "possible". It describes what changed, never what comes next. It is the one costly study (~50 ms for 1,500
   bars), so it runs on closed bars once per new bar, never per tick.
5. **Since you last looked.** Come back to an asset and the cause split starts where you left (a "you were here"
   marker), so the first thing you read is what changed while you were away, and whether it was the market.
   Stored per asset in the browser only.
6. **Pin.** Click any candle: the legend shows the change since then, split into market and alone, for wherever
   you hover. One click, no drawing tool, no cleanup.
7. **Replay.** Hide everything after a moment and step through it bar by bar, with the cause split and moves
   recomputed as if it were live. Live ticks keep landing in the real series underneath, so leaving replay never
   loses data (TradingView's bar replay pauses the live chart).
8. **Lines and alerts.** Tap the price axis for an alert, which fires once on the first live tick that crosses it,
   never from history or a replay. Use Line for a horizontal level. Both are prices, so they survive timeframe switches.
9. **Minimap.** A strip under the time axis with every loaded bar and a window over what is on screen, like the
   overview in a map app. Drag it to pan, drag its edges to zoom, tap to jump. Long histories stop being a
   scroll marathon. (Highcharts Stock has a navigator; TradingView has none.)
10. **`describe()`.** The same view as data: range, OHLC, the market/own split, beta and fit, moves with cause,
   gaps, feed state. The demo's side panel is built only from this object, so an AI agent reading the chart gets
   exactly the numbers the person sees.

**Left out on purpose:** free-form drawing tools such as trend lines and fibs (a big surface to make reliable on touch; pin and horizontal lines cover the most common uses), volume (Twelve Data's crypto
stream has none), log scale (next), WebGL (Canvas is fast enough at screen-bounded cost), price prediction or
buy/sell signals (the chart explains what happened; it never says what to do).

## Server hardening

- Every answer carries a Content-Security-Policy (scripts from this site only, no inline scripts, no framing),
  `nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`.
- At most 30 live connections per visitor (`STREAMS_PER_VISITOR`). Behind a proxy, set `TRUST_PROXY=1` so the
  visitor is the forwarded address; IPv6 visitors are counted per /64.
- The API key stays on the server. History requests are capped (5,000 bars) and go through a credit budget.

## Running on a free Twelve Data key

The demo server runs on a free key (8 credits a minute, WebSocket for trial symbols only). What that means here:

- **BTC/USD streams live.** ETH, SOL, XRP and DOGE cannot be streamed on this key, so their price comes from REST
  `/price` every 2 minutes, in one request. The demo shows "every 2 min" next to them; it does not pretend they are live.
- **Each base series is loaded once.** Per symbol, 1min, 5min and 1day are loaded (5,000 bars each) and then kept
  current by the live ticks. 15min, 1h and 4h are built from 5min. After a short warm-up, switching timeframe
  costs no credit. Older pages, when you scroll back, still go to Twelve Data through a cache.
- **What you are looking at goes first.** The chart you opened is served before the market pages and before polling.

With a paid or event key the same code streams all five symbols.

## Data hygiene

Bars live in private class fields inside the chart closure: not on `window`, not in DOM nodes or `data-`
attributes. The public API hands out copies. Honest limit: anything rendered in a browser can be read by the
person running it (devtools, screenshots). What *can* be protected is the API key: it stays on the server, which
holds one upstream WebSocket and fans prices out over Server-Sent Events.

## Testing edge cases live

The demo's **Chaos feed** button makes the server duplicate 10% of ticks, delay 10% by 2.5 s (out of order),
sometimes black out for a while, and drop the connection every 30–50 s. The footer counts what the chart did with
them.
