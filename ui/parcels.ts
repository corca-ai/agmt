// Geometry of plots: how large they are and by what steps, how they are cut in
// two, and what stands in them. Every plot is convex until the land is bent.
import type { Point, Poly, Shape } from "./types.ts";

// The ground is not divided by the lines of the files as they are counted,
// but by the step each count is nearest to on a ladder: a file that grows
// by a line keeps its lot, and with it everything around it keeps its
// place. Only a file, a district or a city that has grown past a step is
// given more room, and what stands beside it moves over. The steps of a
// file are a quarter apart, those of a district and of a group of them an
// eighth, and those of the island itself a tenth.
export function rung(mass: number, ratio: number) {
  const step = Math.log(ratio);
  return Math.exp(Math.round(Math.log(Math.max(1, mass)) / step) * step);
}
// How far apart the steps of a district are.
export const DISTRICT = 1.125;

// The room there is for a building in a plot: a rectangle that lies along
// `u, v`. One of no area has nothing else told of it.
interface Room {
  area: number;
  x: number;
  y: number;
  w: number;
  h: number;
  u: number;
  v: number;
}
// How far a plot reaches as it is seen along one way and across it.
export interface Axes {
  u: number;
  v: number;
  l: number;
  r: number;
  t: number;
  b: number;
}

// The area of a plot, which is positive where its corners go round clockwise
// on the screen, as those of every plot do.
export function area(poly: Poly) {
  let sum = 0;
  const o = poly[0];
  for (let i = 2; i < poly.length; i++) {
    const a = poly[i - 1],
      b = poly[i];
    sum += (a.x - o.x) * (b.y - o.y) - (b.x - o.x) * (a.y - o.y);
  }
  return sum / 2;
}
export function bounds(poly: Poly): Shape {
  let x = Infinity,
    y = Infinity,
    r = -Infinity,
    b = -Infinity;
  for (const p of poly) {
    x = Math.min(p.x, x);
    y = Math.min(p.y, y);
    r = Math.max(r, p.x);
    b = Math.max(b, p.y);
  }
  return { x, y, w: r - x, h: b - y, poly };
}
export function centroid(poly: Poly) {
  let x = 0,
    y = 0,
    total = 0;
  const o = poly[0];
  for (let i = 2; i < poly.length; i++) {
    const a = poly[i - 1],
      b = poly[i];
    const w = (a.x - o.x) * (b.y - o.y) - (b.x - o.x) * (a.y - o.y);
    total += w;
    x += (o.x + a.x + b.x) * w;
    y += (o.y + a.y + b.y) * w;
  }
  return { x: x / (3 * total), y: y / (3 * total) };
}
export function inset(poly: Poly, c: Point, scale: number) {
  return poly.map((p: Point) => ({
    x: c.x + (p.x - c.x) * scale,
    y: c.y + (p.y - c.y) * scale,
  }));
}
// A convex plot drawn in from each of its sides by that side's own
// measure: what is left of it when a strip is taken off along every side.
// Nothing is returned where nothing is left.
export function setback(poly: Poly, margins: number[]) {
  const c = centroid(poly);
  let ring = poly;
  for (let i = 0; i < poly.length && ring.length >= 3; i++) {
    const m = margins[i];
    if (!(m > 0)) continue;
    const a = poly[i],
      b = poly[(i + 1) % poly.length],
      length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-9) continue;
    // Square to the side, toward the middle of the plot.
    let nx = -(b.y - a.y) / length,
      ny = (b.x - a.x) / length;
    if ((c.x - a.x) * nx + (c.y - a.y) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    const inside = (q: Point) => (q.x - a.x) * nx + (q.y - a.y) * ny - m,
      next: Poly = [];
    let p = ring[0],
      dp = inside(p);
    for (let k = 1; k <= ring.length; k++) {
      const q = ring[k === ring.length ? 0 : k],
        dq = inside(q);
      if (dp >= 0) next.push(p);
      if (dp >= 0 !== dq >= 0) {
        const t = dp / (dp - dq);
        next.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
      p = q;
      dp = dq;
    }
    ring = next;
  }
  return ring.length >= 3 && Math.abs(area(ring)) > 1e-9 ? ring : null;
}
// Whether the side from `a` to `b` lies along one of the sides of `outline`.
export function edging(a: Point, b: Point, outline: Poly) {
  const mx = (a.x + b.x) / 2,
    my = (a.y + b.y) / 2;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i],
      q = outline[(i + 1) % outline.length],
      dx = q.x - p.x,
      dy = q.y - p.y,
      off = (a.x - p.x) * dy - (a.y - p.y) * dx;
    // Nearly every side is told to be another one here, before its length is
    // worked out.
    if (off * off > 1.1e-8 * (dx * dx + dy * dy)) continue;
    const length = Math.hypot(dx, dy);
    if (length < 1e-9) continue;
    const t = ((mx - p.x) * dx + (my - p.y) * dy) / length;
    if (
      Math.abs(off) / length < 1e-4 &&
      Math.abs((b.x - p.x) * dy - (b.y - p.y) * dx) / length < 1e-4 &&
      t > -1e-4 &&
      t < length + 1e-4
    )
      return true;
  }
  return false;
}
// The largest rectangle that goes into a convex plot with its sides along
// `angle` and across it, found among those whose ends lie on `steps` lines
// across the plot: between two of the lines a rectangle is as tall as the
// plot is at the shorter of them. A plot that bulges is not cut by it,
// since all four corners are inside. A rectangle counts for no more than
// can be built on it, which is `most` times as long as it is wide: a wide
// one that is shorter is found before a sliver the whole length of the
// plot. One that counts for `floor` or less is of no use to the caller: none
// is returned then, and most of the search is left out.
// This is done several times for every building of a city, so the rows it
// works in are kept from one time to the next.
let room = 0,
  xs: Float64Array,
  ys: Float64Array,
  lo: Float64Array,
  hi: Float64Array,
  places: Float64Array,
  met: Uint8Array;
