// The demo app: it talks to the library only through its public API (createChart + the returned object).
import { createChart, TIMEFRAMES, THEME, DARK } from '/lib/chart.js'
import { connectFeed, fetchBars, Market } from './feed.js'

const $ = id => document.getElementById(id)
const params = new URLSearchParams(location.search)
const info = await fetch('/api/symbols').then(r => r.json())
const ALL = info.symbols.map(s => s.symbol)
const NAMES = { BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP', DOGE: 'Dogecoin' }
const short = s => s.split('/')[0]
const logo = s => `/demo/logos/${short(s).toLowerCase()}.png`
const title = s => `${NAMES[short(s)] ?? short(s)} / US Dollar`
const RANGES = { '1H': 3600, '6H': 21600, '1D': 86400, '1W': 604800, '1M': 2592000 }
const LAYERS = [
  ['market', 'Market path', 'var(--market)'], ['moves', 'Moves', 'var(--ink)'], ['changes', 'Behaviour changes', 'var(--ink3)'],
  ['ema', 'EMA 20', '#7650D8'], ['bbands', 'Bollinger 20 2', '#5E7A1F'], ['rsi', 'RSI 14', '#B23A86']
]
const state = {
  symbol: ALL.includes(params.get('symbol')) ? params.get('symbol') : ALL[0],
  timeframe: TIMEFRAMES[params.get('tf')] ? params.get('tf') : '5min',
  chaos: params.get('chaos') === '1', dark: params.get('theme') === 'dark', classic: false, panel: 'story', range: null,
  studies: { market: true, moves: true, changes: true, ema: 0, bbands: false, rsi: false, gaps: true }
}
const counts = { ticks: 0, duplicate: 0, late: 0, insert: 0 }
const lastPrices = new Map(info.symbols.map(s => [s.symbol, s.last?.price]))
let chart = null, feed = null, market = null
const savedLines = JSON.parse(localStorage.getItem('undertow.lines') || '{}')
let toastTimer = 0
function toast(msg) { $('toast').textContent = msg; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true }, 5000) }

const remember = () => { if (chart && !chart.destroyed) localStorage.setItem(`undertow.seen.${state.symbol}`, String(Math.floor(Date.now() / 1000))) }
addEventListener('pagehide', remember)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') remember() })

async function mount() {
  remember()
  feed?.close(); market?.stop(); chart?.destroy() // switching asset rebuilds from zero, so destroy() runs every time
  for (const k in counts) counts[k] = 0
  $('replay').hidden = true; $('rPlay').textContent = 'Play'
  market = new Market(ALL.filter(s => s !== state.symbol), idx => chart.setReference(idx))
  chart = createChart($('chart'), {
    symbol: state.symbol, title: title(state.symbol), timeframe: state.timeframe, studies: state.studies,
    theme: state.dark ? DARK : THEME, colors: state.classic ? 'direction' : 'cause',
    // the asset first; the market (4 more requests on a tight credit budget) fills in behind it
    loadHistory: async ({ timeframe, before, limit }) => { const own = fetchBars(state.symbol, timeframe, before, limit); market.load(timeframe, before, limit).catch(() => {}); return own }
  })
  chart.on('view', render)
  chart.on('replay', on => { $('replay').hidden = !on; $('rep').setAttribute('aria-pressed', String(on)); if (!on) $('rPlay').textContent = 'Play'; render() })
  chart.on('error', e => console.warn(e))
  chart.on('tool', t => $('lineBtn').setAttribute('aria-pressed', String(t === 'line')))
  chart.on('lines', () => render())
  chart.on('alert', a => {
    toast(`${short(state.symbol)} crossed ${fmtP(a.price)} ${a.direction === 'up' ? 'upward' : 'downward'}`)
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('Undertow alert', { body: `${state.symbol} crossed ${fmtP(a.price)}` })
  })
  for (const l of savedLines[state.symbol] ?? []) chart.addLine(l.price, l.kind)
  chart.setStatus('connecting'); sync()
  try { chart.setHistory(await fetchBars(state.symbol, state.timeframe, null, 1000)) } catch (e) { chart.setStatus('offline', e.message) }
  market.load(state.timeframe, null, 1000).catch(() => {})
  const seen = +localStorage.getItem(`undertow.seen.${state.symbol}`) || null
  if (seen && Date.now() / 1000 - seen > 120) chart.setSeen(seen)
  feed = connectFeed(chart, {
    symbol: state.symbol, market, chaos: state.chaos,
    onTick: (t, r) => { counts.ticks++; if (r in counts) counts[r]++; lastPrices.set(t.symbol, t.price) },
    onOther: t => lastPrices.set(t.symbol, t.price)
  })
  sync(); render()
}

