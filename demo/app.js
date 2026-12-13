import { createChart, TIMEFRAMES, THEME, DARK } from '/lib/chart.js'
import { connectFeed, fetchBars, Market } from './feed.js'

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
const info = await fetch('/api/symbols').then(r => r.json())
const ALL = info.symbols.map(s => s.symbol)
const state = {
  symbol: ALL.includes(params.get('symbol')) ? params.get('symbol') : ALL[0],
  timeframe: TIMEFRAMES[params.get('tf')] ? params.get('tf') : '1min',
  chaos: params.get('chaos') === '1',
  dark: params.get('theme') === 'dark',
  classic: false,
  studies: { market: true, moves: true, changes: true, ema: 0, bbands: false, rsi: false, gaps: true }
}
const counts = { ticks: 0, duplicate: 0, late: 0, insert: 0, invalid: 0 }
let chart = null, feed = null, market = null

const remember = () => { if (chart && !chart.destroyed) localStorage.setItem(`undertow.seen.${state.symbol}`, String(Math.floor(Date.now() / 1000))) }
addEventListener('pagehide', remember)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') remember() })

async function mount() {
  remember()
  feed?.close(); market?.stop(); chart?.destroy() // switching asset rebuilds from zero: destroy() runs every time
  for (const k in counts) counts[k] = 0
  const others = ALL.filter(s => s !== state.symbol)
  market = new Market(others, idx => chart.setReference(idx))
  chart = createChart($('chart'), {
    symbol: state.symbol, timeframe: state.timeframe, studies: state.studies,
    theme: state.dark ? DARK : THEME, colors: state.classic ? 'direction' : 'cause',
    // older pages and timeframe switches: the asset and its market load together
    loadHistory: async ({ timeframe, before, limit }) => {
      const [bars] = await Promise.all([fetchBars(state.symbol, timeframe, before, limit), market.load(timeframe, before, limit)])
      return bars
    }
  })
  chart.on('view', render)
  chart.on('error', e => console.warn(e))
  chart.setStatus('connecting')
  try {
    const [bars] = await Promise.all([fetchBars(state.symbol, state.timeframe, null, 1000), market.load(state.timeframe, null, 1000)])
    chart.setHistory(bars)
  } catch (e) { chart.setStatus('offline', e.message) }
  // "since you last looked": remembered per asset in this browser only
  const seen = +localStorage.getItem(`undertow.seen.${state.symbol}`) || null
  if (seen && Date.now() / 1000 - seen > 120) chart.setSeen(seen)
  feed = connectFeed(chart, { symbol: state.symbol, market, chaos: state.chaos, onTick: (_, r) => { counts.ticks++; if (r in counts) counts[r]++ } })
  sync(); render()
}

