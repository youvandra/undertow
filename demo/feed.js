// Glue between the demo backend and the chart. Not part of the library: a host app would write its own.
// One SSE connection carries the asset and the other assets (for the market index).
// Reconnect contract: on every reconnect, backfill the newest page via history, then keep pushing ticks.
// The chart's merge/push rules make overlap, duplicates and reordering harmless.

import { Series, TIMEFRAMES, marketIndex } from '/lib/chart.js'

/** low = background data (the market): the server serves it after what the user is looking at, from a longer cache. */
export async function fetchBars(symbol, timeframe, before, limit = 500, low = false) {
  const q = new URLSearchParams({ symbol, timeframe, limit: String(limit), ...(before ? { before: String(before) } : {}), ...(low ? { priority: 'low' } : {}) })
  const r = await fetch(`/api/history?${q}`), j = await r.json()
  if (!r.ok) throw new Error(j.error || `history ${r.status}`)
  return j.bars
}

/** The market for one asset: the other assets' bars, kept with the same Series rules, folded into an index. */
export class Market {
  constructor(symbols, onChange) { this.symbols = symbols; this.onChange = onChange; this.reset('1min'); this.timer = 0 }
  reset(tf) { this.tf = tf; this.series = new Map(this.symbols.map(s => [s, new Series(TIMEFRAMES[tf])])) }
  async load(tf, before, limit) {
    if (!before) this.reset(tf)
    const pages = await Promise.all(this.symbols.map(s => fetchBars(s, tf, before, limit, true).catch(() => [])))
    if (tf !== this.tf) return
    this.symbols.forEach((s, k) => this.series.get(s).merge(pages[k]))
    this.emit(true)
  }
  push(symbol, price, t) { this.series.get(symbol)?.applyTick(price, t); this.emit(false) }
  emit(now) { // at most once a second: the index is rebuilt from scratch (cheap, and it can never drift)
    if (now) { clearTimeout(this.timer); this.timer = 0; return this.onChange(marketIndex([...this.series.values()].map(s => s.toArray()))) }
    if (!this.timer) this.timer = setTimeout(() => { this.timer = 0; this.emit(true) }, 1000)
  }
  stop() { clearTimeout(this.timer) }
}

export function connectFeed(chart, { symbol, market, chaos = false, onTick, onOther, onState } = {}) {
  let es = null, closed = false, everOpen = false, retry = 0
  const set = (s, note) => { chart.setStatus(s, note); onState?.(s) }
  const open = () => {
    if (closed) return
    set(everOpen ? 'reconnecting' : 'connecting', chaos ? 'chaos feed' : '')
    const symbols = [symbol, ...(market?.symbols ?? [])].join(',')
    es = new EventSource(`/api/stream?${new URLSearchParams({ symbols, ...(chaos ? { chaos: '1' } : {}) })}`)
    es.addEventListener('hello', async () => {
      const again = everOpen; everOpen = true; retry = 0
      if (again) { // backfill what we missed while disconnected
        try { chart.merge(await fetchBars(symbol, chart.timeframe, null, 120), { fresh: true }) } catch {}
        market?.load(chart.timeframe, null, 1000).catch(() => {})
      }
      set('live', chaos ? 'chaos feed' : '')
    })
    es.onmessage = e => {
      const t = JSON.parse(e.data)
      if (t.symbol === symbol) onTick?.(t, chart.push(t))
      else { market?.push(t.symbol, t.price, t.t); onOther?.(t) }
    }
    es.onerror = () => {
      set('reconnecting', chaos ? 'chaos feed' : '')
      if (es.readyState === EventSource.CLOSED) { es.close(); setTimeout(open, Math.min(10_000, 1500 * ++retry)) }
    }
  }
  open()
  return { close() { closed = true; es?.close() } }
}
