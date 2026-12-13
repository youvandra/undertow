// Glue between the demo backend and the chart. Not part of the library: a host app would write its own.
// It shows the reconnect contract: on every (re)connect, backfill the newest page via history, then
// let live ticks continue. The chart's merge/push rules make overlap and duplicates harmless.

export const loadHistory = symbol => async ({ timeframe, before, limit }) => {
  const q = new URLSearchParams({ symbol, timeframe, limit: String(limit ?? 500), ...(before ? { before: String(before) } : {}) })
  const r = await fetch(`/api/history?${q}`)
  const j = await r.json()
  if (!r.ok) throw new Error(j.error || `history ${r.status}`)
  return j.bars
}

export function connectFeed(chart, { symbol, chaos = false, onTick } = {}) {
  let es = null, closed = false, everOpen = false
  const load = loadHistory(symbol)
  const open = () => {
    if (closed) return
    chart.setStatus(everOpen ? 'reconnecting' : 'connecting')
    es = new EventSource(`/api/stream?${new URLSearchParams({ symbol, ...(chaos ? { chaos: '1' } : {}) })}`)
    es.addEventListener('hello', async () => {
      const again = everOpen; everOpen = true
      if (again) { // backfill what we missed while disconnected
        try { chart.merge(await load({ timeframe: chart.timeframe, limit: 120 })) } catch {}
      }
      chart.setStatus('live', chaos ? 'chaos mode' : '')
    })
    es.onmessage = e => { const t = JSON.parse(e.data); const r = chart.push(t); onTick?.(t, r) }
    es.onerror = () => {
      chart.setStatus('reconnecting', chaos ? 'chaos mode' : '')
      // EventSource retries by itself (retry: 1500). If the browser gave up, reopen.
      if (es.readyState === EventSource.CLOSED) { es.close(); setTimeout(open, 1500) }
    }
  }
  open()
  return { close() { closed = true; es?.close() } }
}
