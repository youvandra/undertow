// Demo backend, zero dependencies. It exists for one reason the library cannot solve client-side:
// the Twelve Data key must never reach the browser. So the server holds the key, keeps ONE upstream
// WebSocket, and serves history pages and a Server-Sent Events stream to any number of charts.
//
//   GET /api/history?symbol=BTC/USD&timeframe=1min&before=<unix s>&limit=500
//   GET /api/stream?symbol=BTC/USD[&chaos=1]      SSE: {symbol, price, t}
//   GET /api/symbols, /healthz, and the static demo.
//
// FEED=sim (or no key) runs a labelled simulated market so the demo works offline.
// chaos=1 deliberately duplicates, reorders, drops and disconnects, to show the chart survives it.

import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { join, extname, normalize, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TIMEFRAMES, Series } from '../lib/core/series.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
if (existsSync(join(ROOT, '.env'))) for (const line of readFileSync(join(ROOT, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
}
const KEY = process.env.TWELVE_DATA_API_KEY || ''
const SIM = process.env.FEED === 'sim' || !KEY
const PORT = +(process.env.PORT || 8787)
const SYMBOLS = (process.env.SYMBOLS || 'BTC/USD,ETH/USD,SOL/USD,XRP/USD,DOGE/USD').split(',').map(s => s.trim()).filter(Boolean)
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// ---------- live prices fan-out
const subscribers = new Set() // { symbol, send(tick), chaos }
const lastPrice = new Map()
let upstream = 'connecting', lastUpstreamTick = 0
function publish(symbol, price, t) {
  lastPrice.set(symbol, { price, t }); lastUpstreamTick = Date.now()
  if (!SIM) feedBases(symbol, price, t)
  sim1m.get(symbol)?.applyTick(price, t)
  for (const s of subscribers) if (s.symbols.has(symbol)) s.send({ symbol, price, t })
}

// ---------- real feed: one Twelve Data WebSocket with heartbeat and backoff
function connectTwelveData(attempt = 0) {
  const ws = new WebSocket(`wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(KEY)}`)
  let hb
  ws.onopen = () => {
    upstream = 'live'; attempt = 0; log('twelve data ws open')
    ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: SYMBOLS.join(',') } }))
    hb = setInterval(() => ws.send(JSON.stringify({ action: 'heartbeat' })), 10_000)
  }
  ws.onmessage = e => {
    let m; try { m = JSON.parse(e.data) } catch { return }
    if (m.event === 'price' && Number.isFinite(+m.price)) publish(m.symbol, +m.price, +m.timestamp || Date.now() / 1000)
    else if (m.event === 'subscribe-status' && m.fails?.length) {
      log('subscribe fails', JSON.stringify(m.fails))
      for (const f of m.fails) polled.add(f.symbol)
      startPolling()
    }
  }
  ws.onclose = () => {
    clearInterval(hb); upstream = 'reconnecting'
    const wait = Math.min(30_000, 1000 * 2 ** attempt)
    log(`twelve data ws closed, retry in ${wait} ms`)
    setTimeout(() => connectTwelveData(attempt + 1), wait)
  }
  ws.onerror = () => {}
}

// ---------- simulated feed (clearly labelled as such in /api/symbols and the UI)
const sim1m = new Map()
function startSim() {
  // A common market factor plus each coin's own noise, so "market vs alone" has something real to find.
  // SOL gets one rally of its own 2 hours ago; DOGE one own drop yesterday. Everything else follows the market.
  upstream = 'live'
  const start = { 'BTC/USD': 101000, 'ETH/USD': 3900, 'SOL/USD': 210, 'XRP/USD': 2.3, 'DOGE/USD': 0.41 }
  const betas = { 'BTC/USD': 0.9, 'ETH/USD': 1.15, 'SOL/USD': 1.4, 'XRP/USD': 1.05, 'DOGE/USD': 1.5 }
  const shock = t => { const x = Math.sin(t * 12.9898 + 78.233) * 43758.5453; return (x - Math.floor(x)) - 0.5 } // same for every coin at t
  const now = Math.floor(Date.now() / 1000)
  const own = (sym, t) => sym === 'SOL/USD' && t > now - 2.5 * 3600 && t < now - 1.8 * 3600 ? 0.0011
    : sym === 'DOGE/USD' && t > now - 26 * 3600 && t < now - 24 * 3600 ? -0.0009 : 0
  const prices = new Map()
  for (const sym of SYMBOLS) {
    const s = new Series(60); sim1m.set(sym, s)
    let p = start[sym] ?? 100, seed = [...sym].reduce((a, c) => a + c.charCodeAt(0), 0)
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, beta = betas[sym] ?? 1
    const hist = []
    for (let t = now - 60 * 60 * 24 * 14; t < now; t += 60) { // two weeks of 1min bars
      const o = p, vol = 0.0011 * (1.4 + Math.sin(t / 7200))
      p *= 1 + beta * shock(t) * vol * 2 + (rnd() - 0.5) * vol * 1.1 + own(sym, t) + Math.sin(t / 50000) * 0.00015
      // a 7-minute outage 3 hours ago, like real feeds have: the chart must show it, not bridge it
      if (t > now - 3 * 3600 && t <= now - 3 * 3600 + 420) continue
      hist.push({ t, o, h: Math.max(o, p) * (1 + rnd() * vol / 2), l: Math.min(o, p) * (1 - rnd() * vol / 2), c: p })
    }
    s.setHistory(hist)
    prices.set(sym, { p, beta })
  }
  setInterval(() => {
    const t = Date.now() / 1000, m = (Math.random() - 0.5) * 0.0007
    for (const [sym, x] of prices) { x.p *= 1 + x.beta * m + (Math.random() - 0.5) * 0.0004; publish(sym, +x.p.toPrecision(8), t) }
  }, 1000)
}

