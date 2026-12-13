// Where the behaviour of an asset changed: Bayesian online change point detection (Adams & MacKay, 2007)
// on log returns, with a Normal-Inverse-Gamma model so each stretch learns its own drift and volatility.
// It answers "did something change here, and how sure is that", never "what comes next". No DOM.
// Cost is O(bars x keep); the model runs it on closed bars only, once per new bar, never per tick.

export const CHANGE_DEFAULTS = { expected: 250, confirm: 6, hindsight: 30, window: 8, least: 0.4, keep: 300 }
export const LIKELY = 0.6

const G = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]
function lgamma(x) { // Lanczos
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x)
  x -= 1; let s = G[0]; for (let i = 1; i < 9; i++) s += G[i] / (x + i)
  const t = x + 7.5
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(s)
}
/** Log density of the next return under one stretch's posterior (a Student-t). */
function logPredict(r, x) {
  const df = 2 * r.a, s2 = (r.b * (r.k + 1)) / (r.a * r.k), z = (x - r.m) ** 2 / (df * s2)
  return lgamma((df + 1) / 2) - lgamma(df / 2) - 0.5 * Math.log(df * Math.PI * s2) - ((df + 1) / 2) * Math.log1p(z)
}
const learn = (r, x) => ({ k: r.k + 1, m: (r.k * r.m + x) / (r.k + 1), a: r.a + 0.5, b: r.b + (r.k * (x - r.m) ** 2) / (2 * (r.k + 1)) })
function logAdd(a, b) { if (a === -Infinity) return b; if (b === -Infinity) return a; const m = Math.max(a, b); return m + Math.log(Math.exp(a - m) + Math.exp(b - m)) }

/** Probability, per bar, that a new stretch began there, judged `confirm` bars later. */
function startProbabilities(bars, o) {
  const x = []
  for (let i = 1; i < bars.length; i++) x.push(Math.log(bars[i].c / bars[i - 1].c))
  const n = x.length, start = new Float64Array(bars.length)
  if (n < 30) return start
  const s = [...x].sort((a, b) => a - b), mid = s[s.length >> 1]
  const d = x.map(v => Math.abs(v - mid)).sort((a, b) => a - b), sd = Math.max(1e-12, 1.4826 * d[d.length >> 1])
  const prior = { k: 0.1, m: 0, a: 3, b: 2 * sd * sd }, logH = Math.log(1 / o.expected), log1H = Math.log(1 - 1 / o.expected)
  let runs = [], p = []
  for (let t = 0; t < n; t++) {
    const v = Math.max(mid - 6 * sd, Math.min(mid + 6 * sd, x[t])), next = [learn(prior, v)], q = []
    let change = -Infinity
    for (let i = 0; i < runs.length; i++) { q.push(p[i] + log1H + logPredict(runs[i], v)); next.push(learn(runs[i], v)); change = logAdd(change, p[i] + logH) }
    q.unshift((runs.length ? change : 0) + logPredict(prior, v))
    let total = -Infinity; for (const l of q) total = logAdd(total, l)
    for (let i = 0; i < q.length; i++) q[i] -= total
    if (q.length > o.keep) { let tail = -Infinity; for (let i = o.keep - 1; i < q.length; i++) tail = logAdd(tail, q[i]); q.length = o.keep; q[o.keep - 1] = tail; next.length = o.keep }
    runs = next; p = q
    for (let i = o.confirm; i <= Math.min(o.hindsight, p.length - 1); i++) if (t - i >= 0) start[t - i + 1] = Math.exp(p[i])
  }
  return start
}

function stats(bars, from, to) {
  const r = []
  for (let i = Math.max(1, from); i < to; i++) r.push(Math.log(bars[i].c / bars[i - 1].c))
  if (r.length < 3) return null
  const mean = r.reduce((s, v) => s + v, 0) / r.length, sd = Math.sqrt(r.reduce((s, v) => s + (v - mean) ** 2, 0) / (r.length - 1))
  return { bars: r.length, vol: sd * 100, drift: mean * 100 }
}

function whatChanged(a, b) {
  const ratio = b.vol / Math.max(1e-9, a.vol), out = []
  if (ratio >= 1.25) out.push(`volatility ${ratio.toFixed(1)}× higher`)
  else if (ratio <= 0.8) out.push(`volatility down to ${(ratio * 100).toFixed(0)}%`)
  const z = s => (s.drift / Math.max(1e-9, s.vol)) * Math.sqrt(s.bars), dir = v => v > 2 ? 'up' : v < -2 ? 'down' : 'sideways'
  const da = dir(z(a)), db = dir(z(b))
  if (da !== db) out.push(`${da} → ${db}`)
  return out.length ? out.join(', ') : `volatility ${ratio.toFixed(2)}×, same direction`
}

/** Change points, oldest first: { i, t, probability, sure: 'likely'|'possible', label, what, calmer }. */
export function changePoints(bars, o = CHANGE_DEFAULTS) {
  const start = startProbabilities(bars, o), found = []
  for (let i = o.hindsight; i < bars.length; i++) {
    let mass = 0
    for (let k = Math.max(1, i - o.window); k <= Math.min(bars.length - 1, i + o.window); k++) mass += start[k]
    if (mass < o.least) continue
    const peak = start[i] >= Math.max(start[i - 1] ?? 0, start[i + 1] ?? 0), prev = found[found.length - 1]
    if (prev && i - prev.i <= 2 * o.window) { if (start[i] > start[prev.i]) found[found.length - 1] = { i, probability: Math.min(1, mass) }; continue }
    if (peak) found.push({ i, probability: Math.min(1, mass) })
  }
  const edges = [0, ...found.map(f => f.i), bars.length]
  return found.map((f, j) => {
    const before = stats(bars, edges[j], f.i), after = stats(bars, f.i, edges[j + 2])
    if (!before || !after) return null
    const ratio = after.vol / Math.max(1e-9, before.vol)
    return { i: f.i, t: bars[f.i].t, probability: +f.probability.toFixed(2), sure: f.probability >= LIKELY ? 'likely' : 'possible', label: ratio >= 1 ? `wilder ×${ratio.toFixed(1)}` : `calmer ×${ratio.toFixed(1)}`, what: whatChanged(before, after), calmer: ratio < 1 }
  }).filter(Boolean)
}
