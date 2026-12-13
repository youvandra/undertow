// Indicators and move detection. Plain arrays in, plain arrays out (null where undefined).
// Recomputed over the loaded series when data changes: at ~5k bars that is well under a millisecond,
// so we chose simple and obviously correct over incremental state that has to survive out-of-order ticks.

export function sma(v, n) {
  const out = new Array(v.length).fill(null)
  let s = 0
  for (let i = 0; i < v.length; i++) {
    s += v[i]
    if (i >= n) s -= v[i - n]
    if (i >= n - 1) out[i] = s / n
  }
  return out
}

export function ema(v, n) {
  const out = new Array(v.length).fill(null), k = 2 / (n + 1)
  if (v.length < n) return out
  let e = 0
  for (let i = 0; i < n; i++) e += v[i]
  e /= n; out[n - 1] = e
  for (let i = n; i < v.length; i++) { e = v[i] * k + e * (1 - k); out[i] = e }
  return out
}

export function bbands(v, n = 20, mult = 2) {
  const mid = sma(v, n), up = mid.slice(), lo = mid.slice()
  for (let i = n - 1; i < v.length; i++) {
    let s = 0
    for (let j = i - n + 1; j <= i; j++) s += (v[j] - mid[i]) ** 2
    const d = Math.sqrt(s / n) * mult
    up[i] = mid[i] + d; lo[i] = mid[i] - d
  }
  return { mid, up, lo }
}

/** Wilder's RSI, the same definition as Twelve Data's /rsi. */
export function rsi(v, n = 14) {
  const out = new Array(v.length).fill(null)
  if (v.length <= n) return out
  let g = 0, l = 0
  for (let i = 1; i <= n; i++) { const d = v[i] - v[i - 1]; if (d > 0) g += d; else l -= d }
  g /= n; l /= n
  out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l)
  for (let i = n + 1; i < v.length; i++) {
    const d = v[i] - v[i - 1]
    g = (g * (n - 1) + Math.max(d, 0)) / n
    l = (l * (n - 1) + Math.max(-d, 0)) / n
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l)
  }
  return out
}

/**
 * Moves: the swings a trader would draw by hand, found automatically.
 * A zigzag whose reversal threshold scales with the asset's own typical bar range
 * (median of (high - low) / close, times k), so the same rule works on BTC 1min and XRP 1day
 * without a magic percent. Returns swings oldest first: { i0, i1, p0, p1, pct, up }.
 * The last swing is provisional (still running) and marked open.
 */
export function typicalRange(bars) {
  if (!bars.length) return 0
  const r = bars.map(b => (b.h - b.l) / b.c).sort((a, b) => a - b)
  return r[r.length >> 1]
}

/** `th` is the reversal size as a fraction (0.007 = 0.7%); by default k times the typical bar range. */
export function moves(bars, k = 6, th = Math.max(typicalRange(bars) * k, 1e-4)) {
  if (bars.length < 3) return []
  const out = []
  let dir = 0, pivot = 0, ext = 0, hi = 0, lo = 0
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i]
    if (dir === 0) {
      if (b.h > bars[hi].h) hi = i
      if (b.l < bars[lo].l) lo = i
      if (bars[hi].h / bars[lo].l - 1 >= th) {
        if (hi > lo) { dir = 1; pivot = lo; ext = hi } else { dir = -1; pivot = hi; ext = lo }
      }
      continue
    }
    if (dir === 1) {
      if (b.h > bars[ext].h) ext = i
      else if (1 - b.l / bars[ext].h >= th) { out.push(swing(bars, pivot, ext, 1)); pivot = ext; ext = i; dir = -1 }
    } else {
      if (b.l < bars[ext].l) ext = i
      else if (b.h / bars[ext].l - 1 >= th) { out.push(swing(bars, pivot, ext, -1)); pivot = ext; ext = i; dir = 1 }
    }
  }
  if (dir !== 0 && ext > pivot) out.push({ ...swing(bars, pivot, ext, dir), open: true })
  return out
}

function swing(bars, i0, i1, dir) {
  const p0 = dir === 1 ? bars[i0].l : bars[i0].h, p1 = dir === 1 ? bars[i1].h : bars[i1].l
  return { i0, i1, t0: bars[i0].t, t1: bars[i1].t, p0, p1, pct: (p1 / p0 - 1) * 100, up: dir === 1 }
}
