# Undertow API

Undertow is a charting library written in plain ES modules, with no runtime dependencies and no build step.
Types for TypeScript hosts are in [`lib/index.d.ts`](../lib/index.d.ts).

- [Install](#install)
- [createChart](#createchart)
- [Data](#data)
- [Live updates](#live-updates)
- [View](#view)
- [Layers](#layers)
- [Market vs the asset itself](#market-vs-the-asset-itself)
- [Lines and alerts](#lines-and-alerts)
- [Replay](#replay)
- [Reading the chart: describe()](#reading-the-chart-describe)
- [Events](#events)
- [Cleanup](#cleanup)
- [Input](#input)
- [Headless use (no DOM)](#headless-use-no-dom)
- [Data shapes](#data-shapes)

## Install

Copy `lib/` into your project, or serve it, then import it:

```js
import { createChart } from './lib/chart.js'
```

It works the same from vanilla JS, from TypeScript (`index.d.ts`), and inside an iframe or WebView.

## createChart

```js
const chart = createChart(container, {
  symbol: 'BTC/USD',            // used in labels ("BTC alone")
  title: 'Bitcoin / US Dollar', // first legend line
  timeframe: '5min',            // '1min' | '5min' | '15min' | '1h' | '4h' | '1day'
  studies: { moves: true, market: true, changes: true, ema: 20 },
  theme: DARK,                  // or THEME (light, the default), or any partial override
  colors: 'cause',              // 'cause' = neutral candles, blue market, orange own; 'direction' = classic up/down
  loadHistory: async ({ timeframe, before, limit }) => bars // optional, see below
})
```

`container` is any element that has a size. The chart fills it and follows its size through a ResizeObserver.

`loadHistory` is called in two cases:
- when the user scrolls near the oldest loaded bar, with `before` set to that bar's time;
- when the timeframe changes, with no `before`.

It returns bars oldest first. Return an empty array when there is nothing older.

## Data

| Call | What it does |
|---|---|
| `chart.setHistory(bars)` | Replaces everything and shows the latest bars. |
| `chart.merge(bars, { fresh? })` | Adds a page, older or overlapping. The view does not jump. By default the live bar keeps the close of the newest tick, since a cached page can be older than the feed. Pass `{ fresh: true }` for a backfill after a reconnect, so the page also corrects the live bar. |
| `await chart.setTimeframe(tf)` | Switches timeframe and keeps the time in the middle of the screen in the middle. Loads up to 3 pages through `loadHistory` until that time is covered. |
| `chart.timeframe` | The current timeframe (read only). |

## Live updates

```js
const result = chart.push({ price: 101234.5, t: 1797168300.42 }) // t in Unix seconds, fractions allowed
```

`push` returns what happened to the tick. Each rule has its own test in `test/core.test.js`.

| Result | When |
|---|---|
| `'append'` | The tick starts a new bar. If the user is looking at the live edge, the view follows. |
| `'update'` | Same bar as the last one. High and low widen, and close moves only if the tick is newer than the last tick applied. |
| `'insert'` | A late tick for a bar that was missing. The bar is inserted in its place and the view does not jump. |
| `'late'` | An older tick for a bar that exists. High and low may widen, but close is left alone. |
| `'duplicate'` | Same time and price as a tick already applied. Nothing changes. |
| `'invalid'` | Not a finite price or time. Nothing changes. |

Holes the feed never fills stay visible as hatched gaps labelled "7m no data". The library never invents bars.

Feed status is shown on the chart; the host tells the chart what state the feed is in:

```js
chart.setStatus('live' | 'connecting' | 'reconnecting' | 'offline', note?)
```

When no tick has arrived for a while, the last price line turns grey and shows its age, so a frozen feed never looks live.

## View

| Call | What it does |
|---|---|
| `chart.zoom(factor)` | Zooms around the middle. `>1` zooms in. |
| `chart.pan(px)` | Moves the view by a number of pixels. |
| `chart.goLive()` | Jumps back to the latest bar and follows it. |
| `await chart.showRange(seconds)` | Shows the last N seconds (3600 for 1H, 86400 for 1D). Picks the finest timeframe that still gives readable candles. |
| `chart.resize(w?, h?)` | Usually not needed, because the ResizeObserver does it. |

## Layers

```js
chart.setStudies({ ema: 20, bbands: true, rsi: true, moves: true, market: true, changes: true, gaps: true, navigator: true })
```

| Key | Default | What it draws |
|---|---|---|
| `market` | on | Blue line: where the price would be if it had only followed the market. Orange fill: the gap, which is the asset on its own. |
| `moves` | on | The swings on screen, each labelled with its size, its duration and who made it, for example `+5.4% SOL alone, 1h 15m`. Moves follow zoom: the minimum size grows as you zoom out, and the chart shows that size. |
| `changes` | on | Markers where the asset became calmer or wilder (Bayesian online change point detection), each marked `likely` or `possible`. |
| `gaps` | on | Hatched bands over missing intervals. |
| `navigator` | on | Minimap under the time axis: every loaded bar in one strip, with a window over what is on screen. Drag the window to pan, drag its edges to zoom, tap the strip to jump. Hidden when the chart is under 320 px tall. |
| `ema` | 0 | Exponential moving average of the given period. 0 turns it off. |
| `bbands` | off | Bollinger Bands 20, 2. |
| `rsi` | off | RSI 14 in its own pane. |

`chart.setColors('direction')` switches to classic up/down candle colours. `chart.setTheme(DARK)` switches to the dark palette.

## Market vs the asset itself

```js
import { marketIndex } from './lib/chart.js'
chart.setReference(marketIndex([ethBars, solBars, xrpBars, dogeBars]))
```

- `marketIndex` builds one "market" series: the median bar-by-bar move of several assets.
- With a reference set, the chart estimates how strongly the asset moves with the market (beta, weighted toward recent bars). Every move and every "since" figure is then split into a market part and an own part.
- With no reference, the market layer and the split are skipped, and everything else works.

**Since…** The legend and `describe().since` measure from:
1. the bar the user pinned (click a candle; click it again to clear), or
2. the time the user last looked, if you set it, or
3. the left edge of the screen.

To set the last look:

```js
chart.setSeen(unixSeconds) // e.g. read from localStorage when the page opens
```

## Lines and alerts

```js
const id = chart.addLine(48000, 'alert') // or 'line' (default)
chart.removeLine(id)
chart.lines                              // [{ id, price, kind: 'line' | 'alert', fired }]
chart.setTool('line')                    // the next tap on the plot places a line; setTool(null) to cancel
chart.on('alert', a => {})               // { id, price, direction: 'up' | 'down', at }
chart.on('lines', lines => {})           // after any add or remove
```

- Tapping the price axis adds an alert at that price. Tapping an existing alert there removes it.
- An alert fires once, on the first live tick that crosses it. It never fires from history or during a replay.
- Lines and alerts are prices, so they stay when you change timeframe.
- `describe().lines` includes them. The demo saves them per asset in localStorage.

## Replay

```js
chart.replay.start(t?)   // hide everything after t (default: the bar in the middle of the screen)
chart.replay.step(n = 1) // reveal n bars; returns false once caught up
chart.replay.play(4)     // 4 bars a second
chart.replay.pause()
chart.replay.stop()      // back to live; nothing is lost
chart.replay.active      // true while replaying
chart.replay.playing     // true while play() runs
```

While a replay runs, live ticks keep landing in the real series underneath, so `stop()` returns to an up-to-date chart. Switching timeframe stops the replay.

## Reading the chart: describe()

`chart.describe()` returns what is on screen as plain data. This is the same object an AI agent or a screen reader would get. The demo's side panel is built only from it.

```js
{
  symbol: 'SOL/USD', timeframe: '5min', from: 1797150000, to: 1797169800, bars: 67,
  open: 258.1, close: 266.4, high: 274.2, low: 259.8, changePct: 3.21,
  since: { t: 1797169200, kind: 'seen', pinned: false, total: -0.29, market: -0.14, own: -0.15, cause: 'both' },
  market: { beta: 1.09, fit: 0.72, samples: 999, definition: 'median move of the other assets' },
  moveSizePct: 1.16,
  moves: [{ from, to, pct: 5.45, market: 0.6, own: 4.85, cause: 'own', open: false }],
  changes: [{ t, sure: 'likely', probability: 0.83, what: 'volatility 2.8× higher' }],
  gaps: [{ from, to, missing: 7 }],
  rsi: 54.2, ema: 266.1,
  feed: 'live', lastTickAgeS: 1
}
```

## Events

```js
const off = chart.on('view', d => {})      // after the user or the API moves the view; d = describe(). For live data, poll describe() (cheap: cached)
chart.on('crosshair', bar => {})            // bar under the mouse, or undefined
chart.on('pin', t => {})                    // pinned bar time, or null
chart.on('replay', active => {})
chart.on('alert', a => {})                  // a price alert was crossed
chart.on('lines', lines => {})              // lines or alerts changed
chart.on('tool', tool => {})                // 'line' or null
chart.on('error', e => {})                  // loadHistory failures and the like
off()                                       // every on() returns its unsubscribe
```

## Cleanup

```js
chart.destroy()
```

`destroy()` removes everything the chart created:
- every DOM listener, through a single AbortController;
- the ResizeObserver;
- the 1-second ticker and any replay timer;
- the pending animation frame;
- the canvases;
- every event subscriber.

It is safe to call twice, and `chart.destroyed` reports it. `demo/harness.html` mounts and destroys the chart 25 times and checks that no DOM nodes or intervals are left.

## Input

| Gesture | Action |
|---|---|
| Drag, or one finger | Pan |
| Wheel, pinch | Zoom around the pointer |
| `+` / `−`, `↑` / `↓` | Zoom |
| Drag on the price axis | Stretch the price scale. Double-click the axis to reset it. |
| Double-click the plot, `End`, `Home` | Back to live |
| Click a candle | Pin it, so "since" counts from there. Click again to clear. |
| Tap the price axis | Add an alert at that price, or remove the one there |
| Minimap: drag the window, drag an edge, tap | Pan, zoom, jump |
| `←` / `→` | Pan |
| `Esc` | Clear the pin |

The chart root is focusable and has an accessible label.

## Headless use (no DOM)

The engine under `lib/core/` never touches the DOM, so it runs in Node, a worker or a test, and is the part you would port to Dart for Flutter.

```js
import { ChartModel } from './lib/core/model.js'
const m = new ChartModel({ symbol: 'BTC/USD', timeframe: '1min' })
m.setSize(800, 400)
m.setHistory(bars)
m.applyTick(101000, t)
const { base, over } = m.scene() // display list: rect, rects, segments, polyline, area, text
```

`lib/render/canvas.js` is under 60 lines that play that display list onto a Canvas 2D context. A Flutter port would replace only this file, with a `CustomPainter`.

| File | Contents |
|---|---|
| `core/series.js` | Bar storage and the tick rules. |
| `core/scales.js` | Time ↔ x and price ↔ y, ticks, zoom and pan. |
| `core/studies.js` | EMA, SMA, Bollinger, RSI, moves (zigzag). |
| `core/cause.js` | Market index, beta, the market/own split. |
| `core/changes.js` | Change point detection. |
| `core/model.js` | Chart state, `describe()`, `scene()`. |

## Data shapes

```ts
Bar  = { t, o, h, l, c } // t = start of the period, Unix seconds UTC
Tick = { price, t }      // t = trade time, Unix seconds
```

Bars are kept sorted and unique by `t`. Every getter (`toArray`, `describe`) returns copies, so nothing outside the chart holds a live reference to its data.
