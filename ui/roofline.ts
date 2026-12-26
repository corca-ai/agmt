import type { Form, Poly, Tier } from "./types.ts";
import { crest, plain, seat } from "./massing.ts";

// The outlines of a building as the camera sees it, for what is drawn over
// the picture of the city.

// The corners of a footprint on the screen, and its middle.
interface Footprint {
  points: Poly;
  cx: number;
  cy: number;
}
type Row = ArrayLike<number>;

// A footprint in one path, lifted by `rise` pixels.
export function trace(ctx: CanvasRenderingContext2D, points: Poly, rise = 0) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y - rise);
  for (let i = 1; i < points.length; i++)
    ctx.lineTo(points[i].x, points[i].y - rise);
  ctx.closePath();
}
// The foot and the head of the tier being drawn, kept from one to the next
// so that nothing is allocated for them.
let BX = new Float64Array(16),
  BY = new Float64Array(16),
  TX = new Float64Array(16),
  TY = new Float64Array(16);
function ring(ctx: CanvasRenderingContext2D, xs: Row, ys: Row, n: number) {
  ctx.moveTo(xs[0], ys[0]);
  for (let i = 1; i < n; i++) ctx.lineTo(xs[i], ys[i]);
  ctx.closePath();
}
// Fill the scratch rings for one tier of a building at its current rise.
function tierRings(b: Footprint, form: Form, t: Tier, rise: number) {
  const points = b.points,
    n = points.length,
    about = seat(form, t, points, b.cx, b.cy),
    ax = about.x,
    ay = about.y;
  if (n > BX.length) {
    BX = new Float64Array(2 * n);
    BY = new Float64Array(2 * n);
    TX = new Float64Array(2 * n);
    TY = new Float64Array(2 * n);
  }
  const lo = t.lo * rise,
    hi = t.hi * rise;
  for (let i = 0; i < n; i++) {
    const x = points[i].x - ax,
      y = points[i].y - ay,
      top = crest(form, t, points, i, about);
    BX[i] = ax + x * t.s0;
    BY[i] = ay + y * t.s0 - lo;
    TX[i] = top.x;
    TY[i] = top.y - hi;
    if (t.shed) TY[i] += form.slope![i] * (hi - lo) * 0.92;
  }
  return n;
}
// Every roof line of a building in one path, for the selection outline.
export function roofline(
  ctx: CanvasRenderingContext2D,
  b: Footprint,
  form: Form,
  rise: number,
  detailed: boolean,
) {
  if (!detailed || rise <= 0.3 || form.tiers === plain)
    return trace(ctx, b.points, rise);
  ctx.beginPath();
  for (const t of form.tiers) {
    const n = tierRings(b, form, t, rise);
    if (t.s1) ring(ctx, TX, TY, n);
    else
      for (let i = 0; i < n; i++) {
        ctx.moveTo(BX[i], BY[i]);
        ctx.lineTo(TX[i], TY[i]);
      }
  }
}
