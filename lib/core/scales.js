// Coordinate math. Pure numbers in, numbers out: no DOM, so the same file maps coordinates in Flutter.
//
// Time scale is index based (like most trading charts): bar i sits at x = width - (right - i) * spacing.
// `right` is the fractional bar index at the right edge, so pan and zoom are one number each.
// Gaps in time do not stretch the chart; they are drawn as markers instead (see scene.js).

export class TimeScale {
  constructor({ spacing = 8, minSpacing = 1.5, maxSpacing = 60 } = {}) {
    this.spacing = spacing; this.minSpacing = minSpacing; this.maxSpacing = maxSpacing
    this.width = 0
    this.right = 0 // fractional index at the right edge
    this.follow = true // keep the newest bar in view while live data arrives
  }
  x(i) { return this.width - (this.right - i) * this.spacing - this.spacing / 2 }
  indexAt(x) { return this.right - (this.width - x - this.spacing / 2) / this.spacing }
  visible(count) {
    const from = Math.max(0, Math.floor(this.right - this.width / this.spacing) - 1)
    const to = Math.min(count - 1, Math.ceil(this.right) + 1)
    return { from, to }
  }
  /** Shows the newest bar with a little room on the right. */
  toEnd(count) { this.right = count - 1 + 4; this.follow = true }
  pan(dx, count) {
    this.right -= dx / this.spacing
    this.clamp(count)
  }
  /** Zooms keeping the bar under x fixed on screen. */
  zoom(factor, x, count) {
    const i = this.indexAt(x)
    this.spacing = Math.min(this.maxSpacing, Math.max(this.minSpacing, this.spacing * factor))
    this.right = i + (this.width - x - this.spacing / 2) / this.spacing
    this.clamp(count)
  }
  clamp(count) {
    const bars = this.width / this.spacing
    this.right = Math.min(count - 1 + bars * 0.5, Math.max(Math.min(bars * 0.3, count - 1), this.right))
    this.follow = this.right >= count - 1
  }
  /** After n bars were added in front (older history), keep the same bars on screen. */
  shift(n) { this.right += n }
}

export class PriceScale {
  constructor() { this.top = 0; this.height = 0; this.min = 0; this.max = 1; this.auto = true; this.zoomK = 1 }
  y(p) { return this.top + (this.max - p) / (this.max - this.min) * this.height }
  priceAt(y) { return this.max - (y - this.top) / this.height * (this.max - this.min) }
  /** Fits [lo, hi] with padding. A flat range still gets a visible height. */
  fit(lo, hi, pad = 0.08) {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return
    if (hi - lo < 1e-12) { const d = Math.abs(hi) * 0.001 || 1; lo -= d; hi += d }
    const mid = (hi + lo) / 2, half = (hi - lo) / 2 * (1 + pad * 2) * this.zoomK
    this.min = mid - half; this.max = mid + half
  }
  /** Nice round tick values for the axis, about one per `px` pixels. */
  ticks(px = 56) { return niceTicks(this.min, this.max, Math.max(2, Math.floor(this.height / px))) }
}

export function niceTicks(min, max, count) {
  const raw = (max - min) / count, mag = 10 ** Math.floor(Math.log10(raw)), n = raw / mag
  const step = (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag
  const out = []
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(+v.toFixed(12))
  return { values: out, step }
}

/** Decimals that make prices of this size readable (BTC 2, XRP 4, small coins more). */
export function decimalsFor(step) { return Math.max(0, Math.min(8, -Math.floor(Math.log10(step)) + 1)) }

/** Time labels: one every ~90 px, on round boundaries of the bar step. */
export function timeTicks(series, from, to, spacing, step) {
  const every = Math.max(1, Math.ceil(90 / spacing))
  const units = [60, 300, 900, 1800, 3600, 7200, 14400, 21600, 43200, 86400, 172800, 604800, 2592000]
  const unit = units.find(u => u >= every * step) ?? units[units.length - 1]
  const out = []
  let prev = -1
  for (let i = from; i <= to; i++) {
    const b = series.at(i); if (!b) continue
    const k = Math.floor(b.t / unit)
    if (k !== prev && b.t % unit < step) out.push({ i, t: b.t, day: unit >= 86400 || b.t % 86400 < step })
    prev = k
  }
  return out
}