// ---- side panel: built only from chart.describe()
const pct = (v, d = 2) => v == null ? '–' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}%`
const dur = s => s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} d`
const when = t => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const hm = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const fmtP = p => p == null ? '–' : p >= 1000 ? p.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : p >= 1 ? p.toFixed(3) : p.toFixed(5)
const track = (v, max, cls) => {
  if (v == null) return '<div class="track"></div>'
  const w = Math.min(50, Math.abs(v) / max * 50)
  return `<div class="track"><i class="${cls}" style="left:${v >= 0 ? 50 : 50 - w}%;width:${Math.max(w, 0.8)}%"></i></div>`
}
function render() {
  if (!chart || chart.destroyed) return
  const d = chart.describe(), name = short(state.symbol)
  $('slogo').src = logo(state.symbol); $('sname').textContent = state.symbol
  const feedTxt = { live: 'live', delayed: `delayed · ${d.lastTickAgeS}s`, reconnecting: 'reconnecting', connecting: 'connecting', offline: 'offline' }[d.feed] ?? d.feed
  const rep = chart.replay.active
  $('feed').textContent = rep ? 'replay' : feedTxt
  $('feed').className = `chip ${d.feed === 'live' && !rep ? 'live' : 'warn'}`
  $('watch').innerHTML = ALL.map(sym => `<button class="wl" data-sym="${sym}" aria-current="${sym === state.symbol}"><img class="logo" src="${logo(sym)}" width="20" height="20" alt=""><span class="nm">${short(sym)} <span style="font-weight:400;color:var(--ink3)">${NAMES[short(sym)] ?? ''}</span></span><span style="color:var(--ink3);font-size:12px">${info.symbols.find(x => x.symbol === sym)?.live === false ? 'every 2 min' : 'live'}</span><span>${fmtP(lastPrices.get(sym))}</span></button>`).join('')
  if (!d.bars) return
  $('price').textContent = fmtP(d.close)
  $('chg').innerHTML = `${pct(d.changePct)} <span style="color:var(--ink3);font-weight:400">on screen, ${when(d.from)} → ${hm(d.to)}</span>`
  const s = d.since
  $('sinceTitle').textContent = s.kind === 'pin' ? `Since your pin, ${when(s.t)}` : s.kind === 'seen' ? `Since you last looked, ${when(s.t)}` : 'Across the screen'
  $('sinceDur').textContent = dur(d.to - s.t)
  if (s.market == null) { $('verdict').textContent = 'Waiting for enough market data.'; $('split').innerHTML = '' }
  else {
    const max = Math.max(Math.abs(s.total), Math.abs(s.market), Math.abs(s.own), 0.01)
    $('verdict').innerHTML = s.cause === 'market' ? 'Mostly the <span style="color:var(--market)">market</span>.'
      : s.cause === 'own' ? `Mostly <span style="color:var(--own)">${name} on its own</span>.` : `Both the market and ${name} itself.`
    $('split').innerHTML = `<span><span class="sw"></span>${name} moved</span>${track(s.total, max, '')}<span>${pct(s.total)}</span>`
      + `<span><span class="sw m"></span>Market</span>${track(s.market, max, 'm')}<span style="color:var(--market)">${pct(s.market)}</span>`
      + `<span><span class="sw o"></span>${name} alone</span>${track(s.own, max, 'o')}<span style="color:var(--own)">${pct(s.own)}</span>`
  }
  $('model').textContent = d.market.beta == null ? 'Market model: waiting for overlapping history.'
    : `Market = median move of the other ${ALL.length - 1} coins. ${name} moves ${d.market.beta}× the market (fit ${Math.round(d.market.fit * 100)}%, ${d.market.samples} candles). An estimate from history, not a forecast.`
  $('mvsize').textContent = d.moveSizePct ? `≥ ${d.moveSizePct}% · follows zoom` : ''
  $('moves').innerHTML = d.moves.length ? [...d.moves].reverse().map(m => {
    const c = m.cause === 'market' ? 'm' : m.cause === 'own' ? 'o' : '', who = m.cause === 'market' ? 'Market' : m.cause === 'own' ? `${name} alone` : 'Both'
    return `<div class="mv"><span class="sw ${c}"></span><b>${pct(m.pct, 1)}</b><span>${who}${m.open ? ', so far' : ''}</span><span>${dur(m.to - m.from)}</span></div>`
  }).join('') : '<p class="fine">No swing big enough at this zoom.</p>'
  $('changes').innerHTML = d.changes?.length ? [...d.changes].reverse().slice(0, 5).map(c =>
    `<div class="cp"><b>${hm(c.t)}</b><span>${c.what}</span><span>${c.sure}</span></div>`).join('') : '<p class="fine">No change in behaviour on screen.</p>'
  const me = info.symbols.find(x => x.symbol === state.symbol)
  $('data').innerHTML = `<dt>Source</dt><dd>${info.feed === 'simulated' ? 'simulated (no API key)' : 'Twelve Data'}</dd>`
    + `<dt>Live prices</dt><dd>${me?.live === false ? `every ${me.pollSeconds / 60} min (this key streams ${info.symbols.filter(x => x.live).map(x => short(x.symbol)).join(', ') || 'none'} only)` : 'streamed'}</dd>`
    + `<dt>Ticks received</dt><dd>${counts.ticks}</dd><dt>Duplicates ignored</dt><dd>${counts.duplicate}</dd>`
    + `<dt>Late, older candle fixed</dt><dd>${counts.late}</dd><dt>Holes filled late</dt><dd>${counts.insert}</dd>`
    + `<dt>Gaps on screen</dt><dd>${d.gaps.length ? d.gaps.map(g => `${dur(g.to - g.from)} at ${hm(g.from)}`).join(', ') : 'none'}</dd>`
  const ls = chart.lines
  savedLines[state.symbol] = ls.filter(l => !l.fired).map(l => ({ price: l.price, kind: l.kind })); localStorage.setItem('undertow.lines', JSON.stringify(savedLines))
  $('alerts').innerHTML = ls.length ? ls.map(l => `<div class="al"><span class="sw ${l.kind === 'alert' ? 'm' : ''}"></span><span>${l.kind === 'alert' ? (l.fired ? 'Alert hit' : 'Alert') : 'Line'} at <b>${fmtP(l.price)}</b></span><span></span><button data-rm="${l.id}">Remove</button></div>`).join('')
    : '<p class="fine">None yet. Tap the price axis on the right for an alert, or use Line in the top bar.</p>'
  if (state.panel === 'agent') $('agent').textContent = JSON.stringify(d, null, 1)
  if (rep) $('rWhen').textContent = when(d.to)
}
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone.split('/').pop().replace('_', ' ')
setInterval(() => { render(); $('clock').textContent = `${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} ${tz}` }, 1000)

