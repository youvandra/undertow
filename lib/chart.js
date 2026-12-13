// Public API. The only file that touches the DOM: it owns two canvases, input, the frame loop and timers.
// Everything it creates is registered with one AbortController / one list, so destroy() removes all of it.
//
//   const chart = createChart(el, { timeframe: '1min', loadHistory })
//   chart.setHistory(bars); chart.push({ price, t }); chart.setTimeframe('5min'); chart.resize(); chart.destroy()

import { ChartModel } from './core/model.js'
import { draw } from './render/canvas.js'

export { ChartModel, THEME, DARK } from './core/model.js'
export { marketIndex } from './core/cause.js'
export { Series, TIMEFRAMES } from './core/series.js'
import { TIMEFRAMES } from './core/series.js'

export function createChart(container, opts = {}) {
  if (!container) throw new Error('createChart needs a container element')
  const model = new ChartModel(opts) // private: raw bars never land on window, the DOM or dataset attributes
  const ac = new AbortController(), on = (t, ev, fn, o = {}) => t.addEventListener(ev, fn, { ...o, signal: ac.signal })
  const listeners = new Map()
  const emit = (ev, data) => { for (const fn of listeners.get(ev) ?? []) fn(data) }

  const root = document.createElement('div')
  root.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;outline:none'
  root.tabIndex = 0
  root.setAttribute('role', 'img')
  root.setAttribute('aria-label', 'Price chart')
  const base = document.createElement('canvas'), over = document.createElement('canvas')
  for (const c of [base, over]) { c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block'; root.appendChild(c) }
  container.appendChild(root)
  const bctx = base.getContext('2d'), octx = over.getContext('2d')

  let dpr = 1, dirty = true, raf = 0, destroyed = false, loading = false, exhausted = false, player = 0, tool = null
  const loadHistory = opts.loadHistory ?? null

  // ---- frame loop: draws only when something changed, at most once per frame
  const invalidate = () => { dirty = true; if (!raf && !destroyed) raf = requestAnimationFrame(frame) }
  function frame() {
    raf = 0
    if (!dirty || destroyed) return
    dirty = false
    const { base: b, over: o } = model.scene()
    draw(bctx, b, dpr)
    octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, over.width, over.height)
    draw(octx, o, dpr)
  }
  const ticker = setInterval(invalidate, 1000) // countdown and "last tick Ns ago" age

  // ---- size
  function resize(w, h) {
    const r = root.getBoundingClientRect()
    w = Math.max(1, Math.round(w ?? r.width)); h = Math.max(1, Math.round(h ?? r.height))
    dpr = window.devicePixelRatio || 1
    for (const c of [base, over]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const wasFollowing = model.time.follow
    model.setSize(w, h)
    if (wasFollowing && model.series.length) model.time.toEnd(model.series.length)
    else model.time.clamp(model.series.length)
    invalidate()
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : null
  ro?.observe(root)

  // ---- history paging when the left edge comes into view
  async function maybeLoadOlder() {
    if (!loadHistory || loading || exhausted || !model.series.length || model.replaying) return
    if (model.time.visible(model.series.length).from > 40) return
    loading = true
    const tf = model.timeframe
    try {
      const bars = await loadHistory({ timeframe: tf, before: model.series.first().t, limit: 500 })
      if (destroyed || tf !== model.timeframe) return
      const added = model.merge(bars ?? [])
      if (!added) exhausted = true
      invalidate()
    } catch (e) { emit('error', e) } finally { loading = false }
  }
  const afterView = () => { invalidate(); maybeLoadOlder(); emit('view', model.describe()) }

  // ---- input: mouse, touch (one finger pans, two pinch), pen, wheel, keyboard
  const pts = new Map()
  let drag = null, pinch = null, moved = false
  const local = e => { const r = root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  on(root, 'pointerdown', e => {
    root.focus({ preventScroll: true })
    try { root.setPointerCapture?.(e.pointerId) } catch {} // a pointer that is already gone cannot be captured
    const p = local(e); pts.set(e.pointerId, p); moved = false
    if (pts.size === 2) {
      const [a, b] = [...pts.values()]
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), spacing: model.time.spacing }; drag = null
    } else {
      const nav = model.navHit(p.x, p.y)
      drag = nav ? { nav, x0: p.x, start: model.navWindow(), n: model.series.length, x: p.x, y: p.y } : { x: p.x, y: p.y, axis: p.x > model.time.width }
      if (nav === 'track') { model.navDrag('track', drag.start, 0, p.x); drag.start = model.navWindow(); drag.nav = 'window'; afterView() }
    }
    if (e.pointerType !== 'mouse' && !drag?.nav) { model.pointer(p.x, p.y); invalidate() }
  })
  on(root, 'pointermove', e => {
    const p = local(e)
    if (pts.has(e.pointerId)) pts.set(e.pointerId, p)
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y)
      model.zoom(model.time.spacing ? (pinch.spacing * d / pinch.d) / model.time.spacing : 1, (a.x + b.x) / 2)
      moved = true; return afterView()
    }
    if (drag?.nav) {
      moved = true
      if (drag.n !== model.series.length) { drag.start = model.navWindow(); drag.x0 = p.x; drag.n = model.series.length } // older bars arrived mid-drag
      model.navDrag(drag.nav, drag.start, p.x - drag.x0, p.x); model.pointer(null); return afterView()
    }
    if (drag) {
      const dx = p.x - drag.x, dy = p.y - drag.y
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true
      if (drag.axis) model.scalePrice(Math.exp(dy * 0.005))
      else model.pan(dx)
      drag.x = p.x; drag.y = p.y
      if (e.pointerType !== 'mouse') model.pointer(null)
      else model.pointer(p.x, p.y)
      return afterView()
    }
    if (e.pointerType === 'mouse') {
      const nav = model.navHit(p.x, p.y)
      root.style.cursor = nav === 'left' || nav === 'right' ? 'ew-resize' : nav ? 'grab' : tool ? 'crosshair' : ''
      if (nav) { model.pointer(null); invalidate(); return }
      model.pointer(p.x, p.y); invalidate(); emit('crosshair', model.barAtX(p.x))
    }
  })
  const up = e => {
    pts.delete(e.pointerId)
    if (pts.size < 2) pinch = null
    if (drag && !moved && !drag.nav && e.type === 'pointerup') {
      const p = local(e), hit = model.lineAtY(p.y)
      if (drag.axis) { // tap on the price axis: an alert at that price (tap an existing one to remove it)
        if (hit && hit.kind === 'alert') model.removeLine(hit.id); else model.addLine(model.price.priceAt(p.y), 'alert')
        emit('lines', model.lines.map(l => ({ ...l })))
      } else if (tool === 'line') {
        model.addLine(model.price.priceAt(p.y), 'line'); tool = null; root.style.cursor = ''
        emit('lines', model.lines.map(l => ({ ...l }))); emit('tool', null)
      } else if (tool === 'erase' && hit) {
        model.removeLine(hit.id); emit('lines', model.lines.map(l => ({ ...l })))
      } else { model.pin(p.x); emit('pin', model.anchor) }
    }
    if (!pts.size) drag = null
    invalidate()
  }
  on(root, 'pointerup', up); on(root, 'pointercancel', up)
  on(root, 'pointerleave', e => { if (e.pointerType === 'mouse') { model.pointer(null); invalidate() } })
  on(root, 'wheel', e => {
    e.preventDefault()
    const p = local(e)
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) model.pan(-e.deltaX)
    else model.zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), p.x)
    afterView()
  }, { passive: false })
  on(root, 'dblclick', e => { if (local(e).x > model.time.width) model.resetPrice(); else model.goLive(); afterView() })
  on(root, 'keydown', e => {
    const k = e.key, step = model.time.spacing * 10
    if (k === 'ArrowLeft') model.pan(step)
    else if (k === 'ArrowRight') model.pan(-step)
    else if (k === '+' || k === '=' || k === 'ArrowUp') model.zoom(1.2)
    else if (k === '-' || k === 'ArrowDown') model.zoom(1 / 1.2)
    else if (k === 'End' || k === 'Home') model.goLive()
    else if (k === 'Escape') { model.anchor = null; emit('pin', null) }
    else return
    e.preventDefault(); afterView()
  })

  // ---- public API
  const api = {
    setHistory(bars) { model.setHistory(bars ?? []); exhausted = false; invalidate(); return api },
    /** Older pages or backfill after a reconnect. Safe to call with overlapping bars. */
    /** fresh: true for a backfill after a reconnect, so it can correct the live bar's close too. */
    merge(bars, { fresh = false } = {}) { model.merge(bars ?? [], fresh); invalidate(); return api },
    /** One live price. Duplicates and out-of-order ticks are handled; returns what the series did. */
    push(tick) {
      const r = model.applyTick(+tick.price, +tick.t)
      if (r !== 'duplicate' && r !== 'invalid') invalidate()
      for (const a of model.takeFired()) emit('alert', a)
      return r
    },
    /** A horizontal line or a price alert. Alerts fire once, on the first live tick that crosses them. */
    addLine(price, kind = 'line') { const id = model.addLine(+price, kind); invalidate(); emit('lines', api.lines); return id },
    removeLine(id) { const ok = model.removeLine(id); invalidate(); emit('lines', api.lines); return ok },
    get lines() { return model.lines.map(l => ({ ...l })) },
    /** 'line': the next tap on the plot places a horizontal line. null: taps pin candles again. */
    setTool(t) { tool = t === 'line' ? 'line' : null; root.style.cursor = tool ? 'crosshair' : ''; emit('tool', tool); return api },
    get tool() { return tool },
    async setTimeframe(tf) {
      if (tf === model.timeframe) return
      if (model.replaying) api.replay.stop() // a replay belongs to one timeframe
      const center = model.series.length ? model.barAtX(model.time.width / 2)?.t : null, follow = model.time.follow
      const prev = model.timeframe, prevBars = model.series.toArray()
      model.setTimeframe(tf); exhausted = false; invalidate()
      if (!loadHistory) return
      let bars
      try { bars = await loadHistory({ timeframe: tf, limit: 1000 }) } catch (e) {
        // could not load the new timeframe: go back to the old one with its bars, and tell the host
        if (!destroyed && model.timeframe === tf) { model.setTimeframe(prev); model.setHistory(prevBars); afterView() }
        emit('error', e); return
      }
      if (destroyed || model.timeframe !== tf) return
      model.setHistory(bars ?? [])
      // keep the same moment in the middle of the screen across timeframes
      for (let k = 0; !follow && center != null && k < 3 && model.series.length && model.series.first().t > center; k++) {
        try { bars = await loadHistory({ timeframe: tf, before: model.series.first().t, limit: 1000 }) } catch (e) { emit('error', e); break }
        if (destroyed || model.timeframe !== tf || !bars?.length) break
        model.merge(bars)
      }
      if (!follow && center != null) {
        model.time.right = model.series.indexAtTime(center) + model.time.width / 2 / model.time.spacing
        model.time.clamp(model.series.length)
      } else model.goLive()
      afterView()
    },
    setStudies(s) { model.setStudies(s); invalidate(); return api },
    /**
     * Shows the last `seconds` of time (1H, 1D, 1W...), switching to the finest timeframe that fits the width
     * with readable candles, like the range buttons people know from trading charts.
     */
    async showRange(seconds) {
      const w = model.time.width || 600
      const tf = Object.entries(TIMEFRAMES).find(([, step]) => seconds / step <= w / 4)?.[0] ?? '1day'
      if (tf !== model.timeframe) await api.setTimeframe(tf)
      if (destroyed) return
      const bars = seconds / TIMEFRAMES[tf]
      model.time.spacing = Math.max(model.time.minSpacing, Math.min(model.time.maxSpacing, w / bars))
      model.goLive(); afterView()
    },
    /** Replay: hide everything after a moment, then reveal it bar by bar. Live data keeps arriving underneath. */
    replay: {
      start(t) { const b = t == null ? model.barAtX(model.time.width / 2) : null; model.replayStart(t ?? b?.t); invalidate(); emit('replay', true) },
      step(n = 1) { const more = model.replayStep(n); invalidate(); emit('view', model.describe()); return more },
      play(barsPerSecond = 4) {
        clearInterval(player)
        player = setInterval(() => { if (!api.replay.step(1)) api.replay.pause() }, 1000 / barsPerSecond)
      },
      pause() { clearInterval(player); player = 0 },
      stop() { clearInterval(player); player = 0; model.replayStop(); afterView(); emit('replay', false) },
      get active() { return model.replaying },
      get playing() { return !!player }
    },
    /** The market to compare against: index bars on the current timeframe (see marketIndex in core/cause.js). */
    setReference(bars) { model.setReference(bars); invalidate(); return api },
    /** 'cause' (neutral candles, market vs alone) or 'direction' (classic up/down colours). */
    /** When the person last looked (unix s). The cause split then reads "since your last look". */
    setSeen(t) { model.seen = t ?? null; invalidate(); return api },
    setColors(mode) { model.colors = mode; invalidate(); return api },
    setTheme(theme) { model.theme = { ...model.theme, ...theme }; invalidate(); return api },
    /** Feed state shown on the chart: 'live' | 'connecting' | 'reconnecting' | 'offline'. */
    setStatus(state, note = '') { model.status.state = state; model.status.note = note; invalidate(); return api },
    resize,
    goLive() { model.goLive(); afterView() },
    zoom(f) { model.zoom(f); afterView() },
    pan(dx) { model.pan(dx); afterView() },
    /** What is on screen, as plain data (a copy): for tests and for AI agents. */
    describe: () => model.describe(),
    get timeframe() { return model.timeframe },
    on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return () => listeners.get(ev)?.delete(fn) },
    destroy() {
      if (destroyed) return
      destroyed = true
      ac.abort(); ro?.disconnect(); clearInterval(ticker); clearInterval(player); if (raf) cancelAnimationFrame(raf); raf = 0
      listeners.clear(); root.remove()
      for (const c of [base, over]) { c.width = 0; c.height = 0 } // frees the GPU backing store
    },
    get destroyed() { return destroyed }
  }
  resize()
  return api
}