// Symbols the key may not stream (free plans stream a few trial symbols only) get their price from REST
// /price, all in one request every POLL_S seconds. That costs one credit per symbol, inside the same budget.
const polled = new Set(), POLL_S = +(process.env.POLL_S || 120)
let pollTimer = 0
function startPolling() {
  if (pollTimer || !polled.size) return
  const poll = async () => {
    try {
      await credit(polled.size, true)
      const u = new URL('https://api.twelvedata.com/price')
      u.search = new URLSearchParams({ symbol: [...polled].join(','), apikey: KEY })
      const j = await (await fetch(u)).json(), now = Date.now() / 1000
      for (const sym of polled) {
        const v = polled.size === 1 ? j : j[sym]
        if (v && Number.isFinite(+v.price)) publish(sym, +v.price, now)
      }
    } catch (e) { log('poll failed', e.message) }
  }
  poll(); pollTimer = setInterval(poll, POLL_S * 1000)
}

// ---------- history: Twelve Data /time_series, cached, within a credit budget
const cache = new Map()
const CREDITS = +(process.env.CREDITS_PER_MIN || 8)
let window0 = 0, used = 0
// Credits go to what a person is waiting for first: a low-priority request (market pages, polling) waits while a
// normal one is queued, and never takes the last credit of the minute.
let waitingHigh = 0
async function credit(n = 1, low = false) {
  if (!low) waitingHigh++
  try {
    for (;;) {
      const now = Date.now()
      if (now - window0 >= 60_000) { window0 = now; used = 0 }
      const room = CREDITS - used - (low ? 1 : 0)
      if ((!low || waitingHigh === 0) && n <= room) { used += n; return }
      await new Promise(r => setTimeout(r, low ? 1000 : Math.min(1000, 60_000 - (now - window0) + 50)))
    }
  } finally { if (!low) waitingHigh-- }
}
// Live bases: per symbol, 1min, 5min and 1day are loaded once (5,000 bars each) and then kept current by the live
// ticks, so the latest page costs no credit after the first load. 15min, 1h and 4h are built from 5min.
// Older pages (`before`) still go to Twelve Data, through the cache.
const BASE_OF = { '1min': '1min', '5min': '5min', '15min': '5min', '1h': '5min', '4h': '5min', '1day': '1day' }
const bases = new Map() // `${symbol}|${base}` -> { series, at, loading }
const REFRESH_MS = 20 * 60_000 // reload a base this old (covers ticks missed while the upstream socket was down)
async function liveBase(symbol, base, low) {
  const k = `${symbol}|${base}`, b = bases.get(k)
  if (b?.series && Date.now() - b.at < REFRESH_MS) return b.series
  if (b?.loading) return b.loading
  const loading = fetchHistory(symbol, base, null, 5000, low).then(bars => {
    const series = b?.series ?? new Series(TIMEFRAMES[base])
    series.merge(bars)
    bases.set(k, { series, at: Date.now() }); return series
  }).catch(e => {
    // keep serving the old series and try again in a minute, instead of refetching on every request
    if (b?.series) { bases.set(k, { series: b.series, at: Date.now() - REFRESH_MS + 60_000 }); return b.series }
    bases.delete(k); throw e
  })
  bases.set(k, { ...b, loading }); return loading
}
function feedBases(symbol, price, t) {
  for (const base of ['1min', '5min', '1day']) bases.get(`${symbol}|${base}`)?.series?.applyTick(price, t)
}
function aggregate(bars, step) {
  const out = []
  for (const b of bars) {
    const t = Math.floor(b.t / step) * step, last = out[out.length - 1]
    if (last && last.t === t) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c } else out.push({ ...b, t })
  }
  return out
}
// Warm the default view (5min, every symbol) in the background, so the first visitor does not wait for credits.
function warm(syms = SYMBOLS) {
  if (SIM) return
  for (const sym of syms) liveBase(sym, '5min', true).catch(() => setTimeout(() => warm([sym]), 65_000)) // 429: next minute
}

