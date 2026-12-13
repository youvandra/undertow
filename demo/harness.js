// Wires the chart in from the outside, only through the public API, and checks the contract.
import { createChart } from '/lib/chart.js'
const out = [], ok = (name, cond) => out.push(`${cond ? 'PASS' : 'FAIL'}  ${name}`)
const raf0 = window.requestAnimationFrame, timers = new Set(), si = window.setInterval, ci = window.clearInterval
window.setInterval = (...a) => { const id = si(...a); timers.add(id); return id }
window.clearInterval = id => { timers.delete(id); ci(id) }

const el = document.getElementById('c')
const t0 = Math.floor(Date.now() / 60000) * 60 - 600
const history = Array.from({ length: 10 }, (_, i) => ({ t: t0 + i * 60, o: 100 + i, h: 101 + i, l: 99 + i, c: 100.5 + i }))

for (let round = 0; round < 25; round++) { // mount and destroy many times: nothing may leak
  const chart = createChart(el)
  chart.setHistory(history)
  chart.destroy()
}
ok('25 mount/destroy cycles leave no DOM behind', el.children.length === 0)
ok('...and no running intervals', timers.size === 0)

const chart = createChart(el, { timeframe: '1min' })
chart.setHistory(history)
const now = t0 + 600
ok('first tick of a new minute appends', chart.push({ price: 111, t: now + 1 }) === 'append')
ok('same tick again is a duplicate', chart.push({ price: 111, t: now + 1 }) === 'duplicate')
ok('later tick updates the live bar', chart.push({ price: 112, t: now + 30 }) === 'update')
ok('older tick in the same bar is accepted but does not move close', chart.push({ price: 90, t: now + 5 }) === 'update' && chart.describe().close === 112)
ok('tick for an older bar is late, not appended', chart.push({ price: 109.9, t: t0 + 9 * 60 + 10 }) === 'late')
ok('garbage is rejected', chart.push({ price: 'x', t: now }) === 'invalid')
chart.merge([{ t: t0 - 60, o: 99, h: 100, l: 98, c: 99.5 }])
ok('older page merges in front', chart.describe().bars >= 11)
chart.resize(300, 200)
ok('resize keeps data', chart.describe().close === 112)
chart.destroy(); chart.destroy()
ok('destroy is idempotent', chart.destroyed && el.children.length === 0 && timers.size === 0)
document.getElementById('out').textContent = out.join('\n')
window.harnessResult = out
