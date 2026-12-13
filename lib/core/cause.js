// Market or the asset itself? Pure math, no DOM.
//
// Every chart colours direction. Undertow shows cause: how much of a move the market explains, and how much
// is this asset alone.
//   market = the median bar return of the OTHER assets (a median, so one wild coin cannot be "the market")
//   r_asset = beta * r_market + own
// beta weights recent bars more and is pulled toward 1 when history is short, so a few odd bars cannot make an
// asset look like it ignores the market. `fit` (0..1) says how much of the asset's moves the market explains.
// These are estimates; describe() returns beta, fit and sample size with every answer.

const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), n = s.length >> 1; return s.length % 2 ? s[n] : (s[n - 1] + s[n]) / 2 }

/** A market index (level, starts at 100) from the other assets' bars: per period, the median of their returns. */
export function marketIndex(others) {
  const prev = others.map(() => null), at = others.map(() => 0)
  const times = [...new Set(others.flatMap(b => b.map(x => x.t)))].sort((a, b) => a - b)
  const out = []
  let level = 100
  for (const t of times) {
    const r = []
    others.forEach((bars, k) => {
      while (at[k] < bars.length && bars[at[k]].t < t) prev[k] = bars[at[k]++].c
      if (at[k] < bars.length && bars[at[k]].t === t) {
        if (prev[k] != null) r.push(bars[at[k]].c / prev[k] - 1)
        prev[k] = bars[at[k]].c; at[k]++
      }
    })
    if (r.length >= Math.min(3, others.length)) level *= 1 + median(r)
    out.push({ t, o: level, h: level, l: level, c: level })
  }
  return out
}

/** Reference closes aligned to the asset's bars by time, forward-filled across reference gaps. */
export function align(bars, refBars) {
  const out = new Array(bars.length).fill(null)
  if (!refBars?.length) return out
  let j = 0, last = null
  for (let i = 0; i < bars.length; i++) {
    while (j < refBars.length && refBars[j].t <= bars[i].t) { last = refBars[j].c; j++ }
    out[i] = last
  }
  return out
}

/** Weighted least squares beta (half-life in bars), shrunk toward 1 by `pull` pseudo-samples, plus fit (R²). */
export function sensitivity(close, ref, halfLife = 168, pull = 24) {
  const a = [], m = []
  for (let i = 1; i < close.length; i++) {
    if (ref[i] == null || ref[i - 1] == null) continue
    a.push(close[i] / close[i - 1] - 1); m.push(ref[i] / ref[i - 1] - 1)
  }
  const n = a.length
  if (n < 24) return { beta: null, fit: 0, n }
  const w = i => 0.5 ** ((n - 1 - i) / halfLife)
  let W = 0, W2 = 0, ma = 0, mm = 0
  for (let i = 0; i < n; i++) { const k = w(i); W += k; W2 += k * k; ma += k * a[i]; mm += k * m[i] }
  ma /= W; mm /= W
  let am = 0, vm = 0, va = 0
  for (let i = 0; i < n; i++) { const k = w(i); am += k * (a[i] - ma) * (m[i] - mm); vm += k * (m[i] - mm) ** 2; va += k * (a[i] - ma) ** 2 }
  if (vm === 0 || va === 0) return { beta: 1, fit: 0, n }
  const raw = am / vm, size = (W * W) / W2
  return { beta: (size * raw + pull) / (size + pull), fit: am ** 2 / (vm * va), n }
}

/** Splits the move from bar i0 to bar i1 (close to close) into market and own parts, in percent. */
export function split(close, ref, beta, i0, i1, total = (close[i1] / close[i0] - 1) * 100) {
  if (beta == null || ref[i0] == null || ref[i1] == null) return { total, market: null, own: null, cause: null }
  const market = beta * (ref[i1] / ref[i0] - 1) * 100, own = total - market
  return { total, market, own, cause: causeOf(market, own) }
}

/** Who made a move, by the share the asset did alone. The chart label and describe() both use this one rule. */
export function causeOf(market, own) {
  const sum = Math.abs(own) + Math.abs(market), share = sum ? Math.abs(own) / sum : 0.5
  return share >= 0.58 ? 'own' : share <= 0.42 ? 'market' : 'both'
}

/** The price this asset would have had if it had only followed the market, from bar i0 on. */
export function marketPath(close, ref, beta, i0, i1) {
  const out = []
  if (beta == null || ref[i0] == null) return out
  for (let i = i0; i <= i1; i++) out.push(ref[i] == null ? null : close[i0] * (1 + beta * (ref[i] / ref[i0] - 1)))
  return out
}
