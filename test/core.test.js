// The core runs in plain Node, with no DOM: that is the portability claim, tested.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Series } from '../lib/core/series.js'
import { TimeScale, PriceScale, niceTicks } from '../lib/core/scales.js'
import { ema, rsi, sma, moves } from '../lib/core/studies.js'
import { ChartModel } from '../lib/core/model.js'

const bar = (t, c) => ({ t, o: c, h: c + 1, l: c - 1, c })

test('history is sorted and deduplicated; the later copy of a bar wins', () => {
  const s = new Series(60)
  s.setHistory([bar(180, 3), bar(60, 1), bar(120, 2), { ...bar(120, 2), c: 2.5 }])
  assert.deepEqual(s.toArray().map(b => b.t), [60, 120, 180])
  assert.equal(s.at(1).c, 2.5)
})

test('ticks go to their bucket; duplicates change nothing', () => {
  const s = new Series(60)
  s.setHistory([bar(0, 10)])
  assert.equal(s.applyTick(11, 61), 'append')
  assert.equal(s.applyTick(11, 61), 'duplicate')
  assert.equal(s.applyTick(12, 90), 'update')
  assert.deepEqual(s.last(), { t: 60, o: 11, h: 12, l: 11, c: 12 })
})

test('a late tick widens high/low but never rewinds the close', () => {
  const s = new Series(60)
  s.applyTick(10, 60); s.applyTick(12, 100)
  s.applyTick(8, 70) // arrived late, older than the 100s tick
  assert.deepEqual(s.last(), { t: 60, o: 10, h: 12, l: 8, c: 12 })
})

test('a late tick for a missing bucket fills the hole in order', () => {
  const s = new Series(60)
  s.setHistory([bar(0, 1), bar(120, 3)])
  assert.deepEqual(s.gaps().map(g => g.missing), [1])
  assert.equal(s.applyTick(2, 70), 'insert')
  assert.deepEqual(s.toArray().map(b => b.t), [0, 60, 120])
  assert.equal(s.gaps().length, 0)
})

test('backfill after a reconnect merges and reports gaps it could not fill', () => {
  const s = new Series(60)
  s.setHistory([bar(0, 1), bar(60, 2)])
  s.applyTick(5, 400) // live resumed at 400s; 120..360 missing
  assert.deepEqual(s.gaps().map(g => [g.from, g.to, g.missing]), [[120, 360, 4]])
  s.merge([bar(120, 3), bar(180, 3), bar(240, 4), bar(300, 4), bar(360, 5)])
  assert.equal(s.gaps().length, 0)
  assert.equal(s.last().c, 5) // history row for the live bar keeps the live close
})

test('invalid input is rejected, not drawn', () => {
  const s = new Series(60)
  assert.equal(s.applyTick(NaN, 60), 'invalid')
  assert.equal(s.applyTick(-1, 60), 'invalid')
  assert.equal(s.length, 0)
})

test('zoom keeps the bar under the cursor fixed', () => {
  const t = new TimeScale(); t.width = 800; t.right = 500
  const before = t.indexAt(300)
  t.zoom(2, 300, 1000)
  assert.ok(Math.abs(t.indexAt(300) - before) < 1e-9)
})

test('price scale round-trips and ticks are round numbers', () => {
  const p = new PriceScale(); p.top = 10; p.height = 400; p.fit(100, 200)
  assert.ok(Math.abs(p.priceAt(p.y(137.5)) - 137.5) < 1e-9)
  assert.deepEqual(niceTicks(0, 100, 5).values, [0, 20, 40, 60, 80, 100])
})

test('indicators match their textbook definitions', () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5])
  assert.deepEqual(ema([1, 2, 3], 2).slice(1), [1.5, 2.5])
  const up = rsi(Array.from({ length: 30 }, (_, i) => i), 14)
  assert.equal(up[29], 100)
})

test('moves find the obvious swings', () => {
  const path = [100, 101, 103, 106, 110, 108, 104, 99, 95, 97, 102]
  const bars = path.map((c, i) => ({ t: i * 60, o: c, h: c + 0.2, l: c - 0.2, c }))
  const m = moves(bars)
  assert.equal(m[0].up, true); assert.equal(m[0].i1, 4)
  assert.equal(m[1].up, false); assert.equal(m[1].i1, 8)
})

test('the model builds a scene and describes the view without a DOM', () => {
  const m = new ChartModel({ timeframe: '1min' }); m.setSize(800, 400)
  m.setHistory(Array.from({ length: 300 }, (_, i) => bar(i * 60, 100 + Math.sin(i / 10) * 5)))
  const { base } = m.scene()
  assert.ok(base.some(o => o.op === 'rects'))
  const d = m.describe()
  assert.equal(d.timeframe, '1min'); assert.ok(d.bars > 50)
  const visibleBefore = d.from
  m.merge([bar(-60, 100), bar(-120, 100)]) // older page arrives
  assert.equal(m.describe().from, visibleBefore) // the view did not jump
})

import { marketIndex, align, sensitivity, split, causeOf } from '../lib/core/cause.js'

test('market index is the median return of the other assets', () => {
  const a = [{ t: 0, c: 100 }, { t: 60, c: 101 }], b = [{ t: 0, c: 10 }, { t: 60, c: 10.2 }], c = [{ t: 0, c: 1 }, { t: 60, c: 1.5 }]
  const idx = marketIndex([a, b, c])
  assert.ok(Math.abs(idx[1].c / idx[0].c - 1.02) < 1e-12) // median of +1%, +2%, +50%
})

