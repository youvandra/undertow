// ChartModel: all chart state, and the scene builder. Still no DOM.
// The scene is a short display list of six primitives (rect, rects, segments, polyline, area, text),
// so a renderer is ~60 lines in any language: Canvas here, a CustomPainter in Flutter.

import { Series, stepOf } from './series.js'
import { TimeScale, PriceScale, decimalsFor, timeTicks } from './scales.js'
import { ema, bbands, rsi, moves } from './studies.js'
import { align, sensitivity, split, marketPath } from './cause.js'
import { changePoints } from './changes.js'

// Colour carries meaning, not direction: blue = the whole market, orange = this asset alone. Nothing else uses them.
// Candles are neutral (hollow up, filled down). No red: red makes people expect further falls.
export const THEME = {
  bg: '#FFFFFF', grid: '#E9EEEB', axis: '#FFFFFF', text: '#5A6862', textHi: '#0E1B17', line: '#CFD8D3',
  candle: '#4A5A53', market: '#2B76A6', own: '#D25A00', ownFill: 'rgba(210,90,0,0.13)', neutral: '#8A9791',
  up: '#25805A', down: '#B8452F', ema: '#7650D8', bb: '#5E7A1F', bbFill: 'rgba(94,122,31,0.06)', rsi: '#B23A86',
  cross: '#8A9791', tag: '#0E1B17', tagText: '#FFFFFF', gap: 'rgba(14,27,23,0.045)', warn: '#6B4A00', warnBg: '#FBEFCF',
  font: '12px "Instrument Sans", system-ui, sans-serif', fontBold: '600 12px "Instrument Sans", system-ui, sans-serif'
}
export const DARK = {
  bg: '#0E1715', grid: '#17221F', axis: '#0E1715', text: '#7D8C85', textHi: '#E8EFEB', line: '#24312D',
  candle: '#9AAAA3', market: '#4C9BCB', own: '#E8762D', ownFill: 'rgba(232,118,45,0.16)', neutral: '#6C7A74',
  up: '#3FA57A', down: '#D9694F', ema: '#9A7BF0', bb: '#8AA63A', bbFill: 'rgba(138,166,58,0.07)', rsi: '#D2609F',
  cross: '#6C7A74', tag: '#E8EFEB', tagText: '#0E1715', gap: 'rgba(232,239,235,0.05)', warn: '#F3D58A', warnBg: '#33290F'
}

const AXIS_W = 70, AXIS_H = 24