// ---- controls
function sync() {
  const tf = chart?.timeframe ?? state.timeframe
  history.replaceState(null, '', `?${new URLSearchParams({ symbol: state.symbol, tf, ...(state.chaos ? { chaos: '1' } : {}), ...(state.dark ? { theme: 'dark' } : {}) })}`)
  $('sym').innerHTML = `<img class="logo" src="${logo(state.symbol)}" width="22" height="22" alt="">${state.symbol}<svg class="ic" style="width:16px;height:16px;color:var(--ink2)" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>`
  for (const b of $('tfs').children) b.setAttribute('aria-pressed', String(b.dataset.tf === tf))
  for (const b of $('ranges').children) b.setAttribute('aria-pressed', String(b.dataset.r === state.range))
  $('chaos').setAttribute('aria-pressed', String(state.chaos))
  document.documentElement.dataset.theme = state.dark ? 'dark' : 'light'
  $('cCause').setAttribute('aria-pressed', String(!state.classic)); $('cDir').setAttribute('aria-pressed', String(state.classic))
  for (const b of $('rail').children) b.setAttribute('aria-pressed', String(b.dataset.p === state.panel && !document.body.classList.contains('closed')))
  for (const p of document.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== state.panel
}

let menuEl = null
function menu(anchor, html, onClick) {
  closeMenu()
  const r = anchor.getBoundingClientRect()
  menuEl = Object.assign(document.createElement('div'), { className: 'menu', innerHTML: html })
  menuEl.setAttribute('role', 'menu')
  menuEl.style.left = `${Math.min(r.left, innerWidth - 260)}px`; menuEl.style.top = `${r.bottom + 6}px`
  menuEl.onclick = e => { const b = e.target.closest('button'); if (b) onClick(b) }
  document.body.append(menuEl); anchor.setAttribute('aria-expanded', 'true'); menuEl.anchor = anchor
}
function closeMenu() { if (!menuEl) return; menuEl.anchor.setAttribute('aria-expanded', 'false'); menuEl.remove(); menuEl = null }
addEventListener('pointerdown', e => { if (menuEl && !menuEl.contains(e.target) && !menuEl.anchor.contains(e.target)) closeMenu() })
addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu() })