test('a move that only follows the market is called market; an extra jump is called own', () => {
  const ref = [], close = []
  let r = 100, p = 50
  for (let i = 0; i < 300; i++) { const m = Math.sin(i * 1.7) * 0.004; r *= 1 + m; p *= 1 + 1.5 * m; ref.push(r); close.push(p) }
  const s = sensitivity(close, ref)
  assert.ok(Math.abs(s.beta - 1.5) < 0.2 && s.fit > 0.95)
  assert.equal(split(close, ref, s.beta, 100, 200).cause, 'market')
  const jumped = close.map((v, i) => i >= 150 ? v * 1.05 : v)
  assert.equal(split(jumped, ref, s.beta, 100, 200).cause, 'own')
  assert.equal(causeOf(1, 1), 'both')
})

test('reference is aligned by time and forward-filled across its own gaps', () => {
  assert.deepEqual(align([{ t: 0 }, { t: 60 }, { t: 120 }], [{ t: 0, c: 1 }, { t: 120, c: 3 }]), [1, 1, 3])
})

import { changePoints } from '../lib/core/changes.js'

test('change points find a jump in volatility', () => {
  let seed = 7, p = 100
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5
  const bars = Array.from({ length: 400 }, (_, i) => { const o = p; p *= 1 + rnd() * (i < 200 ? 0.001 : 0.006); return { t: i * 60, o, h: Math.max(o, p), l: Math.min(o, p), c: p } })
  const cp = changePoints(bars)
  assert.ok(cp.some(c => Math.abs(c.i - 200) <= 10 && !c.calmer), JSON.stringify(cp.map(c => [c.i, c.label])))
})

test('replay hides the future, steps through it, and live ticks keep landing underneath', () => {
  const m = new ChartModel(); m.setSize(800, 400)
  m.setHistory(Array.from({ length: 50 }, (_, i) => bar(i * 60, 100 + i)))
  m.replayStart(20 * 60)
  assert.equal(m.series.length, 21)
  assert.equal(m.replayStep(5), true); assert.equal(m.series.length, 26)
  m.applyTick(200, 50 * 60 + 1) // live tick during replay
  assert.equal(m.series.length, 26)
  m.replayStop()
  assert.equal(m.series.length, 51); assert.equal(m.series.last().c, 200)
})

test('moves follow zoom: fewer, bigger moves when more bars are on screen', () => {
  const m = new ChartModel(); m.setSize(800, 400)
  m.setHistory(Array.from({ length: 2000 }, (_, i) => bar(i * 60, 100 + Math.sin(i / 7) * 2 + Math.sin(i / 90) * 8)))
  const near = m.movesFor(1900, 1999), far = m.movesFor(0, 1999)
  assert.ok(near.list.length <= 7 && far.list.length <= 7)
  assert.ok(far.size > near.size)
})

test('an alert fires once, on the first live tick that crosses it; lines never fire', () => {
  const m = new ChartModel(); m.setSize(800, 400)
  m.setHistory([bar(0, 100), bar(60, 100)])
  const a = m.addLine(105, 'alert'); m.addLine(103, 'line')
  m.applyTick(102, 61); assert.deepEqual(m.takeFired(), [])
  m.applyTick(106, 62)
  const f = m.takeFired(); assert.equal(f.length, 1); assert.equal(f[0].id, a); assert.equal(f[0].direction, 'up')
  m.applyTick(104, 63); m.applyTick(107, 64); assert.deepEqual(m.takeFired(), [])
  assert.equal(m.removeLine(a), true); assert.equal(m.lines.length, 1)
})

test('minimap: the window matches the view, dragging it pans, its edges zoom, a tap jumps', () => {
  const m = new ChartModel(); m.setSize(870, 500)
  m.setHistory(Array.from({ length: 1000 }, (_, i) => bar(i * 60, 100 + Math.sin(i / 30) * 5)))
  const w = m.navWindow()
  assert.ok(m.navH > 0 && w.x1 > w.x0 && w.x0 < m.time.width)
  assert.equal(m.navHit((w.x0 + w.x1) / 2, w.top + 10), 'window')
  assert.equal(m.navHit(w.x0 + 2, w.top + 10), 'left')
  assert.equal(m.navHit(w.x0 / 2, w.top + 10), 'track')
  assert.equal(m.navHit(100, 100), null)
  const r0 = m.time.right, s0 = m.time.spacing
  m.navDrag('window', w, -100, 0); assert.ok(m.time.right < r0); assert.ok(Math.abs(m.time.spacing - s0) < 1e-9)
  const w2 = m.navWindow(); m.navDrag('left', w2, -150, 0); assert.ok(m.time.spacing < s0)
  m.navDrag('track', m.navWindow(), 0, 50); const w3 = m.navWindow(); assert.ok(Math.abs((w3.x0 + w3.x1) / 2 - 50) < 40)
  assert.ok(m.scene().base.some(o => o.text === '1000 bars'))
})

test('a fresh backfill corrects the live bar close; a normal page keeps the newer tick', () => {
  const s = new Series(60)
  s.setHistory([bar(0, 100), bar(60, 100)])
  s.applyTick(101, 61)
  s.merge([{ t: 60, o: 100, h: 100, l: 100, c: 100 }]); assert.equal(s.last().c, 101)
  s.merge([{ t: 60, o: 100, h: 105, l: 99, c: 104 }], true); assert.equal(s.last().c, 104)
  s.applyTick(103, 62); assert.equal(s.last().c, 103)
})
