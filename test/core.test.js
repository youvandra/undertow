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