export class ChartModel {
  constructor({ timeframe = '1min', studies = {}, theme = {}, symbol = '', colors = 'cause' } = {}) {
    this.theme = { ...THEME, ...theme }
    this.symbol = symbol
    this.colors = colors // 'cause' (default) or 'direction' (classic green/red candles), one click away
    this.timeframe = timeframe
    this.series = new Series(stepOf(timeframe))
    this.reference = [] // market index bars for the same timeframe
    this.time = new TimeScale()
    this.price = new PriceScale()
    this.osc = new PriceScale()
    this.studies = { ema: 0, bbands: false, rsi: false, moves: true, gaps: true, market: true, changes: true, ...studies }
    this.width = 0; this.height = 0
    this.hover = null // { x, y }
    this.anchor = null // bar t the person pinned: "change since here", and where the market path starts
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
    if (r === 'insert' && this.series.indexAtTime(t) <= this.time.right) this.time.shift(1)
    if (r === 'append' && this.time.follow) this.time.right += 1
    this.status.lastTickAt = this.now()
    this.#calc = null
    return r
  }
  /** The market for this asset, as index bars on the same timeframe (see cause.js marketIndex). */
  setReference(bars) { this.reference = bars ?? []; this.#calc = null }

  setTimeframe(tf) { this.timeframe = tf; this.series = new Series(stepOf(tf)); this.reference = []; this.anchor = null; this.#calc = null }
  setSize(w, h) {
    this.width = w; this.height = h
    this.time.width = Math.max(0, w - AXIS_W)
    const plotH = Math.max(0, h - AXIS_H), oscH = this.studies.rsi ? Math.round(plotH * 0.22) : 0
    this.price.top = 44; this.price.height = Math.max(10, plotH - oscH - 60)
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
  pin(x) { const b = this.barAtX(x); this.anchor = b && this.anchor !== b.t ? b.t : null }
  barAtX(x) { const i = Math.round(this.time.indexAt(x)); return this.series.at(Math.max(0, Math.min(this.series.length - 1, i))) }

  // ---- derived data, cached until the data changes
  calc() {
    if (this.#calc) return this.#calc
    const bars = this.series.toArray(), close = bars.map(b => b.c), s = this.studies
    const ref = align(bars, this.reference), sens = sensitivity(close, ref)
    const mv = s.moves ? moves(bars) : []
    for (const m of mv) Object.assign(m, split(close, ref, sens.beta, m.i0, m.i1, m.pct))
    this.#calc = {
      bars, close, ref, sens, moves: mv,
      ema: s.ema ? ema(close, s.ema) : null,
      bb: s.bbands ? bbands(close, 20, 2) : null,
      rsi: s.rsi ? rsi(close, 14) : null
    }
    return this.#calc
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
      moves: c.moves.filter(m => m.i1 >= from && m.i0 <= to).map(m => ({
        from: m.t0, to: m.t1, pct: r2(m.pct), market: r2(m.market), own: r2(m.own), cause: m.cause, open: !!m.open
      })),
      changes: this.changes().filter(p => p.i >= from && p.i <= to).map(p => ({ t: p.t, sure: p.sure, probability: p.probability, what: p.what })),
      rsi: c.rsi ? r2(c.rsi[to]) : undefined, ema: c.ema ? c.ema[to] : undefined,
      feed: this.isStale() && this.status.state === 'live' ? 'delayed' : this.status.state,
      lastTickAgeS: this.status.lastTickAt ? Math.round((this.now() - this.status.lastTickAt) / 1000) : null
    }
  }

  // ---- scene
  scene() {
    const T = this.theme, c = this.calc(), bars = c.bars, n = bars.length, ts = this.time, ps = this.price
    const base = [], over = [], W = ts.width, H = this.height - AXIS_H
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
    for (const m of c.moves) {
      if (m.i1 < from || m.i0 > to) continue
      const x0 = ts.x(m.i0), x1 = ts.x(m.i1), y0 = ps.y(m.p0), y1 = ps.y(m.p1)
      const col = m.cause === 'market' ? T.market : m.cause === 'own' ? T.own : T.textHi
      const who = m.cause === 'market' ? 'market' : m.cause === 'own' ? `${short(this.symbol)} alone` : m.cause === 'both' ? 'both' : ''
      base.push({ op: 'polyline', data: [x0, y0, x1, y1], stroke: col, width: 1, dash: [3, 3], alpha: 0.6 })
      const label = `${m.pct > 0 ? '+' : ''}${m.pct.toFixed(2)}% · ${dur((m.t1 - m.t0) + this.series.step)}${who ? ` · ${who}` : ''}${m.open ? ' …' : ''}`
      base.push({ op: 'text', text: label, x: Math.min(W - 60, Math.max(60, x1)), y: m.up ? y1 - 9 : y1 + 17, fill: col, align: 'center', font: T.fontBold, box: T.bg })
    }

    // behaviour changes: where the asset started moving differently (calmer or wilder), with how sure
    for (const p of this.changes()) {
      if (p.i < from || p.i > to) continue
      const x = Math.round(ts.x(p.i) - ts.spacing / 2) + 0.5
      base.push({ op: 'segments', data: [x, 50, x, H], stroke: T.textHi, width: 1, dash: p.sure === 'likely' ? [6, 3] : [2, 4], alpha: 0.35 })
      base.push({ op: 'text', text: `${p.label}${p.sure === 'possible' ? ' ?' : ''}`, x: x + 4, y: 60, fill: T.text, font: T.font, box: T.bg })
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

    this.#overlay(over, c, fmt, from, to, i0, stale)
    return { base, over }
  }

  isStale() { return this.status.state !== 'live' || !!(this.status.lastTickAt && this.now() - this.status.lastTickAt > 10_000) }

  #overlay(over, c, fmt, from, to, i0, stale) {
    const T = this.theme, ts = this.time, ps = this.price, bars = c.bars, W = ts.width, H = this.height - AXIS_H
    const hovering = this.hover && this.hover.x <= W && this.hover.y <= H
    const i = hovering ? Math.max(from, Math.min(to, Math.round(ts.indexAt(this.hover.x)))) : bars.length - 1
    const b = bars[i]

    // legend line 1: OHLC of the bar under the cursor (or the live bar)
    const ch = (b.c / b.o - 1) * 100
    let s = `O ${fmt(b.o)}  H ${fmt(b.h)}  L ${fmt(b.l)}  C ${fmt(b.c)}  ${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%`
    if (c.ema?.[i] != null) s += `   EMA ${this.studies.ema} ${fmt(c.ema[i])}`
    over.push({ op: 'text', text: s, x: 10, y: 17, fill: T.text, font: T.font })

    // legend line 2: from the path start (pin or left edge) to this bar, split into market and alone
    const sp = i >= i0 ? split(c.close, c.ref, c.sens.beta, i0, i) : null
    if (sp && sp.market != null && this.studies.market) {
      const pct = v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
      const kind = this.#start(from, to).kind
      const head = `${kind === 'pin' ? 'since pin' : kind === 'seen' ? 'since your last look' : 'since left edge'} ${pct(sp.total)} · ${dur(b.t - bars[i0].t)}   `
      over.push({ op: 'text', text: head, x: 10, y: 36, fill: T.textHi, font: T.fontBold })
      over.push({ op: 'text', text: `market ${pct(sp.market)}`, x: 10 + textW(head), y: 36, fill: T.market, font: T.fontBold })
      over.push({ op: 'text', text: `${short(this.symbol)} alone ${pct(sp.own)}`, x: 10 + textW(head) + textW(`market ${pct(sp.market)}`) + 14, y: 36, fill: T.own, font: T.fontBold })
    } else if (this.anchor != null) {
      const ai = this.series.search(this.anchor)
      if (ai >= 0) { const pct = (b.c / bars[ai].c - 1) * 100; over.push({ op: 'text', text: `since pin ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% · ${dur(Math.abs(b.t - bars[ai].t))}`, x: 10, y: 36, fill: T.textHi, font: T.fontBold }) }
    }
    if (this.anchor != null) {
      const ai = this.series.search(this.anchor)
      if (ai >= from && ai <= to) over.push({ op: 'segments', data: [ts.x(ai), 0, ts.x(ai), H], stroke: T.market, width: 1, dash: [4, 4] })
    }
    if (this.seen != null && this.series.length && this.seen < this.series.last().t) {
      const si = this.series.indexAtTime(this.seen)
      if (si >= from && si <= to) {
        const x = ts.x(si)
        over.push({ op: 'segments', data: [x, 48, x, H], stroke: T.neutral, width: 1, dash: [1, 3] })
        over.push({ op: 'text', text: 'you were here', x, y: H - 26, fill: T.text, align: 'center', font: T.font, box: T.bg })
      }
    }

    // feed state chip, top right
    const st = this.status, age = st.lastTickAt ? Math.round((this.now() - st.lastTickAt) / 1000) : null
    const live = st.state === 'live' && !stale
    const txt = live ? `live${st.note ? ` · ${st.note}` : ''}` : st.state === 'reconnecting' ? `reconnecting${age != null ? ` · last price ${age}s old` : ''}` : stale && age != null ? `delayed · last price ${age}s old` : st.state
    over.push({ op: 'text', text: txt, x: W - 10, y: 17, fill: live ? T.up : T.warn, align: 'right', font: T.fontBold, box: live ? undefined : T.warnBg })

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
