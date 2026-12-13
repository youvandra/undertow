// ChartModel: all chart state, and the scene builder. Still no DOM.
// The scene is a short display list of six primitives (rect, rects, segments, polyline, area, text),
// so a renderer is ~60 lines in any language: Canvas here, a CustomPainter in Flutter.

import { Series, stepOf } from './series.js'
import { TimeScale, PriceScale, decimalsFor, timeTicks } from './scales.js'
import { ema, bbands, rsi, moves, typicalRange } from './studies.js'
import { align, sensitivity, split, marketPath } from './cause.js'
import { changePoints } from './changes.js'

// Colour carries meaning, not direction: blue = the whole market, orange = this asset alone. Nothing else uses them.
// Candles are neutral (hollow up, filled down). No red: red makes people expect further falls.
export const THEME = {
  bg: '#FFFFFF', grid: '#E9EEEB', axis: '#FFFFFF', text: '#5A6862', textHi: '#0E1B17', line: '#CFD8D3',
  candle: '#4A5A53', market: '#2B76A6', own: '#D25A00', ownFill: 'rgba(210,90,0,0.13)', neutral: '#8A9791',
  up: '#25805A', down: '#B8452F', ema: '#7650D8', bb: '#5E7A1F', bbFill: 'rgba(94,122,31,0.06)', rsi: '#B23A86',
  cross: '#8A9791', tag: '#0E1B17', tagText: '#FFFFFF', gap: 'rgba(14,27,23,0.045)', warn: '#6B4A00', warnBg: '#FBEFCF',
  font: '12px "Instrument Sans", system-ui, sans-serif', fontBold: '600 12px "Instrument Sans", system-ui, sans-serif',
  fontTitle: '600 15px "Instrument Sans", system-ui, sans-serif'
}
export const DARK = {
  bg: '#0E1715', grid: '#17221F', axis: '#0E1715', text: '#7D8C85', textHi: '#E8EFEB', line: '#24312D',
  candle: '#9AAAA3', market: '#4C9BCB', own: '#E8762D', ownFill: 'rgba(232,118,45,0.16)', neutral: '#6C7A74',
  up: '#3FA57A', down: '#D9694F', ema: '#9A7BF0', bb: '#8AA63A', bbFill: 'rgba(138,166,58,0.07)', rsi: '#D2609F',
  cross: '#6C7A74', tag: '#E8EFEB', tagText: '#0E1715', gap: 'rgba(232,239,235,0.05)', warn: '#F3D58A', warnBg: '#33290F'
}

const AXIS_W = 70, AXIS_H = 24, NAV_H = 46

export class ChartModel {
  constructor({ timeframe = '1min', studies = {}, theme = {}, symbol = '', title = '', colors = 'cause' } = {}) {
    this.title = title // e.g. 'Bitcoin / US Dollar'; drawn as the first legend line
    this.theme = { ...THEME, ...theme }
    this.symbol = symbol
    this.colors = colors // 'cause' (default) or 'direction' (classic green/red candles), one click away
    this.timeframe = timeframe
    this.series = new Series(stepOf(timeframe))
    this.reference = [] // market index bars for the same timeframe
    this.time = new TimeScale()
    this.price = new PriceScale()
    this.osc = new PriceScale()
    this.studies = { ema: 0, bbands: false, rsi: false, moves: true, gaps: true, market: true, changes: true, navigator: true, ...studies }
    this.width = 0; this.height = 0
    this.hover = null // { x, y }
    this.lines = [] // horizontal lines and price alerts: { id, price, kind: 'line' | 'alert', fired }
    this.fired = [] // alerts crossed since the host last asked
    this.lineSeq = 0
    this.anchor = null // bar t the person pinned: "change since here", and where the market path starts
    this.live = null // the real series while a replay shows a truncated copy
    this.seen = null // unix s the person last looked at this asset; the path starts there when no pin is set
    this.status = { state: 'idle', lastTickAt: 0, note: '' }
    this.now = () => Date.now()
    this.#calc = null
  }
  #calc
  #cp = { key: '', points: [] }

  /** Change points on closed bars only, recomputed once per new bar (it is the one costly study). */
  changes() {
    if (!this.studies.changes) return []
    const n = this.series.length, last = this.series.at(n - 2)
    const key = `${this.timeframe}:${n}:${last?.t}:${this.series.first()?.t}`
    if (this.#cp.key !== key) {
      const all = this.series.toArray().slice(0, -1), off = Math.max(0, all.length - 1500)
      this.#cp = { key, points: changePoints(all.slice(off)).map(p => ({ ...p, i: p.i + off })) }
    }
    return this.#cp.points
  }