const pick = sym => { if (sym && sym !== state.symbol) { state.symbol = sym; mount() } }
$('sym').onclick = e => menuEl ? closeMenu() : menu(e.currentTarget, '<h3>Assets</h3>' + ALL.map(s =>
  `<button class="item" data-sym="${s}" aria-pressed="${s === state.symbol}"><img class="logo" src="${logo(s)}" width="20" height="20" alt="">${s}<small>${NAMES[short(s)] ?? ''}</small></button>`).join(''),
b => { closeMenu(); pick(b.dataset.sym) })
$('watch').onclick = e => pick(e.target.closest('[data-sym]')?.dataset.sym)
$('ind').onclick = e => {
  if (menuEl) return closeMenu()
  const html = () => '<h3>On the chart</h3>' + LAYERS.map(([k, n, col]) =>
    `<button class="item" data-k="${k}" aria-pressed="${!!state.studies[k]}"><span class="key" style="background:${col}"></span>${n}<small>${state.studies[k] ? 'on' : 'off'}</small></button>`).join('')
  menu(e.currentTarget, html(), b => {
    const k = b.dataset.k
    state.studies[k] = k === 'ema' ? (state.studies.ema ? 0 : 20) : !state.studies[k]
    chart.setStudies({ [k]: state.studies[k] }); menuEl.innerHTML = html(); render()
  })
}
for (const tf of Object.keys(TIMEFRAMES)) {
  const b = Object.assign(document.createElement('button'), { textContent: tf.replace('min', 'm').replace('1day', '1D') }); b.dataset.tf = tf
  b.onclick = async () => { state.timeframe = tf; state.range = null; await chart.setTimeframe(tf); sync(); render() }
  $('tfs').append(b)
}
for (const [r, sec] of Object.entries(RANGES)) {
  const b = Object.assign(document.createElement('button'), { textContent: r }); b.dataset.r = r
  b.onclick = async () => { state.range = r; await chart.showRange(sec); state.timeframe = chart.timeframe; sync(); render() }
  $('ranges').append(b)
}
$('lineBtn').onclick = () => chart.setTool(chart.tool === 'line' ? null : 'line')
$('alerts').onclick = e => { const id = +e.target.closest('[data-rm]')?.dataset.rm; if (id) chart.removeLine(id) }
$('rep').onclick = () => chart.replay.active ? chart.replay.stop() : chart.replay.start()
$('rBack').onclick = () => { chart.replay.pause(); $('rPlay').textContent = 'Play'; chart.replay.start() }
$('rStep').onclick = () => chart.replay.step(1)
$('rPlay').onclick = () => { if (chart.replay.playing) { chart.replay.pause(); $('rPlay').textContent = 'Play' } else { chart.replay.play(4); $('rPlay').textContent = 'Pause' } }
$('rStop').onclick = () => chart.replay.stop()
$('cCause').onclick = () => { state.classic = false; sync(); chart.setColors('cause') }
$('cDir').onclick = () => { state.classic = true; sync(); chart.setColors('direction') }
$('chaos').onclick = () => { state.chaos = !state.chaos; mount() }
$('theme').onclick = () => { state.dark = !state.dark; sync(); chart.setTheme(state.dark ? DARK : THEME) }
for (const b of $('rail').children) b.onclick = () => {
  const closed = document.body.classList.contains('closed')
  if (state.panel === b.dataset.p && !closed) document.body.classList.add('closed')
  else { document.body.classList.remove('closed'); state.panel = b.dataset.p }
  sync(); render(); chart.resize()
}
document.fonts?.ready.then(() => chart?.resize())
mount()
