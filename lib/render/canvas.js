// Canvas renderer: draws a scene (display list) and nothing else. Knows no bars, no scales.
// Porting to Flutter means rewriting this file as a CustomPainter over the same five ops.

export function draw(ctx, ops, dpr) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  for (const o of ops) {
    ctx.globalAlpha = o.alpha ?? 1
    ctx.setLineDash(o.dash ?? [])
    switch (o.op) {
      case 'rect': ctx.fillStyle = o.fill; ctx.fillRect(o.x, o.y, o.w, o.h); break
      case 'rects': {
        ctx.fillStyle = o.fill
        const d = o.data
        for (let i = 0; i < d.length; i += 4) ctx.fillRect(d[i], d[i + 1], d[i + 2], d[i + 3])
        if (o.stroke) { // hollow bodies: outline drawn on the half pixel so it stays crisp
          ctx.strokeStyle = o.stroke; ctx.lineWidth = 1; ctx.beginPath()
          for (let i = 0; i < d.length; i += 4) ctx.rect(d[i] + 0.5, d[i + 1] + 0.5, d[i + 2] - 1, d[i + 3] - 1)
          ctx.stroke()
        }
        break
      }
      case 'segments': {
        const d = o.data; if (!d.length) break
        ctx.strokeStyle = o.stroke; ctx.lineWidth = o.width ?? 1; ctx.beginPath()
        for (let i = 0; i < d.length; i += 4) { ctx.moveTo(d[i], d[i + 1]); ctx.lineTo(d[i + 2], d[i + 3]) }
        ctx.stroke(); break
      }
      case 'polyline': {
        const d = o.data; if (d.length < 4) break
        ctx.strokeStyle = o.stroke; ctx.lineWidth = o.width ?? 1; ctx.lineJoin = 'round'; ctx.beginPath(); ctx.moveTo(d[0], d[1])
        for (let i = 2; i < d.length; i += 2) ctx.lineTo(d[i], d[i + 1])
        ctx.stroke(); break
      }
      case 'area': {
        const a = o.top, b = o.bottom; if (a.length < 4) break
        ctx.fillStyle = o.fill; ctx.beginPath(); ctx.moveTo(a[0], a[1])
        for (let i = 2; i < a.length; i += 2) ctx.lineTo(a[i], a[i + 1])
        for (let i = b.length - 2; i >= 0; i -= 2) ctx.lineTo(b[i], b[i + 1])
        ctx.closePath(); ctx.fill(); break
      }
      case 'text': {
        ctx.font = o.font; ctx.textAlign = o.align ?? 'left'; ctx.textBaseline = 'alphabetic'
        if (o.box) { // a label background; with `border` it becomes a pill: padding 7, radius 6
          const w = ctx.measureText(o.text).width, x = o.align === 'center' ? o.x - w / 2 : o.align === 'right' ? o.x - w : o.x
          const p = o.border ? 7 : 3, h = o.border ? 22 : 15, top = o.y - (o.border ? 15 : 11)
          ctx.globalAlpha = o.border ? 1 : 0.85; ctx.fillStyle = o.box; ctx.beginPath()
          ctx.roundRect ? ctx.roundRect(x - p, top, w + p * 2, h, o.border ? 6 : 2) : ctx.rect(x - p, top, w + p * 2, h); ctx.fill()
          if (o.border) { ctx.strokeStyle = o.border; ctx.lineWidth = 1; ctx.stroke() }
          ctx.globalAlpha = 1
        }
        ctx.fillStyle = o.fill; ctx.fillText(o.text, o.x, o.y); break
      }
    }
  }
  ctx.globalAlpha = 1; ctx.setLineDash([])
}