async function history(symbol, tf, before, limit, low = false) {
  if (SIM || before) return fetchHistory(symbol, tf, before, limit, low)
  const base = BASE_OF[tf], series = await liveBase(symbol, base, low)
  const bars = base === tf ? series.toArray() : aggregate(series.toArray(), TIMEFRAMES[tf])
  return bars.slice(-limit)
}

const fmtUTC = t => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ')

async function fetchHistory(symbol, tf, before, limit, low = false) {
  const step = TIMEFRAMES[tf]
  if (SIM) {
    const s = sim1m.get(symbol); if (!s) throw Object.assign(new Error(`unknown symbol ${symbol}`), { code: 404 })
    const out = [], base = s.toArray()
    for (const b of base) {
      const t = Math.floor(b.t / step) * step, last = out[out.length - 1]
      if (last && last.t === t) { last.h = Math.max(last.h, b.h); last.l = Math.min(last.l, b.l); last.c = b.c } else out.push({ ...b, t })
    }
    const end = before ? out.findIndex(b => b.t >= before) : -1
    const upto = end < 0 ? out.length : end
    return out.slice(Math.max(0, upto - limit), upto)
  }
  const key = `${symbol}|${tf}|${before || 'latest'}|${limit}`, hit = cache.get(key)
  if (hit && (before || Date.now() - hit.at < (low ? 600_000 : 45_000))) return hit.bars // latest pages: 45 s (10 min for the market, whose newest prices come from the feed)
  const w0 = Date.now(); await credit(1, low); const waited = Date.now() - w0
  const u = new URL('https://api.twelvedata.com/time_series')
  u.search = new URLSearchParams({ symbol, interval: tf, outputsize: String(limit), timezone: 'UTC', order: 'ASC', apikey: KEY, ...(before ? { end_date: fmtUTC(before - 1) } : {}) })
  const f0 = Date.now(), r = await fetch(u), j = await r.json()
  log(`history ${symbol} ${tf}${before ? ' older' : ''}${low ? ' (market)' : ''}: queued ${waited} ms, twelve data ${Date.now() - f0} ms${j.status === 'error' ? ` error ${j.code}` : ''}`)
  if (j.status === 'error') {
    if (j.code === 400 && /no data/i.test(j.message)) return []
    throw Object.assign(new Error(j.message), { code: j.code === 429 ? 429 : 502 })
  }
  const bars = (j.values || []).map(v => ({ t: Date.parse(v.datetime.replace(' ', 'T') + 'Z') / 1000, o: +v.open, h: +v.high, l: +v.low, c: +v.close }))
    .filter(b => !before || b.t < before).sort((a, b) => a.t - b.t)
  cache.set(key, { at: Date.now(), bars })
  if (cache.size > 500) cache.delete(cache.keys().next().value)
  return bars
}

// ---------- http
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8', '.ts': 'text/plain; charset=utf-8' }
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(body)) }