function within(
  poly: Poly,
  angle: number,
  steps: number,
  most: number,
  floor = 0,
): Room {
  const u = Math.cos(angle),
    v = Math.sin(angle),
    n = poly.length;
  if (room < Math.max(n, steps + 1)) {
    room = 2 * Math.max(n, steps + 1);
    xs = new Float64Array(room);
    ys = new Float64Array(room);
    lo = new Float64Array(room);
    hi = new Float64Array(room);
    places = new Float64Array(room);
    met = new Uint8Array(room);
  }
  let l = Infinity,
    r = -Infinity;
  for (let i = 0; i < n; i++) {
    xs[i] = poly[i].x * u + poly[i].y * v;
    ys[i] = poly[i].y * u - poly[i].x * v;
    l = Math.min(l, xs[i]);
    r = Math.max(r, xs[i]);
  }
  // A hair inside the ends, where the plot has a height.
  for (let k = 0; k <= steps; k++) {
    lo[k] = Infinity;
    hi[k] = -Infinity;
    met[k] = 0;
    places[k] =
      l + ((r - l) * (k + (k === 0 ? 0.02 : k === steps ? -0.02 : 0))) / steps;
  }
  // Each side is asked only of the places it passes over.
  const scale = steps / (r - l || 1);
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const x0 = xs[j],
      x1 = xs[i];
    if (x0 === x1) continue;
    const first = Math.max(0, Math.floor((Math.min(x0, x1) - l) * scale) - 1),
      last = Math.min(steps, Math.ceil((Math.max(x0, x1) - l) * scale) + 1);
    for (let k = first; k <= last; k++) {
      const x = places[k];
      if ((x0 - x) * (x1 - x) > 0) continue;
      met[k]++;
      const y = ys[j] + ((ys[i] - ys[j]) * (x - x0)) / (x1 - x0);
      if (y < lo[k]) lo[k] = y;
      if (y > hi[k]) hi[k] = y;
    }
  }
  // A long plot on bent land may be curved so much that one line across it runs
  // out of the plot and into it again. Between its first side and its last
  // there is other ground then, so only the longest stretch inside counts.
  for (let k = 0; k <= steps; k++) if (met[k] > 2) longest(n, k);
  // A corner that comes into a bent plot between two of those places takes
  // from the room on both sides of it. No plot with straight sides has one.
  const stride = (r - l) / steps || 1;
  for (let i = 0; i < n; i++) {
    const at = (xs[i] - l) / stride,
      k = Math.min(steps - 1, Math.floor(at)),
      t = at - k,
      y = ys[i],
      low = lo[k] + (lo[k + 1] - lo[k]) * t,
      high = hi[k] + (hi[k + 1] - hi[k]) * t;
    if (y - low < high - y) {
      if (y > low + 1e-9) {
        lo[k] = Math.max(lo[k], y);
        lo[k + 1] = Math.max(lo[k + 1], y);
      }
    } else if (y < high - 1e-9) {
      hi[k] = Math.min(hi[k], y);
      hi[k + 1] = Math.min(hi[k + 1], y);
    }
  }
  let found = floor,
    any = false,
    from = 0,
    to = 0,
    over = 0,
    under = 0;
  for (let i = 0; i < steps; i++) {
    // As high as there is room all the way along: the edge of a plot on
    // bent land may come in between the two ends.
    let top = lo[i],
      bottom = hi[i];
    for (let j = i + 1; j <= steps; j++) {
      top = Math.max(top, lo[j]);
      bottom = Math.min(bottom, hi[j]);
      // It only gets lower from here: as wide as there is room, it would
      // not be larger than what was found.
      const tall = bottom - top;
      if (tall * (((r - l) * (steps - i)) / steps) <= found) break;
      // Nor would it be, however wide, where it is too low to count for
      // more than that.
      if (most * tall * tall <= found) break;
      const wide = ((r - l) * (j - i)) / steps;
      const size = Math.min(wide * tall, most * Math.min(wide, tall) ** 2);
      if (size > found) {
        found = size;
        any = true;
        from = i;
        to = j;
        over = top;
        under = bottom;
      }
    }
  }
  if (!any) return { area: 0 } as Room;
  return {
    area: found,
    x: l + ((r - l) * (from + to)) / 2 / steps,
    y: (over + under) / 2,
    w: ((r - l) * (to - from)) / steps,
    h: under - over,
    u,
    v,
  };
}
// Narrows row `k` of `within` to the longest stretch of its line that lies in
// the plot of `n` corners. A corner on the line is counted with one of its two
// sides alone, so that the line goes in and out by turns.
function longest(n: number, k: number) {
  const x = places[k],
    crossed: number[] = [];
  for (let i = 0, j = n - 1; i < n; j = i++)
    if (xs[j] > x !== xs[i] > x)
      crossed.push(ys[j] + ((ys[i] - ys[j]) * (x - xs[j])) / (xs[i] - xs[j]));
  crossed.sort((a, b) => a - b);
  let most = -Infinity;
  for (let i = 1; i < crossed.length; i += 2)
    if (crossed[i] - crossed[i - 1] > most) {
      most = crossed[i] - crossed[i - 1];
      lo[k] = crossed[i - 1];
      hi[k] = crossed[i];
    }
}
// The rectangle a building stands on in a plot, covering `share` of it.
// It lies along `way`, the way the district around it is laid out, however
// much more a rectangle that lies another way would hold: a building gives
// up some of its floor to stand in line with its neighbours. Only where
// none goes in that way, or no way is given, the largest that goes in
// along one of the plot's own sides is looked for, which stands square to
// a street at least. Of the rectangle found only the middle is built on, and
// no more than `LONG` times as long as wide where the plot is not too narrow
// for that, and never more than `MOST` times: in a plot narrower than that
// less is built than was asked, and nothing stands as thin as a wall. A plot
// too pointed to hold that much of itself in a rectangle (a triangle holds
// half) is built on as far as it goes. Corners run the way the plot's do.
const LONG = 2,
  MOST = 2.5;
