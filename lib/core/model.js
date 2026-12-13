// ChartModel: all chart state, and the scene builder. Still no DOM.
// The scene is a short display list of five primitives (rects, segments, polyline, text, area),
// so a renderer is ~60 lines in any language: Canvas here, a CustomPainter in Flutter.

import { Series, stepOf } from './series.js'
import { TimeScale, PriceScale, decimalsFor, timeTicks } from './scales.js'
import { ema, bbands, rsi, moves } from './studies.js'

export const THEME = {
  bg: '#0d1017', grid: '#1a1f2b', text: '#8b93a7', textHi: '#e6e9f0', up: '#2bb38a', down: '#e5566b',
  ema: '#f2b84b', bb: '#5b8def', bbFill: 'rgba(91,141,239,0.07)', rsi: '#b48cf2', cross: '#5d6578',
  gap: 'rgba(229,86,107,0.10)', gapText: '#e5566b', moveUp: '#2bb38a', moveDown: '#e5566b', axisBg: '#0d1017',
  font: '11px ui-sans-serif, system-ui, sans-serif', fontBold: '600 11px ui-sans-serif, system-ui, sans-serif'
}

const AXIS_W = 66, AXIS_H = 22

export class ChartModel {
  constructor({ timeframe = '1min', studies = {}, theme = {} } = {}) {
    this.theme = { ...THEME, ...theme }
    this.timeframe = timeframe
    this.series = new Series(stepOf(timeframe))
    this.time = new TimeScale()
    this.price = new PriceScale()
    this.osc = new PriceScale()
    this.studies = { ema: 20, bbands: false, rsi: false, moves: true, gaps: true, ...studies }
    this.width = 0; this.height = 0
    this.hover = null // { x, y }
    this.anchor = null // bar t the person pinned for "change since here"
    this.status = { state: 'idle', lastTickAt: 0, note: '' }
    this.now = () => Date.now()
    this.#calc = null
  }
  #calc