// ---- side panel, built only from chart.describe()
const pct = v => v == null ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
const short = s => s.split('/')[0]
const dur = s => s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.round(s % 3600 / 60)}m` : `${Math.floor(s / 86400)}d ${Math.round(s % 86400 / 3600)}h`
const when = t => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const fmtP = p => p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 2 }) : p >= 1 ? p.toFixed(3) : p.toFixed(5)
function bar(v, max, cls) {
  if (v == null) return '<div class="track"></div>'
  const w = Math.min(50, Math.abs(v) / max * 50)
  return `<div class="track"><i class="${cls}" style="left:${v >= 0 ? 50 : 50 - w}%;width:${Math.max(w, 0.6)}%"></i></div>`
}
function render() {
  if (!chart) return
  const d = chart.describe(), name = short(state.symbol)
  $('sym').textContent = state.symbol
  const feedTxt = { live: 'live', delayed: `delayed ${d.lastTickAgeS}s`, reconnecting: 'reconnecting', connecting: 'connecting', offline: 'offline' }[d.feed] ?? d.feed
  $('feed').textContent = feedTxt; $('feed').className = `chip ${d.feed === 'live' ? 'live' : 'warn'}`
  if (!d.bars) return
  $('price').textContent = fmtP(d.close)
  $('range').textContent = `${pct(d.changePct)} on screen · ${when(d.from)} → ${when(d.to)}`
  const s = d.since
  $('sinceTitle').textContent = s.kind === 'pin' ? `Since your pin, ${when(s.t)}` : s.kind === 'seen' ? `Since you last looked, ${when(s.t)}` : 'Across the screen'
  $('sinceDur').textContent = dur(d.to - s.t)
  if (s.market == null) {
    $('verdict').textContent = 'Not enough market data for this range yet.'
    $('split').innerHTML = ''
  } else {
    const max = Math.max(Math.abs(s.total), Math.abs(s.market), Math.abs(s.own), 0.01)
    $('verdict').innerHTML = s.cause === 'market' ? `Mostly the <span style="color:var(--market)">market</span>.`
      : s.cause === 'own' ? `Mostly <span style="color:var(--own)">${name} on its own</span>.` : `Both: the market and ${name} itself.`
    $('split').innerHTML = `<span><span class="sw n"></span>${name} moved</span>${bar(s.total, max, 'n')}<span>${pct(s.total)}</span>`
      + `<span><span class="sw m"></span>Market</span>${bar(s.market, max, 'm')}<span style="color:var(--market)">${pct(s.market)}</span>`
      + `<span><span class="sw o"></span>${name} alone</span>${bar(s.own, max, 'o')}<span style="color:var(--own)">${pct(s.own)}</span>`
  }
  $('model').textContent = d.market.beta == null ? 'Market model: waiting for enough overlapping history.'
    : `Market = median move of the other ${ALL.length - 1} coins. ${name} moves ${d.market.beta}× the market (fit ${Math.round(d.market.fit * 100)}%, ${d.market.samples} bars). An estimate from history, not a forecast.`
  const mv = [...d.moves].reverse().slice(0, 8)
  $('mvn').textContent = d.moves.length ? `${d.moves.length}` : ''
  $('moves').innerHTML = mv.length ? mv.map(m => {
    const c = m.cause === 'market' ? 'm' : m.cause === 'own' ? 'o' : 'n'
    const who = m.cause === 'market' ? 'market' : m.cause === 'own' ? `${name} alone` : m.cause === 'both' ? 'both' : ''
    return `<div class="mv"><span class="sw ${c}"></span><b>${pct(m.pct)}</b><span>${who}${m.open ? ' · running' : ''}</span><span>${dur(m.to - m.from)}</span></div>`
  }).join('') : '<p class="dim">No swing big enough for this zoom.</p>'
  $('changes').innerHTML = d.changes?.length ? [...d.changes].reverse().slice(0, 5).map(c =>
    `<div class="mv" style="grid-template-columns:76px 1fr auto"><b>${when(c.t).split(', ').pop()}</b><span>${c.what}</span><span>${c.sure}</span></div>`).join('')
    : '<p class="dim">No change in behaviour on screen.</p>'
  $('data').innerHTML = `<dt>Feed</dt><dd>${info.feed === 'simulated' ? 'simulated (no API key)' : 'Twelve Data'}</dd>`
    + `<dt>Ticks received</dt><dd>${counts.ticks}</dd><dt>Duplicates ignored</dt><dd>${counts.duplicate}</dd>`
    + `<dt>Late (older bar fixed)</dt><dd>${counts.late}</dd><dt>Holes filled late</dt><dd>${counts.insert}</dd>`
    + `<dt>Gaps on screen</dt><dd>${d.gaps.length ? d.gaps.map(g => `${dur(g.to - g.from)} at ${when(g.from)}`).join(', ') : 'none'}</dd>`
  $('agent').textContent = JSON.stringify(d, null, 1)
  $('counts').textContent = `ticks ${counts.ticks} · duplicates ignored ${counts.duplicate}`
}
setInterval(render, 1000)

// ---- controls
function sync() {
  const q = new URLSearchParams({ symbol: state.symbol, tf: state.timeframe, ...(state.chaos ? { chaos: '1' } : {}), ...(state.dark ? { theme: 'dark' } : {}) })
  history.replaceState(null, '', `?${q}`)
  for (const b of $('syms').children) b.setAttribute('aria-pressed', String(b.dataset.s === state.symbol))
  for (const b of $('tfs').children) b.setAttribute('aria-pressed', String(b.dataset.tf === state.timeframe))
  $('chaos').setAttribute('aria-pressed', String(state.chaos))
  $('theme').setAttribute('aria-pressed', String(state.dark)); document.documentElement.dataset.theme = state.dark ? 'dark' : 'light'
  $('colors').setAttribute('aria-pressed', String(state.classic))
}
for (const s of ALL) {
  const b = document.createElement('button'); b.textContent = short(s); b.dataset.s = s
  b.onclick = () => { if (state.symbol !== s) { state.symbol = s; mount() } }
  $('syms').append(b)
}
for (const tf of Object.keys(TIMEFRAMES)) {
  const b = document.createElement('button'); b.textContent = tf.replace('min', 'm').replace('1day', '1D'); b.dataset.tf = tf
  b.onclick = async () => { state.timeframe = tf; sync(); await chart.setTimeframe(tf); render() }
  $('tfs').append(b)
}
for (const b of $('studies').children) b.onclick = () => {
  const k = b.dataset.s, on = b.getAttribute('aria-pressed') !== 'true'
  b.setAttribute('aria-pressed', String(on)); state.studies[k] = k === 'ema' ? (on ? 20 : 0) : on
  chart.setStudies({ [k]: state.studies[k] }); render()
}
$('chaos').onclick = () => { state.chaos = !state.chaos; mount() }
$('theme').onclick = () => { state.dark = !state.dark; sync(); chart.setTheme(state.dark ? DARK : THEME) }
$('colors').onclick = () => { state.classic = !state.classic; sync(); chart.setColors(state.classic ? 'direction' : 'cause') }
document.fonts?.ready.then(() => chart?.resize())
mount()
