import { createChart, TIMEFRAMES } from '../lib/chart.js'
import { connectFeed, loadHistory } from './feed.js'

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
const state = {
  symbol: params.get('symbol') || 'BTC/USD',
  timeframe: params.get('tf') || '1min',
  chaos: params.get('chaos') === '1',
  studies: { ema: 20, bbands: false, rsi: false, moves: true, gaps: true }
}

let chart = null, feed = null
const counts = { ticks: 0, duplicate: 0, late: 0, insert: 0 }

async function mount() {
  feed?.close(); chart?.destroy() // switching symbol rebuilds cleanly: exercises destroy() every time
  chart = createChart($('chart'), { timeframe: state.timeframe, studies: state.studies, loadHistory: loadHistory(state.symbol) })
  chart.on('view', d => { if ($('agent').style.display === 'block') $('agent').textContent = JSON.stringify(d, null, 2) })
  chart.on('error', e => console.warn(e))
  chart.setStatus('connecting')
  try { chart.setHistory(await loadHistory(state.symbol)({ timeframe: state.timeframe, limit: 1000 })) }
  catch (e) { chart.setStatus('offline', e.message) }
  feed = connectFeed(chart, { symbol: state.symbol, chaos: state.chaos, onTick: (_, r) => { counts.ticks++; if (r in counts) counts[r]++ } })
  sync()
}

function sync() {
  const q = new URLSearchParams({ symbol: state.symbol, tf: state.timeframe, ...(state.chaos ? { chaos: '1' } : {}) })
  history.replaceState(null, '', `?${q}`)
  for (const b of $('tfs').children) b.setAttribute('aria-pressed', String(b.dataset.tf === state.timeframe))
  $('chaos').setAttribute('aria-pressed', String(state.chaos))
}

const r = await fetch('/api/symbols').then(r => r.json())
$('feedinfo').textContent = r.feed === 'simulated' ? 'simulated feed (no API key on this server)' : 'live data: Twelve Data'
for (const s of r.symbols) $('symbol').add(new Option(s.symbol, s.symbol, false, s.symbol === state.symbol))
$('symbol').onchange = e => { state.symbol = e.target.value; mount() }
for (const tf of Object.keys(TIMEFRAMES)) {
  const b = document.createElement('button'); b.textContent = tf.replace('min', 'm').replace('1day', '1D'); b.dataset.tf = tf
  b.onclick = async () => { state.timeframe = tf; sync(); await chart.setTimeframe(tf) }
  $('tfs').append(b)
}
for (const b of $('studies').children) b.onclick = () => {
  const k = b.dataset.s, on = b.getAttribute('aria-pressed') !== 'true'
  b.setAttribute('aria-pressed', String(on)); state.studies[k] = k === 'ema' ? (on ? 20 : 0) : on
  chart.setStudies({ [k]: state.studies[k] })
}
$('chaos').onclick = () => { state.chaos = !state.chaos; mount() }
$('describe').onclick = () => {
  const on = $('agent').style.display !== 'block'
  $('agent').style.display = on ? 'block' : 'none'; $('describe').setAttribute('aria-pressed', String(on))
  if (on) $('agent').textContent = JSON.stringify(chart.describe(), null, 2)
}
setInterval(() => { $('stats').textContent = `ticks ${counts.ticks} · duplicates ignored ${counts.duplicate} · late ${counts.late} · holes filled ${counts.insert}` }, 1000)
mount()