  // ---- data
  setHistory(bars) { this.live = null; this.series.setHistory(bars); this.#calc = null; this.time.toEnd(this.series.length) }
  /** Adds older or backfilled bars; keeps the view on the same bars. Returns bars added in front. */
  merge(bars, fresh = false) {
    if (this.live) { this.live.merge(bars, fresh); return 0 }
    const n = this.series.merge(bars, fresh)
    if (n) this.time.shift(n)
    this.#calc = null
    return n
  }
  applyTick(price, t) {
    if (this.live) { // replaying: live data keeps flowing into the real series, the view stays in the past
      const r = this.live.applyTick(price, t)
      if (r !== 'duplicate' && r !== 'invalid') this.status.lastTickAt = this.now()
      return r
    }
    const prev = this.series.last()?.c
    const r = this.series.applyTick(price, t)
    if (r === 'duplicate' || r === 'invalid') return r
    if (r === 'append' || r === 'update') this.#checkAlerts(prev, this.series.last().c)
    if (r === 'insert' && this.series.indexAtTime(t) <= this.time.right) this.time.shift(1)
    if (r === 'append' && this.time.follow) this.time.right += 1
    this.status.lastTickAt = this.now()
    this.#calc = null
    return r
  }

  // ---- replay: a truncated copy is shown; the real series keeps receiving live data underneath
  get replaying() { return !!this.live }
  replayStart(t) {
    if (this.live) this.replayStop()
    if (!this.series.length) return
    this.live = this.series
    const s = new Series(this.live.step); s.setHistory(this.live.toArray().filter(b => b.t <= t))
    this.series = s; this.#calc = null; this.time.toEnd(s.length)
  }
  /** Reveals the next n bars. Returns false once the replay has caught up with live. */
  replayStep(n = 1) {
    if (!this.live) return false
    const last = this.series.last()?.t ?? -Infinity, i = this.live.search(last), from = i >= 0 ? i + 1 : -i - 1, add = []
    for (let k = from; k < from + n && k < this.live.length; k++) add.push(this.live.at(k))
    if (!add.length) return false
    this.series.merge(add)
    if (this.time.follow) this.time.right += add.length
    this.#calc = null
    return this.series.length < this.live.length
  }
  replayStop() { if (!this.live) return; this.series = this.live; this.live = null; this.#calc = null; this.goLive() }

  /** The market for this asset, as index bars on the same timeframe (see cause.js marketIndex). */
  setReference(bars) { this.reference = bars ?? []; this.#calc = null }

  setTimeframe(tf) { this.live = null; this.timeframe = tf; this.series = new Series(stepOf(tf)); this.reference = []; this.anchor = null; this.#calc = null }
  /** Height of the minimap strip under the time axis (0 when off or too small to be useful). */
  get navH() { return this.studies.navigator && this.height >= 320 ? NAV_H : 0 }
  /** Bottom of the plot (top of the time axis). */
  get plotBottom() { return this.height - AXIS_H - this.navH }

  setSize(w, h) {
    this.width = w; this.height = h
    this.time.width = Math.max(0, w - AXIS_W)
    const plotH = Math.max(0, this.plotBottom), oscH = this.studies.rsi ? Math.round(plotH * 0.22) : 0
    this.price.top = 76; this.price.height = Math.max(10, plotH - oscH - 96)
    this.osc.top = plotH - oscH + 8; this.osc.height = Math.max(0, oscH - 16)
  }
  setStudies(s) { Object.assign(this.studies, s); this.#calc = null; this.setSize(this.width, this.height) }

  // ---- interaction (called by the input layer, or by a test harness directly)
  pan(dx) { this.time.pan(dx, this.series.length) }
  zoom(factor, x = this.time.width) { this.time.zoom(factor, Math.min(x, this.time.width), this.series.length) }
  scalePrice(factor) { this.price.auto = false; this.price.zoomK = Math.min(20, Math.max(0.05, this.price.zoomK * factor)) }
  resetPrice() { this.price.auto = true; this.price.zoomK = 1 }
  goLive() { this.time.toEnd(this.series.length) }
  pointer(x, y) { this.hover = x == null ? null : { x, y } }
  // ---- minimap (navigator): every loaded bar squeezed into a strip; a window shows what is on screen.
  // Coordinates: nav x = i / (n - 1) * width. Dragging the window pans, dragging its edges zooms, a tap jumps.
  navWindow() {
    const n = this.series.length, W = this.time.width
    if (n < 2) return null
    const i1 = this.time.right, i0 = i1 - W / this.time.spacing
    const k = W / (n - 1)
    return { x0: i0 * k, x1: i1 * k, top: this.height - this.navH + 4, bottom: this.height - 4, k }
  }
  /** What a pointer at (x, y) would grab in the minimap: 'left', 'right', 'window', 'track' or null. */
  navHit(x, y) {
    const w = this.navWindow()
    if (!w || !this.navH || y < w.top - 2 || x > this.time.width) return null
    const x0 = Math.max(0, w.x0), x1 = Math.min(this.time.width, w.x1)
    if (Math.abs(x - x0) <= 8) return 'left'
    if (Math.abs(x - x1) <= 8) return 'right'
    return x > w.x0 && x < w.x1 ? 'window' : 'track'
  }
  /** Shows bars i0..i1 (fractional) on screen. */
  setRange(i0, i1) {
    const ts = this.time, n = this.series.length
    if (!(i1 > i0)) return
    ts.spacing = Math.min(ts.maxSpacing, Math.max(ts.minSpacing, ts.width / (i1 - i0)))
    ts.right = i1; ts.clamp(n)
  }
  /** One step of a minimap drag. start = navWindow() when the drag began, dx = pixels moved since. */
  navDrag(kind, start, dx, x) {
    const k = start.k, n = this.series.length
    let i0 = start.x0 / k, i1 = start.x1 / k
    if (kind === 'window') { i0 += dx / k; i1 += dx / k }
    else if (kind === 'left') i0 = Math.min(i1 - 5, (Math.max(0, start.x0) + dx) / k)
    else if (kind === 'right') i1 = Math.max(i0 + 5, (Math.min(this.time.width, start.x1) + dx) / k)
    else if (kind === 'track') { const half = (i1 - i0) / 2, mid = x / k; i0 = mid - half; i1 = mid + half }
    if (kind === 'window' || kind === 'track') { // move without resizing
      const span = i1 - i0
      if (i1 > n - 1 + span * 0.5) { i1 = n - 1 + span * 0.5; i0 = i1 - span }
      if (i0 < -span * 0.3) { i0 = -span * 0.3; i1 = i0 + span }
    }
    this.setRange(i0, i1)
  }

  // ---- lines and alerts: prices, so they survive timeframe switches
  addLine(price, kind = 'line') {
    if (!Number.isFinite(price)) return null
    const l = { id: ++this.lineSeq, price, kind, fired: false }
    this.lines.push(l); return l.id
  }
  removeLine(id) { const n = this.lines.length; this.lines = this.lines.filter(l => l.id !== id); return this.lines.length < n }
  /** Alerts crossed by the live price since the last call (each fires once). */
  takeFired() { const f = this.fired; this.fired = []; return f }
  #checkAlerts(prev, price) {
    if (prev == null || prev === price) return
    for (const l of this.lines) {
      if (l.kind !== 'alert' || l.fired) continue
      if ((prev - l.price) * (price - l.price) <= 0) { l.fired = true; this.fired.push({ id: l.id, price: l.price, direction: price > prev ? 'up' : 'down', at: price }) }
    }
  }
  /** The line whose label or level is within 6 px of y, for removing it. */
  lineAtY(y) { return this.lines.find(l => Math.abs(this.price.y(l.price) - y) <= 6) }

  pin(x) { const b = this.barAtX(x); this.anchor = b && this.anchor !== b.t ? b.t : null }
  barAtX(x) { const i = Math.round(this.time.indexAt(x)); return this.series.at(Math.max(0, Math.min(this.series.length - 1, i))) }

  // ---- derived data, cached until the data changes
  calc() {
    if (this.#calc) return this.#calc
    const bars = this.series.toArray(), close = bars.map(b => b.c), s = this.studies
    const ref = align(bars, this.reference), sens = sensitivity(close, ref)
    this.#calc = {
      bars, close, ref, sens, typical: typicalRange(bars), moveCache: new Map(),
      ema: s.ema ? ema(close, s.ema) : null,
      bb: s.bbands ? bbands(close, 20, 2) : null,
      rsi: s.rsi ? rsi(close, 14) : null
    }
    return this.#calc
  }

  /**
   * Moves follow zoom: the smallest reversal size (on a ladder of 1.25x steps, from 0.1%) that keeps at most
   * `limit` moves on screen. Zoomed in you see small swings, zoomed out only the big legs; the size is shown.
   */
  movesFor(from, to, limit = this.time.width < 500 ? 4 : 7) {
    const c = this.calc()
    if (!this.studies.moves || c.bars.length < 3) return { size: null, list: [] }
    const key = `${from}:${to}:${limit}`
    if (c.moveCache.has(key)) return c.moveCache.get(key)
    // run on the visible bars plus some context on the left, so the first leg on screen has a real start
    const lo = Math.max(0, from - (to - from)), slice = c.bars.slice(lo, to + 1)
    let size = 0.001, list = []
    for (let k = 0; k < 40; k++, size *= 1.25) {
      list = moves(slice, 0, size).map(m => ({ ...m, i0: m.i0 + lo, i1: m.i1 + lo })).filter(m => m.i1 >= from)
      if (list.length <= limit) break
    }
    for (const m of list) Object.assign(m, split(c.close, c.ref, c.sens.beta, m.i0, m.i1, m.pct))
    const out = { size, list }
    if (c.moveCache.size > 50) c.moveCache.clear()
    c.moveCache.set(key, out)
    return out
  }

  /** Where the market path starts: the pin, else the last look, if on screen; else the first bar on screen. */
  #pathStart(from, to) { return this.#start(from, to).i }
  #start(from, to) {
    if (this.anchor != null) { const i = this.series.search(this.anchor); if (i >= from && i <= to) return { i, kind: 'pin' } }
    if (this.seen != null && this.series.length && this.seen < this.series.last().t) {
      const i = this.series.indexAtTime(this.seen); if (i >= from && i <= to) return { i, kind: 'seen' }
    }
    return { i: from, kind: 'edge' }
  }

  /** What is on screen, as data: for tests, for the side panel, and for AI agents reading what a person sees. */
  describe() {
    const c = this.calc(), { from, to } = this.time.visible(c.bars.length), view = c.bars.slice(from, to + 1)
    if (!view.length) return { symbol: this.symbol, timeframe: this.timeframe, bars: 0, feed: this.status.state }
    const hi = Math.max(...view.map(b => b.h)), lo = Math.min(...view.map(b => b.l)), i0 = this.#pathStart(from, to)
    const whole = split(c.close, c.ref, c.sens.beta, i0, to)
    const r2 = v => v == null ? null : +v.toFixed(2)
    return {
      symbol: this.symbol, timeframe: this.timeframe, from: view[0].t, to: view[view.length - 1].t, bars: view.length,
      open: view[0].o, close: view[view.length - 1].c, high: hi, low: lo,
      changePct: +((view[view.length - 1].c / view[0].o - 1) * 100).toFixed(3),
      since: { t: c.bars[i0].t, kind: this.#start(from, to).kind, pinned: this.#start(from, to).kind === 'pin', total: r2(whole.total), market: r2(whole.market), own: r2(whole.own), cause: whole.cause },
      market: { beta: r2(c.sens.beta), fit: r2(c.sens.fit), samples: c.sens.n, definition: 'median bar return of the other assets' },
      gaps: this.series.gaps(from, to).map(g => ({ from: g.from, to: g.to, missing: g.missing })),
      moveSizePct: this.movesFor(from, to).size == null ? null : +(this.movesFor(from, to).size * 100).toFixed(2),
      moves: this.movesFor(from, to).list.filter(m => m.i1 >= from).map(m => ({
        from: m.t0, to: m.t1, pct: r2(m.pct), market: r2(m.market), own: r2(m.own), cause: m.cause, open: !!m.open
      })),
      changes: this.changes().filter(p => p.i >= from && p.i <= to).map(p => ({ t: p.t, sure: p.sure, probability: p.probability, what: p.what })),
      lines: this.lines.map(l => ({ ...l })),
      rsi: c.rsi ? r2(c.rsi[to]) : undefined, ema: c.ema ? c.ema[to] : undefined,
      feed: this.isStale() && this.status.state === 'live' ? 'delayed' : this.status.state,
      lastTickAgeS: this.status.lastTickAt ? Math.round((this.now() - this.status.lastTickAt) / 1000) : null
    }
  }

  // ---- scene
  scene() {
    const T = this.theme, c = this.calc(), bars = c.bars, n = bars.length, ts = this.time, ps = this.price
    const base = [], over = [], W = ts.width, H = this.plotBottom
    base.push({ op: 'rect', x: 0, y: 0, w: this.width, h: this.height, fill: T.bg })
    if (!n) { base.push({ op: 'text', text: this.status.note || 'Loading…', x: W / 2, y: H / 2, fill: T.text, align: 'center', font: T.font }); return { base, over } }

    const { from, to } = ts.visible(n), i0 = this.#pathStart(from, to)
    const path = this.studies.market ? marketPath(c.close, c.ref, c.sens.beta, i0, to) : []
    { // fit the visible range (candles, bands and the market path); a manual price zoom stretches around it
      let lo = Infinity, hi = -Infinity
      for (let i = from; i <= to; i++) { if (bars[i].l < lo) lo = bars[i].l; if (bars[i].h > hi) hi = bars[i].h }
      if (c.bb) for (let i = from; i <= to; i++) if (c.bb.up[i] != null) { hi = Math.max(hi, c.bb.up[i]); lo = Math.min(lo, c.bb.lo[i]) }
      for (const p of path) if (p != null) { hi = Math.max(hi, p); lo = Math.min(lo, p) }
      ps.fit(lo, hi)
    }
    const ticks = ps.ticks(), dec = decimalsFor(ticks.step), fmt = p => p.toFixed(dec)

    // grid
    const grid = []
    for (const v of ticks.values) { const y = Math.round(ps.y(v)) + 0.5; grid.push(0, y, W, y) }
    const tt = timeTicks(this.series, from, to, ts.spacing, this.series.step)
    for (const k of tt) { const x = Math.round(ts.x(k.i)) + 0.5; grid.push(x, 0, x, H) }
    base.push({ op: 'segments', data: grid, stroke: T.grid, width: 1 })

    // honest gaps: missing intervals get a band and a label, never a silent bridge
    if (this.studies.gaps) for (const g of this.series.gaps(from, to)) {
      const xm = (ts.x(g.after) + ts.x(g.after + 1)) / 2, w = Math.max(4, ts.spacing * 0.7)
      base.push({ op: 'rect', x: xm - w / 2, y: 0, w, h: H, fill: T.gap })
      base.push({ op: 'segments', data: [xm, 0, xm, H], stroke: T.neutral, width: 1, dash: [2, 4] })
      base.push({ op: 'text', text: `${dur(g.missing * this.series.step)} no data`, x: xm, y: H - 8, fill: T.text, align: 'center', font: T.font, box: T.bg })
    }

    if (c.bb) {
      const up = [], lo = []
      for (let i = from; i <= to; i++) if (c.bb.up[i] != null) { up.push(ts.x(i), ps.y(c.bb.up[i])); lo.push(ts.x(i), ps.y(c.bb.lo[i])) }
      base.push({ op: 'area', top: up, bottom: lo, fill: T.bbFill })
      base.push({ op: 'polyline', data: up, stroke: T.bb, width: 1 }, { op: 'polyline', data: lo, stroke: T.bb, width: 1 })
    }

    // the cause layer: blue = where price would be if it only followed the market; orange = the gap, this asset alone
    if (path.length > 1) {
      const top = [], bot = [], line = []
      for (let k = 0; k < path.length; k++) {
        if (path[k] == null) continue
        const x = ts.x(i0 + k)
        line.push(x, ps.y(path[k])); top.push(x, ps.y(c.close[i0 + k])); bot.push(x, ps.y(path[k]))
      }
      base.push({ op: 'area', top, bottom: bot, fill: T.ownFill })
      base.push({ op: 'polyline', data: line, stroke: T.market, width: 2 })
    }

    // candles, batched: neutral hollow-up / filled-down, or classic colours when asked
    const bw = Math.max(1, Math.floor(ts.spacing * 0.7)), hollow = [], filled = [], wicks = [], upF = [], dnF = [], upW = [], dnW = []
    const classic = this.colors === 'direction'
    for (let i = from; i <= to; i++) {
      const b = bars[i], x = Math.round(ts.x(i)), up = b.c >= b.o
      const yo = ps.y(b.o), yc = ps.y(b.c), top = Math.round(Math.min(yo, yc)), h = Math.max(1, Math.round(Math.abs(yc - yo)))
      const wick = [x + 0.5, ps.y(b.h), x + 0.5, ps.y(b.l)], body = [x - (bw >> 1), top, bw, h]
      if (classic) { (up ? upW : dnW).push(...wick); (up ? upF : dnF).push(...body) }
      else { wicks.push(...wick); (up && bw >= 3 && h >= 3 ? hollow : filled).push(...body) }
    }
    if (classic) base.push({ op: 'segments', data: upW, stroke: T.up, width: 1 }, { op: 'segments', data: dnW, stroke: T.down, width: 1 }, { op: 'rects', data: upF, fill: T.up }, { op: 'rects', data: dnF, fill: T.down })
    else base.push({ op: 'segments', data: wicks, stroke: T.candle, width: 1 }, { op: 'rects', data: filled, fill: T.candle }, { op: 'rects', data: hollow, fill: T.bg, stroke: T.candle })

    if (c.ema) {
      const pts = []
      for (let i = from; i <= to; i++) if (c.ema[i] != null) pts.push(ts.x(i), ps.y(c.ema[i]))
      base.push({ op: 'polyline', data: pts, stroke: T.ema, width: 1.4 })
    }

    // moves: size, duration and who made it
    const mv = this.movesFor(from, to), placed = []
    for (const m of [...mv.list].reverse()) {
      const x0 = ts.x(m.i0), x1 = ts.x(m.i1), y0 = ps.y(m.p0), y1 = ps.y(m.p1)
      const col = m.cause === 'market' ? T.market : m.cause === 'own' ? T.own : T.textHi
      const who = m.cause === 'market' ? 'market' : m.cause === 'own' ? `${short(this.symbol)} alone` : m.cause === 'both' ? 'both' : ''
      base.push({ op: 'polyline', data: [x0, y0, x1, y1], stroke: col, width: 1, dash: [3, 3], alpha: 0.6 })
      const label = `${m.pct > 0 ? '+' : '−'}${Math.abs(m.pct).toFixed(1)}%  ${who ? who[0].toUpperCase() + who.slice(1) : ''}, ${dur((m.t1 - m.t0) + this.series.step)}${m.open ? ' so far' : ''}`
      if (x1 < 0) continue // the move ends off screen: its line shows, its label would only pile up at the edge
      const lw = textW(label) + 16, lx = Math.min(W - 8 - lw / 2, Math.max(8 + lw / 2, x1)), ly = m.up ? y1 - 12 : y1 + 26
      const box = [lx - lw / 2, ly - 15, lx + lw / 2, ly + 7]
      if (placed.some(p => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue
      placed.push(box)
      base.push({ op: 'text', text: label, x: lx, y: ly, fill: col, align: 'center', font: T.fontBold, box: T.bg, border: T.line })
    }

    if (mv.size != null && this.studies.moves) base.push({ op: 'text', text: `Moves ≥ ${(mv.size * 100).toFixed(mv.size < 0.01 ? 2 : 1)}% · follows zoom`, x: 18, y: H - 14, fill: T.text, font: T.font, box: T.bg, border: T.line })
    if (this.live) base.push({ op: 'text', text: `Replay · ${dayLabel(bars[n - 1].t)} ${clock(bars[n - 1].t)}`, x: W / 2, y: H - 14, fill: T.textHi, align: 'center', font: T.fontBold, box: T.warnBg, border: T.line })

    // behaviour changes: where the asset started moving differently (calmer or wilder), with how sure
    for (const p of this.changes()) {
      if (p.i < from || p.i > to) continue
      const x = Math.round(ts.x(p.i) - ts.spacing / 2) + 0.5
      base.push({ op: 'segments', data: [x, 72, x, H], stroke: T.textHi, width: 1, dash: p.sure === 'likely' ? [6, 3] : [2, 4], alpha: 0.35 })
      base.push({ op: 'text', text: `${p.label}${p.sure === 'possible' ? ' ?' : ''}`, x: x + 4, y: 84, fill: T.text, font: T.font, box: T.bg })
    }

    if (c.rsi && this.osc.height > 10) {
      const o = this.osc; o.min = 0; o.max = 100
      base.push({ op: 'segments', data: [0, o.y(70), W, o.y(70), 0, o.y(30), W, o.y(30), 0, o.top - 8, W, o.top - 8], stroke: T.grid, width: 1 })
      const pts = []
      for (let i = from; i <= to; i++) if (c.rsi[i] != null) pts.push(ts.x(i), o.y(c.rsi[i]))
      base.push({ op: 'polyline', data: pts, stroke: T.rsi, width: 1.2 })
      base.push({ op: 'text', text: `RSI 14  ${c.rsi[to] != null ? c.rsi[to].toFixed(1) : ''}`, x: 10, y: o.top + 10, fill: T.text, font: T.font })
    }

    // axes
    base.push({ op: 'rect', x: W, y: 0, w: AXIS_W, h: this.height, fill: T.axis }, { op: 'rect', x: 0, y: H, w: W, h: AXIS_H, fill: T.axis })
    base.push({ op: 'segments', data: [W + 0.5, 0, W + 0.5, H, 0, H + 0.5, W, H + 0.5], stroke: T.line, width: 1 })
    for (const v of ticks.values) base.push({ op: 'text', text: fmt(v), x: W + 8, y: ps.y(v) + 4, fill: T.text, font: T.font })
    for (const k of tt) base.push({ op: 'text', text: k.day ? dayLabel(k.t) : clock(k.t), x: ts.x(k.i), y: H + 16, fill: k.day ? T.textHi : T.text, align: 'center', font: k.day ? T.fontBold : T.font })

    // last price; grey and labelled when stale, so an old price never looks live
    const last = bars[n - 1], stale = this.isStale(), ly = ps.y(last.c), lcol = stale ? T.neutral : T.tag
    base.push({ op: 'segments', data: [0, ly, W, ly], stroke: lcol, width: 1, dash: [2, 3], alpha: 0.7 })
    base.push({ op: 'rect', x: W, y: ly - 10, w: AXIS_W, h: 20, fill: lcol })
    base.push({ op: 'text', text: fmt(last.c), x: W + 8, y: ly + 4, fill: T.tagText, font: T.fontBold })
    const left = last.t + this.series.step - this.now() / 1000
    if (!stale && left > 0 && left <= this.series.step) base.push({ op: 'text', text: countdown(left), x: W + 8, y: ly + 24, fill: T.text, font: T.font })

    // minimap: all loaded closes as a thin area, the window over what is on screen, grips on its edges
    const nw = this.navH ? this.navWindow() : null
    if (nw) {
      nw.x0 = Math.max(0, nw.x0); nw.x1 = Math.min(W, nw.x1)
      const top = nw.top, h = nw.bottom - nw.top, all = this.series, N = all.length
      let lo = Infinity, hi = -Infinity
      const stepN = Math.max(1, Math.floor(N / Math.max(1, W))), pts = []
      for (let i = 0; i < N; i += stepN) { const b = all.at(i); lo = Math.min(lo, b.c); hi = Math.max(hi, b.c); pts.push(i, b.c) }
      const last = all.at(N - 1); pts.push(N - 1, last.c); lo = Math.min(lo, last.c); hi = Math.max(hi, last.c)
      const yN = p => top + 3 + (hi - p) / (hi - lo || 1) * (h - 6), topLine = [], bottom = []
      for (let j = 0; j < pts.length; j += 2) { const x = pts[j] * nw.k; topLine.push(x, yN(pts[j + 1])); bottom.push(x, top + h) }
      base.push({ op: 'rect', x: 0, y: top - 4, w: W + AXIS_W, h: this.navH, fill: T.axis })
      base.push({ op: 'area', top: topLine, bottom, fill: T.gridStrong ?? T.line })
      base.push({ op: 'polyline', data: topLine, stroke: T.neutral, width: 1 })
      base.push({ op: 'rect', x: 0, y: top, w: nw.x0, h, fill: T.axis, alpha: 0.65 })
      base.push({ op: 'rect', x: nw.x1, y: top, w: Math.max(0, W - nw.x1), h, fill: T.axis, alpha: 0.65 })
      base.push({ op: 'segments', data: [nw.x0, top, nw.x1, top, nw.x0, top + h, nw.x1, top + h, nw.x0, top, nw.x0, top + h, nw.x1, top, nw.x1, top + h], stroke: T.market, width: 1.5 })
      for (const gx of [nw.x0, nw.x1]) base.push({ op: 'rect', x: gx - 3, y: top + h / 2 - 9, w: 6, h: 18, fill: T.market })
      base.push({ op: 'text', text: `${N} bars`, x: W + 8, y: top + h / 2 + 4, fill: T.text, font: T.font })
    }

    // horizontal lines and alerts
    for (const l of this.lines) {
      const y = ps.y(l.price)
      if (y < ps.top || y > ps.top + ps.height) continue
      const col = l.kind === 'alert' ? (l.fired ? T.neutral : T.market) : T.textHi
      base.push({ op: 'segments', data: [0, y, W, y], stroke: col, width: 1, dash: l.kind === 'alert' ? [6, 4] : undefined, alpha: l.fired ? 0.5 : 0.9 })
      const tag = l.kind === 'alert' ? (l.fired ? `alert hit ${fmt(l.price)}` : `alert ${fmt(l.price)}`) : fmt(l.price)
      base.push({ op: 'text', text: tag, x: W - 8, y: y - 6, fill: col, align: 'right', font: T.fontBold, box: T.bg })
    }

    this.#overlay(over, c, fmt, from, to, i0, stale)
    return { base, over }
  }

  isStale() { return this.status.state !== 'live' || !!(this.status.lastTickAt && this.now() - this.status.lastTickAt > 10_000) }

  #overlay(over, c, fmt, from, to, i0, stale) {
    const T = this.theme, ts = this.time, ps = this.price, bars = c.bars, W = ts.width, H = this.plotBottom
    const hovering = this.hover && this.hover.x <= W && this.hover.y <= H
    const i = hovering ? Math.max(from, Math.min(to, Math.round(ts.indexAt(this.hover.x)))) : Math.min(to, bars.length - 1)
    const b = bars[i]

    // legend line 1: OHLC of the bar under the cursor (or the live bar)
    const ch = (b.c / b.o - 1) * 100
    let s = `O ${fmt(b.o)}  H ${fmt(b.h)}  L ${fmt(b.l)}  C ${fmt(b.c)}  ${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%`
    if (c.ema?.[i] != null) s += `   EMA ${this.studies.ema} ${fmt(c.ema[i])}`
    if (this.title || this.symbol) {
      over.push({ op: 'text', text: this.title || this.symbol, x: 12, y: 22, fill: T.textHi, font: T.fontTitle })
      over.push({ op: 'text', text: tfLabel(this.timeframe), x: 12 + (this.title || this.symbol).length * 8.6 + 10, y: 22, fill: T.text, font: T.font })
    }
    over.push({ op: 'text', text: s, x: 12, y: 44, fill: T.text, font: T.font })

    // legend line 2: from the path start (pin or left edge) to this bar, split into market and alone
    const sp = i >= i0 ? split(c.close, c.ref, c.sens.beta, i0, i) : null
    if (sp && sp.market != null && this.studies.market) {
      const pct = v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
      const kind = this.#start(from, to).kind
      const narrow = W < 520
      const head = `${kind === 'pin' ? 'since pin' : kind === 'seen' ? (narrow ? 'since last look' : 'since your last look') : (narrow ? 'on screen' : 'since left edge')} ${pct(sp.total)}${narrow ? '' : ` · ${dur(b.t - bars[i0].t)}`}   `
      over.push({ op: 'text', text: head, x: 12, y: 64, fill: T.textHi, font: T.fontBold })
      over.push({ op: 'text', text: `${narrow ? 'mkt' : 'market'} ${pct(sp.market)}`, x: 12 + textW(head), y: 64, fill: T.market, font: T.fontBold })
      over.push({ op: 'text', text: `${short(this.symbol)} alone ${pct(sp.own)}`, x: 12 + textW(head) + textW(`${narrow ? 'mkt' : 'market'} ${pct(sp.market)}`) + 14, y: 64, fill: T.own, font: T.fontBold })
    } else if (this.anchor != null) {
      const ai = this.series.search(this.anchor)
      if (ai >= 0) { const pct = (b.c / bars[ai].c - 1) * 100; over.push({ op: 'text', text: `since pin ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · ${dur(Math.abs(b.t - bars[ai].t))}`, x: 12, y: 64, fill: T.textHi, font: T.fontBold }) }
    }
    if (this.anchor != null) {
      const ai = this.series.search(this.anchor)
      if (ai >= from && ai <= to) over.push({ op: 'segments', data: [ts.x(ai), 0, ts.x(ai), H], stroke: T.market, width: 1, dash: [4, 4] })
    }
    if (this.seen != null && this.series.length && this.seen < this.series.last().t) {
      const si = this.series.indexAtTime(this.seen)
      if (si >= from && si <= to) {
        const x = ts.x(si)
        over.push({ op: 'segments', data: [x, 72, x, H], stroke: T.neutral, width: 1, dash: [1, 3] })
        over.push({ op: 'text', text: 'you were here', x, y: H - 26, fill: T.text, align: 'center', font: T.font, box: T.bg })
      }
    }

    // feed state chip, top right
    const st = this.status, age = st.lastTickAt ? Math.round((this.now() - st.lastTickAt) / 1000) : null
    const live = st.state === 'live' && !stale
    const txt = live ? `live${st.note ? ` · ${st.note}` : ''}` : st.state === 'reconnecting' ? `reconnecting${age != null ? ` · last price ${age}s old` : ''}` : stale && age != null ? `delayed · last price ${age}s old` : st.state
    over.push({ op: 'text', text: txt, x: W - 12, y: 22, fill: live ? T.up : T.warn, align: 'right', font: T.fontBold, box: live ? undefined : T.warnBg })

    if (!hovering) return
    const x = ts.x(i), y = this.hover.y
    over.push({ op: 'segments', data: [x, 0, x, H, 0, y, W, y], stroke: T.cross, width: 1, dash: [4, 4] })
    if (y >= ps.top - 30 && y <= ps.top + ps.height + 10) {
      over.push({ op: 'rect', x: W, y: y - 10, w: AXIS_W, h: 20, fill: T.neutral })
      over.push({ op: 'text', text: fmt(ps.priceAt(y)), x: W + 8, y: y + 4, fill: '#fff', font: T.font })
    }
    over.push({ op: 'rect', x: x - 54, y: H, w: 108, h: AXIS_H, fill: T.neutral })
    over.push({ op: 'text', text: `${dayLabel(b.t)} ${clock(b.t)}`, x, y: H + 16, fill: '#fff', align: 'center', font: T.font })
  }
}

// Text width estimate for laying out the legend without a DOM (12px Instrument Sans averages ~6.6px per glyph).
const textW = s => s.length * 6.6
const tfLabel = tf => tf.replace('min', 'm').replace('1day', '1D')
const short = s => (s || 'asset').split('/')[0]
const pad = n => String(n).padStart(2, '0')
const clock = t => { const d = new Date(t * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}` }
const dayLabel = t => { const d = new Date(t * 1000); return `${d.getDate()} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[d.getMonth()]}` }
export function dur(s) {
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return m ? `${h}h ${m}m` : `${h}h` }
  const d = Math.floor(s / 86400), h = Math.round((s % 86400) / 3600); return h ? `${d}d ${h}h` : `${d}d`
}
const countdown = s => s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s % 3600 / 60))}:${pad(Math.floor(s % 60))}` : `${pad(Math.floor(s / 60))}:${pad(Math.floor(s % 60))}`