  // ---- data
  setHistory(bars) { this.series.setHistory(bars); this.#calc = null; this.time.toEnd(this.series.length) }
  /** Adds older or backfilled bars; keeps the view on the same bars. Returns bars added in front. */
  merge(bars) {
    const n = this.series.merge(bars)
    if (n) this.time.shift(n)
    this.#calc = null
    return n
  }
  applyTick(price, t) {
    const r = this.series.applyTick(price, t)
    if (r === 'duplicate' || r === 'invalid') return r
    if (r === 'insert') this.time.shift(this.#insertedBeforeRight(t))
    if (r === 'append' && this.time.follow) this.time.right += 1
    this.status.lastTickAt = this.now()
    this.#calc = null
    return r
  }
  #insertedBeforeRight(t) { return this.series.indexAtTime(t) <= this.time.right ? 1 : 0 }

  setTimeframe(tf) { this.timeframe = tf; this.series = new Series(stepOf(tf)); this.#calc = null }
  setSize(w, h) {
    this.width = w; this.height = h
    this.time.width = Math.max(0, w - AXIS_W)
    const plotH = Math.max(0, h - AXIS_H), oscH = this.studies.rsi ? Math.round(plotH * 0.24) : 0
    this.price.top = 8; this.price.height = plotH - oscH - 16
    this.osc.top = plotH - oscH + 6; this.osc.height = Math.max(0, oscH - 12)
  }
  setStudies(s) { Object.assign(this.studies, s); this.#calc = null; this.setSize(this.width, this.height) }

  // ---- interaction (called by the input layer, or by a test harness directly)
  pan(dx) { this.time.pan(dx, this.series.length) }
  zoom(factor, x = this.time.width) { this.time.zoom(factor, Math.min(x, this.time.width), this.series.length) }
  scalePrice(factor) { this.price.auto = false; this.price.zoomK = Math.min(20, Math.max(0.05, this.price.zoomK * factor)) }
  resetPrice() { this.price.auto = true; this.price.zoomK = 1 }
  goLive() { this.time.toEnd(this.series.length) }
  pointer(x, y) { this.hover = x == null ? null : { x, y } }
  pin(x) { const b = this.barAtX(x); this.anchor = b && this.anchor !== b.t ? b.t : null }
  barAtX(x) { const i = Math.round(this.time.indexAt(x)); return this.series.at(Math.max(0, Math.min(this.series.length - 1, i))) }

  // ---- derived data, cached until the series changes
  calc() {
    if (this.#calc) return this.#calc
    const bars = this.series.toArray(), close = bars.map(b => b.c), s = this.studies
    this.#calc = {
      bars,
      ema: s.ema ? ema(close, s.ema) : null,
      bb: s.bbands ? bbands(close, 20, 2) : null,
      rsi: s.rsi ? rsi(close, 14) : null,
      moves: s.moves ? moves(bars) : []
    }
    return this.#calc
  }

  /** What is on screen, as data: for tests, and for AI agents that need to read the same chart a person sees. */
  describe() {
    const c = this.calc(), { from, to } = this.time.visible(c.bars.length), view = c.bars.slice(from, to + 1)
    if (!view.length) return { timeframe: this.timeframe, bars: 0 }
    const hi = Math.max(...view.map(b => b.h)), lo = Math.min(...view.map(b => b.l))
    return {
      timeframe: this.timeframe, from: view[0].t, to: view[view.length - 1].t, bars: view.length,
      open: view[0].o, close: view[view.length - 1].c, high: hi, low: lo,
      changePct: +((view[view.length - 1].c / view[0].o - 1) * 100).toFixed(3),
      gaps: this.series.gaps(from, to).map(g => ({ from: g.from, to: g.to, missing: g.missing })),
      moves: c.moves.filter(m => m.i1 >= from && m.i0 <= to).map(m => ({ from: m.t0, to: m.t1, pct: +m.pct.toFixed(2), open: !!m.open })),
      rsi: c.rsi ? c.rsi[to] : undefined, ema: c.ema ? c.ema[to] : undefined, feed: this.status.state
    }
  }

  // ---- scene
  scene() {
    const T = this.theme, c = this.calc(), bars = c.bars, n = bars.length, ts = this.time, ps = this.price
    const base = [], over = [], W = ts.width, H = this.height - AXIS_H
    base.push({ op: 'rect', x: 0, y: 0, w: this.width, h: this.height, fill: T.bg })
    if (!n) { base.push({ op: 'text', text: this.status.note || 'Loading…', x: W / 2, y: H / 2, fill: T.text, align: 'center', font: T.font }); return { base, over } }

    const { from, to } = ts.visible(n)
    { // the visible range is always fitted; a manual price zoom (zoomK) stretches around it
      let lo = Infinity, hi = -Infinity
      for (let i = from; i <= to; i++) { if (bars[i].l < lo) lo = bars[i].l; if (bars[i].h > hi) hi = bars[i].h }
      if (c.bb) for (let i = from; i <= to; i++) if (c.bb.up[i] != null) { hi = Math.max(hi, c.bb.up[i]); lo = Math.min(lo, c.bb.lo[i]) }
      ps.fit(lo, hi)
    }
    const ticks = ps.ticks(), dec = decimalsFor(ticks.step), fmt = p => p.toFixed(dec)

    // grid + price axis labels
    const grid = []
    for (const v of ticks.values) { const y = Math.round(ps.y(v)) + 0.5; grid.push(0, y, W, y) }
    const tt = timeTicks(this.series, from, to, ts.spacing, this.series.step)
    for (const k of tt) { const x = Math.round(ts.x(k.i)) + 0.5; grid.push(x, 0, x, H) }
    base.push({ op: 'segments', data: grid, stroke: T.grid, width: 1 })

    // honest gaps: missing intervals are shaded and counted, never silently bridged
    if (this.studies.gaps) for (const g of this.series.gaps(from, to)) {
      // the index scale puts the two bars next to each other, so the hole gets a fixed visible band between them
      const xm = (ts.x(g.after) + ts.x(g.after + 1)) / 2, w = Math.max(3, ts.spacing * 0.6)
      base.push({ op: 'rect', x: xm - w / 2, y: 0, w, h: H, fill: T.gap })
      base.push({ op: 'segments', data: [xm, 0, xm, H], stroke: T.gapText, width: 1, dash: [2, 4], alpha: 0.6 })
      base.push({ op: 'text', text: `${dur(g.missing * this.series.step)} no data`, x: xm, y: H - 6, fill: T.gapText, align: 'center', font: T.font, box: T.bg })
    }

    // Bollinger fill + lines
    if (c.bb) {
      const up = [], lo = []
      for (let i = from; i <= to; i++) if (c.bb.up[i] != null) { up.push(ts.x(i), ps.y(c.bb.up[i])); lo.push(ts.x(i), ps.y(c.bb.lo[i])) }
      base.push({ op: 'area', top: up, bottom: lo, fill: T.bbFill })
      base.push({ op: 'polyline', data: up, stroke: T.bb, width: 1 }, { op: 'polyline', data: lo, stroke: T.bb, width: 1 })
    }

    // candles: two batches (up, down), each one rect list + one wick list
    const bw = Math.max(1, Math.floor(ts.spacing * 0.7)), upR = [], dnR = [], upW = [], dnW = []
    for (let i = from; i <= to; i++) {
      const b = bars[i], x = Math.round(ts.x(i)), up = b.c >= b.o
      const yo = ps.y(b.o), yc = ps.y(b.c), top = Math.round(Math.min(yo, yc)), h = Math.max(1, Math.round(Math.abs(yc - yo)))
      ;(up ? upW : dnW).push(x + 0.5, ps.y(b.h), x + 0.5, ps.y(b.l))
      ;(up ? upR : dnR).push(x - (bw >> 1), top, bw, h)
    }
    base.push({ op: 'segments', data: upW, stroke: T.up, width: 1 }, { op: 'segments', data: dnW, stroke: T.down, width: 1 })
    base.push({ op: 'rects', data: upR, fill: T.up }, { op: 'rects', data: dnR, fill: T.down })

    if (c.ema) {
      const pts = []
      for (let i = from; i <= to; i++) if (c.ema[i] != null) pts.push(ts.x(i), ps.y(c.ema[i]))
      base.push({ op: 'polyline', data: pts, stroke: T.ema, width: 1.4 })
    }

    // moves: the swings, labelled with size and duration
    if (c.moves.length) {
      const big = c.moves.filter(m => m.i1 >= from && m.i0 <= to)
      for (const m of big) {
        const x0 = ts.x(m.i0), x1 = ts.x(m.i1), y0 = ps.y(m.p0), y1 = ps.y(m.p1), col = m.up ? T.moveUp : T.moveDown
        base.push({ op: 'polyline', data: [x0, y0, x1, y1], stroke: col, width: 1, dash: [3, 3], alpha: 0.75 })
        const label = `${m.pct > 0 ? '+' : ''}${m.pct.toFixed(2)}% · ${dur((m.t1 - m.t0) + this.series.step)}${m.open ? ' …' : ''}`
        base.push({ op: 'text', text: label, x: x1, y: m.up ? y1 - 8 : y1 + 14, fill: col, align: 'center', font: T.fontBold, box: T.bg })
      }
    }

    // RSI pane
    if (c.rsi && this.osc.height > 10) {
      const o = this.osc; o.min = 0; o.max = 100
      base.push({ op: 'segments', data: [0, o.y(70), W, o.y(70), 0, o.y(30), W, o.y(30), 0, o.top - 6, W, o.top - 6], stroke: T.grid, width: 1 })
      const pts = []
      for (let i = from; i <= to; i++) if (c.rsi[i] != null) pts.push(ts.x(i), o.y(c.rsi[i]))
      base.push({ op: 'polyline', data: pts, stroke: T.rsi, width: 1.2 })
      base.push({ op: 'text', text: 'RSI 14', x: 6, y: o.top + 8, fill: T.text, font: T.font })
    }

    // axes
    base.push({ op: 'rect', x: W, y: 0, w: AXIS_W, h: this.height, fill: T.axisBg }, { op: 'rect', x: 0, y: H, w: W, h: AXIS_H, fill: T.axisBg })
    for (const v of ticks.values) base.push({ op: 'text', text: fmt(v), x: W + 6, y: ps.y(v) + 4, fill: T.text, font: T.font })
    for (const k of tt) base.push({ op: 'text', text: k.day ? dayLabel(k.t) : clock(k.t), x: ts.x(k.i), y: H + 15, fill: k.day ? T.textHi : T.text, align: 'center', font: T.font })

    // last price line, dimmed when the feed is stale so an old price never looks live
    const last = bars[n - 1], stale = this.isStale(), ly = ps.y(last.c), lcol = stale ? T.text : (last.c >= last.o ? T.up : T.down)
    base.push({ op: 'segments', data: [0, ly, W, ly], stroke: lcol, width: 1, dash: [2, 3] })
    base.push({ op: 'rect', x: W, y: ly - 9, w: AXIS_W, h: 18, fill: lcol })
    base.push({ op: 'text', text: fmt(last.c), x: W + 6, y: ly + 4, fill: '#fff', font: T.fontBold })
    const left = last.t + this.series.step - this.now() / 1000
    if (!stale && left > 0 && left <= this.series.step) base.push({ op: 'text', text: countdown(left), x: W + 6, y: ly + 22, fill: T.text, font: T.font })

    // feed state, top right of the plot
    const st = this.status, age = st.lastTickAt ? Math.round((this.now() - st.lastTickAt) / 1000) : null
    const feedText = st.state === 'live' && !stale ? '● live' : st.state === 'reconnecting' ? `● reconnecting${age != null ? ` · last tick ${age}s ago` : ''}` : stale ? `● delayed · last tick ${age}s ago` : `● ${st.state}`
    over.push({ op: 'text', text: feedText + (st.note ? ` · ${st.note}` : ''), x: W - 8, y: W < 640 ? 52 : 16, fill: st.state === 'live' && !stale ? T.up : T.gapText, align: 'right', font: T.font })

    this.#overlay(over, c, fmt, from, to)
    return { base, over }
  }

  isStale() { return this.status.state !== 'live' || (this.status.lastTickAt && this.now() - this.status.lastTickAt > 10_000) }

  #overlay(over, c, fmt, from, to) {
    const T = this.theme, ts = this.time, ps = this.price, bars = c.bars, W = ts.width, H = this.height - AXIS_H
    const legendAt = (i) => {
      const b = bars[i]; if (!b) return
      const ch = (b.c / b.o - 1) * 100
      let s = `O ${fmt(b.o)}  H ${fmt(b.h)}  L ${fmt(b.l)}  C ${fmt(b.c)}  ${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%`
      if (c.ema?.[i] != null) s += `   EMA ${this.studies.ema} ${fmt(c.ema[i])}`
      if (c.rsi?.[i] != null) s += `   RSI ${c.rsi[i].toFixed(1)}`
      over.push({ op: 'text', text: s, x: 8, y: 16, fill: T.textHi, font: T.font })
      // anchor: change from the pinned bar to this one, and how long it took
      if (this.anchor != null) {
        const ai = this.series.search(this.anchor)
        if (ai >= 0) {
          const a = bars[ai], pct = (b.c / a.c - 1) * 100, ax = ts.x(ai)
          over.push({ op: 'segments', data: [ax, 0, ax, H], stroke: T.ema, width: 1, dash: [4, 4] })
          over.push({ op: 'text', text: `since pin: ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · ${dur(Math.abs(b.t - a.t))} · ${Math.abs(i - ai)} bars`, x: 8, y: 34, fill: T.ema, font: T.fontBold })
        }
      }
    }
    if (!this.hover || this.hover.x > W || this.hover.y > H) { legendAt(bars.length - 1); return }
    const i = Math.max(from, Math.min(to, Math.round(ts.indexAt(this.hover.x)))), x = ts.x(i), y = this.hover.y
    over.push({ op: 'segments', data: [x, 0, x, H, 0, y, W, y], stroke: T.cross, width: 1, dash: [4, 4] })
    if (y >= ps.top && y <= ps.top + ps.height) {
      over.push({ op: 'rect', x: W, y: y - 9, w: AXIS_W, h: 18, fill: '#2a3040' })
      over.push({ op: 'text', text: fmt(ps.priceAt(y)), x: W + 6, y: y + 4, fill: T.textHi, font: T.font })
    }
    const b = bars[i]
    if (b) {
      const label = `${dayLabel(b.t)} ${clock(b.t)}`
      over.push({ op: 'rect', x: x - 52, y: H, w: 104, h: AXIS_H, fill: '#2a3040' })
      over.push({ op: 'text', text: label, x, y: H + 15, fill: T.textHi, align: 'center', font: T.font })
    }
    legendAt(i)
  }
}

const pad = n => String(n).padStart(2, '0')
const clock = t => { const d = new Date(t * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
const dayLabel = t => { const d = new Date(t * 1000); return `${d.getDate()} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[d.getMonth()]}` }
export function dur(s) {
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return m ? `${h}h ${m}m` : `${h}h` }
  const d = Math.floor(s / 86400), h = Math.round((s % 86400) / 3600); return h ? `${d}d ${h}h` : `${d}d`
}
const countdown = s => s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s % 3600 / 60))}:${pad(Math.floor(s % 60))}` : `${pad(Math.floor(s / 60))}:${pad(Math.floor(s % 60))}`