// `front` is a place on the street the plot looks onto, where it has one:
// the building then stands at that side of the room there is for it, as
// wide as the room, with its yard behind it, and the buildings of a row
// stand wall to wall along their street.
export function rectangle(
  poly: Poly,
  share: number,
  way?: number,
  steps = 24,
  front?: Point,
) {
  const n = poly.length,
    asked = share * Math.abs(area(poly)),
    quarter = Math.PI / 2;
  let best = { area: 0 } as Room;
  if (way !== undefined)
    best = within(poly, ((way % quarter) + quarter) % quarter, steps, MOST);
  if (!best.area) {
    const tried: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = poly[i],
        b = poly[(i + 1) % n];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) continue;
      const angle =
        ((Math.atan2(b.y - a.y, b.x - a.x) % quarter) + quarter) % quarter;
      if (tried.some((t) => Math.abs(t - angle) < 0.01)) continue;
      tried.push(angle);
      // Only one that is larger by more than a fiftieth takes the place
      // of the one before it.
      const found = within(poly, angle, steps, MOST, best.area * 1.02);
      if (found.area > best.area * 1.02) best = found;
    }
  }
  if (!best.area) return null;
  const size = Math.min(asked, best.area),
    long = Math.max(best.w, best.h),
    short = Math.min(best.w, best.h),
    // As wide as it may be for its length, or as wide as there is room.
    across = Math.min(short, Math.sqrt(size / Math.min(long / short, LONG))),
    along = size / across,
    { u, v } = best;
  let w = (best.w >= best.h ? along : across) / 2,
    h = (best.w >= best.h ? across : along) / 2,
    { x, y } = best;
  if (front) {
    // Where the street lies, as the room is turned.
    const fx = front.x * u + front.y * v - x,
      fy = front.y * u - front.x * v - y,
      level = Math.abs(fy) * best.w >= Math.abs(fx) * best.h,
      wide = level ? best.w : best.h,
      deep = level ? best.h : best.w,
      // All the way along the street, unless that is a wall and no house.
      face = Math.min(wide, Math.sqrt(size * MOST)),
      back = Math.min(deep, size / face),
      shift = (Math.sign(level ? fy : fx) * (deep - back)) / 2;
    w = (level ? face : back) / 2;
    h = (level ? back : face) / 2;
    if (level) y += shift;
    else x += shift;
  }
  const corner = (sx: number, sy: number) => ({
    x: (x + sx * w) * u - (y + sy * h) * v,
    y: (x + sx * w) * v + (y + sy * h) * u,
  });
  const ring = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  return area(ring) * area(poly) < 0 ? ring.reverse() : ring;
}
// How far a point is from the nearest side of a plot it lies in: less than
// nothing where it lies outside.
export function clearance(poly: Poly, c: Point) {
  let gap = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length],
      dx = b.x - a.x,
      dy = b.y - a.y;
    if (dx || dy)
      gap = Math.min(
        gap,
        (dx * (c.y - a.y) - dy * (c.x - a.x)) / Math.hypot(dx, dy),
      );
  }
  return gap;
}
// An angle for a name, between -0.64 and 0.64 and always the same for the same
// name: whatever is to look arbitrary and stay as it is goes by this.
export function heading(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++)
    h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h >>> 0) / 4294967296 - 0.5) * 1.28;
}
// The way a plot runs: the way of the side along which, and square to
// which, most of the length of its edge lies. Where two ways have as good
// as the same length the one met first going round stays, so the answer
// does not hang on a hair. The answer is within an eighth of a turn either
// side of level, so that ground that lies level or upright, as much of an
// island does, is in the middle of the range and not at an end, where a hair
// would turn it by a quarter.
export function bearing(poly: Poly) {
  const quarter = Math.PI / 2,
    n = poly.length,
    ways: number[] = [],
    lengths: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i],
      b = poly[(i + 1) % n];
    ways.push(Math.atan2(b.y - a.y, b.x - a.x));
    lengths.push(Math.hypot(b.x - a.x, b.y - a.y));
  }
  let most = 0,
    way = 0;
  for (let i = 0; i < n; i++) {
    let along = 0;
    for (let j = 0; j < n; j++) {
      const d = ways[j] - ways[i];
      if (Math.abs(d - Math.round(d / quarter) * quarter) < 0.05)
        along += lengths[j];
    }
    if (along > most * 1.05) {
      most = along;
      way = ways[i];
    }
  }
  return way - Math.round(way / quarter) * quarter;
}
// How far a plot reaches along `angle` and across it.
export function frame(poly: Poly, angle: number): Axes {
  const u = Math.cos(angle),
    v = Math.sin(angle);
  let l = Infinity,
    r = -Infinity,
    t = Infinity,
    b = -Infinity;
  for (const p of poly) {
    const x = p.x * u + p.y * v,
      y = p.y * u - p.x * v;
    l = Math.min(l, x);
    r = Math.max(r, x);
    t = Math.min(t, y);
    b = Math.max(b, y);
  }
  return { u, v, l, r, t, b };
}
// The steps a cut goes by are no longer than this part of the smaller side of it.
const FINE = 1 / 16;
// Cuts a plot in two along a line square to the chosen axis, which is moved
// until the first part has exactly `ratio` of the area. With a `step` the line
// is then moved to the nearest place on a scale that is laid over the whole
// city, so that it stays there while the plot and the ratio change a little.
// Where a part is narrow the step is halved until it is short beside it: the
// places of a longer step are places of the shorter one too.
export function partition(
  poly: Poly,
  frame: Axes,
  vertical: boolean,
  ratio: number,
  step = 0,
): [Poly, Poly] {
  const { u, v, l, r, t, b } = frame;
  const nx = vertical ? u : -v,
    ny = vertical ? v : u;
  const values = poly.map((p: Point) => p.x * nx + p.y * ny);
  function half(at: number, sign: number) {
    const result: Poly = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j],
        b = poly[i],
        da = values[j] - at,
        db = values[i] - at;
      if (da * db < 0) {
        const f = da / (da - db);
        result.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
      }
      if (sign * db <= 0) result.push(b);
    }
    return result;
  }
  // The area of `half(at, 1)`, summed corner by corner in the same order
  // without building the half, and the width of the plot along the cut,
  // which is how fast that area grows as the cut moves.
  let width = 0;
  function below(at: number) {
    let sum = 0,
      count = 0,
      ox = 0,
      oy = 0,
      px = 0,
      py = 0,
      cx = 0,
      cy = 0,
      crossed = false;
    width = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j],
        b = poly[i],
        da = values[j] - at,
        db = values[i] - at;
      for (let pass = 0; pass < 2; pass++) {
        let x, y;
        if (pass === 0) {
          if (da * db >= 0) continue;
          const f = da / (da - db);
          x = a.x + (b.x - a.x) * f;
          y = a.y + (b.y - a.y) * f;
          if (crossed) width = Math.hypot(x - cx, y - cy);
          cx = x;
          cy = y;
          crossed = true;
        } else {
          if (db > 0) continue;
          x = b.x;
          y = b.y;
        }
        if (count === 0) {
          ox = x;
          oy = y;
        } else if (count > 1)
          sum += (px - ox) * (y - oy) - (x - ox) * (py - oy);
        px = x;
        py = y;
        count++;
      }
    }
    return sum / 2;
  }
  // Newton's steps from the middle, kept between the two cuts already known
  // to be too small and too large, with a plain halving wherever a step
  // would leave them. A handful of steps reach what halving takes 48 for.
  let lo = vertical ? l : t,
    hi = vertical ? r : b;
  const whole = area(poly),
    target = whole * ratio;
  let at = (lo + hi) / 2;
  for (let k = 0; k < 64; k++) {
    const miss = below(at) - target;
    if (miss < 0) lo = at;
    else hi = at;
    if (Math.abs(miss) <= 1e-13 * whole || hi - lo <= 1e-12) break;
    const next = width > 0 ? at - miss / width : NaN;
    at = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  if (step) {
    const most =
      FINE * Math.min(at - (vertical ? l : t), (vertical ? r : b) - at);
    if (most > 0) {
      while (step > most) step /= 2;
      at = Math.round(at / step) * step;
    }
  }
  return [half(at, 1), half(at, -1)];
}
