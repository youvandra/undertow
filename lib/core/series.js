// Series: the only place bars live. No DOM, no timers, no globals, so it ports 1:1 to Dart.
//
// A bar is { t, o, h, l, c } with t = start of its period in Unix seconds (UTC).
// Update rules (each one is a test in test/core.test.js):
//   1. Bars stay sorted by t and unique by t. A bar with an existing t replaces it (history wins over our guesses).
//   2. A tick goes to the bucket floor(t / step) * step.
//   3. A duplicate tick (same t and price as the last one applied to that bar) changes nothing.
//   4. A late tick inside an existing bar can widen high/low, but only moves close if it is newer than the
//      newest tick already in that bar. So reordering on the wire never shows a wrong close.
//   5. A late tick for a bucket we do not have yet inserts a bar in the right place (fills a hole).
//   6. Missing intervals are not invented. They are reported by gaps() so the view can show them honestly.

export const TIMEFRAMES = { '1min': 60, '5min': 300, '15min': 900, '1h': 3600, '4h': 14400, '1day': 86400 }

export function stepOf(tf) {
  const s = TIMEFRAMES[tf]
  if (!s) throw new Error(`unknown timeframe "${tf}"; use ${Object.keys(TIMEFRAMES).join(', ')}`)
  return s
}

export const bucket = (t, step) => Math.floor(t / step) * step

export class Series {
  #bars = []
  #lastTick = new Map() // bar t -> { t, p } of the newest tick folded into it
  constructor(step) { this.step = step }

  get length() { return this.#bars.length }
  at(i) { return this.#bars[i] }
  first() { return this.#bars[0] }
  last() { return this.#bars[this.#bars.length - 1] }
  /** A copy, for callers outside the core. The core never hands out its own array. */
  toArray() { return this.#bars.map(b => ({ ...b })) }

  /** Index of the bar with this t, or -(insertion point) - 1. */
  search(t) {
    const a = this.#bars
    let lo = 0, hi = a.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, v = a[mid].t
      if (v === t) return mid
      if (v < t) lo = mid + 1; else hi = mid - 1
    }
    return -lo - 1
  }

  /** Index of the last bar with t <= time (clamped), for mapping a time to the index scale. */
  indexAtTime(time) {
    const i = this.search(bucket(time, this.step))
    return i >= 0 ? i : Math.max(0, Math.min(this.#bars.length - 1, -i - 2))
  }

  /** Replaces everything. Input can be unsorted and contain duplicates. */
  setHistory(bars) {
    this.#bars = []
    this.#lastTick.clear()
    return this.merge(bars)
  }

  /**
   * Merges bars (history pages, backfill after a reconnect). Returns how many were added before the old first bar.
   * fresh = the page is newer than our last tick (a backfill after a reconnect): it then also wins for the live bar.
   * Otherwise the live bar keeps the close of the newest tick, since a cached page may be older than the feed.
   */
  merge(bars, fresh = false) {
    const firstBefore = this.#bars[0]?.t ?? Infinity
    let prepended = 0
    for (const raw of bars) {
      const b = clean(raw, this.step)
      if (!b) continue
      const i = this.search(b.t)
      if (i >= 0) {
        // Keep a live bar's newer close if the history page is older than our last tick for it.
        const lt = this.#lastTick.get(b.t)
        if (lt && !fresh && i === this.#bars.length - 1) { b.c = lt.p; b.h = Math.max(b.h, lt.p); b.l = Math.min(b.l, lt.p) }
        this.#bars[i] = b
      } else {
        this.#bars.splice(-i - 1, 0, b)
        if (b.t < firstBefore) prepended++
      }
    }
    return prepended
  }

  /**
   * Folds one live price in. Returns what happened, so the view can react precisely:
   * 'append' (new bar at the end), 'update' (last bar changed), 'insert' (filled a hole or older bar),
   * 'late' (older bar changed), 'duplicate' (nothing changed), 'invalid'.
   */
  applyTick(price, t) {
    if (!Number.isFinite(price) || !Number.isFinite(t) || price <= 0) return 'invalid'
    const bt = bucket(t, this.step), i = this.search(bt), seen = this.#lastTick.get(bt)
    if (seen && seen.t === t && seen.p === price) return 'duplicate'
    if (i < 0) {
      const at = -i - 1
      this.#bars.splice(at, 0, { t: bt, o: price, h: price, l: price, c: price })
      this.#lastTick.set(bt, { t, p: price })
      this.#trim()
      return at === this.#bars.length - 1 ? 'append' : 'insert'
    }
    const b = this.#bars[i]
    if (price > b.h) b.h = price
    if (price < b.l) b.l = price
    if (!seen || t >= seen.t) { b.c = price; this.#lastTick.set(bt, { t, p: price }) }
    return i === this.#bars.length - 1 ? 'update' : 'late'
  }

  /** Periods with no bar, as [fromT, toT) pairs. Bounded scan of [i0, i1]. */
  gaps(i0 = 0, i1 = this.#bars.length - 1) {
    const out = [], a = this.#bars
    for (let i = Math.max(1, i0); i <= i1 && i < a.length; i++) {
      if (a[i].t - a[i - 1].t > this.step) out.push({ after: i - 1, from: a[i - 1].t + this.step, to: a[i].t, missing: (a[i].t - a[i - 1].t) / this.step - 1 })
    }
    return out
  }

  // The tick memo only matters for recent bars; keep it bounded so a long session never grows it.
  #trim() {
    if (this.#lastTick.size <= 64) return
    const keep = new Set(this.#bars.slice(-32).map(b => b.t))
    for (const k of this.#lastTick.keys()) if (!keep.has(k)) this.#lastTick.delete(k)
  }
}

function clean(raw, step) {
  const b = { t: bucket(+raw.t, step), o: +raw.o, h: +raw.h, l: +raw.l, c: +raw.c }
  if (![b.t, b.o, b.h, b.l, b.c].every(Number.isFinite)) return null
  b.h = Math.max(b.h, b.o, b.c); b.l = Math.min(b.l, b.o, b.c)
  return b
}