const server = http.createServer(async (req, res) => {
  secure(res)
  const url = new URL(req.url, 'http://x'), q = url.searchParams
  try {
    if (url.pathname === '/healthz') return json(res, 200, { ok: true, feed: SIM ? 'sim' : 'twelvedata', upstream, last_tick_age_s: lastUpstreamTick ? Math.round((Date.now() - lastUpstreamTick) / 1000) : null })
    if (url.pathname === '/api/symbols') return json(res, 200, { feed: SIM ? 'simulated' : 'twelvedata', symbols: SYMBOLS.map(s => ({ symbol: s, last: lastPrice.get(s) ?? null, live: SIM || !polled.has(s), pollSeconds: polled.has(s) ? POLL_S : null })), timeframes: Object.keys(TIMEFRAMES) })
    if (url.pathname === '/api/history') {
      const symbol = q.get('symbol') || SYMBOLS[0], tf = q.get('timeframe') || '1min'
      if (!SYMBOLS.includes(symbol)) return json(res, 404, { error: `unknown symbol ${symbol}; use one of ${SYMBOLS.join(', ')}` })
      if (!TIMEFRAMES[tf]) return json(res, 400, { error: `unknown timeframe ${tf}; use one of ${Object.keys(TIMEFRAMES).join(', ')}` })
      const limit = Math.min(5000, Math.max(1, +(q.get('limit') || 500))), before = q.get('before') ? +q.get('before') : null
      return json(res, 200, { symbol, timeframe: tf, bars: await history(symbol, tf, before, limit, q.get('priority') === 'low') })
    }
    if (url.pathname === '/api/stream') {
      const list = (q.get('symbols') || q.get('symbol') || SYMBOLS[0]).split(',').filter(s => SYMBOLS.includes(s))
      if (!list.length) return json(res, 404, { error: `unknown symbols; use any of ${SYMBOLS.join(', ')}` })
      return stream(req, res, list, q.get('chaos') === '1')
    }
    // static files: the demo at /, the library itself under /lib
    let path = url.pathname === '/' ? '/demo/index.html' : url.pathname
    path = normalize(path).replace(/^(\.\.[/\\])+/, '')
    if (!/^\/(demo|lib)\//.test(path) && path !== '/README.md') return json(res, 404, { error: 'not found' })
    const body = await readFile(join(ROOT, path))
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream', 'cache-control': 'no-cache' })
    res.end(body)
  } catch (e) {
    if (e.code === 'ENOENT') return json(res, 404, { error: 'not found' })
    json(res, typeof e.code === 'number' ? e.code : 500, { error: e.message })
  }
})

// Security headers on every answer: scripts only from this site, no framing, no sniffing.
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com", "img-src 'self' data:", "connect-src 'self'",
  "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'", "form-action 'none'"
].join('; ')
function secure(res) {
  res.setHeader('content-security-policy', CSP)
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('x-frame-options', 'DENY')
  res.setHeader('referrer-policy', 'no-referrer')
}

// Live connections per visitor: at most STREAMS_PER_VISITOR. Behind a proxy (TRUST_PROXY=1) the visitor is the
// last X-Forwarded-For address (the one our proxy appended; earlier ones are client-supplied); IPv6 visitors are keyed by their /64, since one device can hold many addresses.
const STREAMS_PER_VISITOR = +(process.env.STREAMS_PER_VISITOR || 30)
const streamsBy = new Map()
function visitor(req) {
  const ip = (process.env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() : '') || req.socket.remoteAddress || '?'
  return ip.includes(':') && !ip.startsWith('::ffff:') ? ip.split(':').slice(0, 4).join(':') + '::/64' : ip.replace(/^::ffff:/, '')
}

function stream(req, res, symbols, chaos) {
  const who = visitor(req), open = streamsBy.get(who) ?? 0
  if (open >= STREAMS_PER_VISITOR) return json(res, 429, { error: `too many live connections from one visitor (max ${STREAMS_PER_VISITOR})` })
  streamsBy.set(who, open + 1)
  req.on('close', () => { const n = (streamsBy.get(who) ?? 1) - 1; if (n > 0) streamsBy.set(who, n); else streamsBy.delete(who) })
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  res.write(`retry: 1500\nevent: hello\ndata: ${JSON.stringify({ symbols, feed: SIM ? 'simulated' : 'twelvedata', chaos })}\n\n`)
  const write = t => res.write(`data: ${JSON.stringify(t)}\n\n`)
  const timers = new Set()
  let blackoutUntil = 0
  const sub = {
    symbols: new Set(symbols), chaos,
    send(t) {
      if (!chaos) return write(t)
      if (Date.now() < blackoutUntil) return // missing interval
      const r = Math.random()
      if (r < 0.1) { write(t); write(t) } // duplicate
      else if (r < 0.2) { const id = setTimeout(() => { timers.delete(id); write(t) }, 2500); timers.add(id) } // arrives late, out of order
      else write(t)
    }
  }
  subscribers.add(sub)
  const ping = setInterval(() => res.write(': ping\n\n'), 15_000)
  if (chaos) {
    // every ~40 s: drop the connection (client must reconnect and backfill); sometimes black out 90 s first
    const kill = setTimeout(() => res.end(), 30_000 + Math.random() * 20_000); timers.add(kill)
    if (Math.random() < 0.5) { const b = setTimeout(() => { blackoutUntil = Date.now() + 90_000 }, 5_000); timers.add(b) }
  }
  req.on('close', () => { subscribers.delete(sub); clearInterval(ping); for (const t of timers) clearTimeout(t) })
}

if (SIM) startSim(); else { connectTwelveData(); setTimeout(warm, 1500) }
server.listen(PORT, process.env.HOST || undefined, () => log(`undertow on http://${process.env.HOST || "localhost"}:${PORT} (${SIM ? 'SIMULATED feed' : 'Twelve Data feed'}, symbols ${SYMBOLS.join(' ')})`))
