import type { Building, Place, Point, Poly, Region, Tree } from "./types.ts";
import { rolling } from "./hills.ts";
import { area, bounds, centroid, inset } from "./parcels.ts";

// What a lot has besides its building: the trees of a garden, a lawn, and the
// water it may stand by. The city is painted from it in cityMesh.ts.

// The lawn round a building that takes up little of its lot, how wide the
// lot is and the district it is of.
export interface Lawn {
  ring: Poly;
  trees: Tree[];
  wide: number;
  of: Place;
}
// A few sides of a ring one after another, with the circle round them.
interface Run extends Point {
  r: number;
  part: Poly;
}

// What grows on a lot in a village. A house has a tree or two at the edge
// of its garden, larger the longer the file has been left alone; a lot
// with no house on it, left alone long enough, is an orchard.
export function grown(shape: Building) {
  const { p, form, height } = shape,
    poly = p.tile.poly,
    c = p.center,
    era = p.era ?? 1,
    trees: Tree[] = [];
  // Nothing grows on the lot of a file that is not there.
  if (p.absent) return trees;
  if (height) {
    const count = Math.min(poly.length, 2 + ((form.seed >>> 7) % 2));
    for (let k = 0; k < count; k++) {
      const v = poly[((form.seed >>> 4) + k) % poly.length],
        r = Math.min(
          [2.4, 2.8, 3.3, 3.8][era],
          0.16 * Math.hypot(v.x - c.x, v.y - c.y),
        );
      if (r >= 0.8)
        trees.push({
          x: c.x + (v.x - c.x) * 0.93,
          y: c.y + (v.y - c.y) * 0.93,
          r,
        });
    }
    return trees;
  }
  if (era < 2) return trees;
  const { x, y, w, h } = p.tile,
    r = era > 2 ? 2.1 : 1.7,
    step = 5.6;
  for (let j = 0.5; j * step < h && trees.length < 80; j++)
    for (let i = 0.5; i * step < w && trees.length < 80; i++) {
      const q = { x: x + i * step, y: y + j * step, r };
      if (within(poly, q) && clear(poly, q) >= r + 0.6) trees.push(q);
    }
  return trees;
}
// A building that takes up little of its lot has a lawn on the rest of it,
// with a few trees in loose groups. It is far darker and greyer than a
// park: a park is a place on the map and this is only ground.
export function lawnOf(p: Place): Lawn | null {
  if (p.village || p.absent || !p.plot?.poly) return null;
  const { poly } = p.plot,
    house = p.tile.poly,
    wide = Math.sqrt(Math.abs(area(poly)));
  if (wide < 14 || Math.abs(area(house)) > 0.5 * wide * wide) return null;
  const ring = inset(poly, centroid(poly), 0.86),
    trees: Tree[] = [];
  // A small one is only grass.
  if (wide > 20) {
    const { x, y, w, h } = bounds(ring),
      home = p.tile,
      step = Math.max(6, wide / 9);
    for (let j = 0; j * step < h; j++)
      for (let i = 0; i * step < w; i++) {
        const roll = Math.abs(
            Math.sin((x + i) * 12.9898 + (y + j) * 78.233) * 43758.5453,
          ),
          q = {
            x: x + (i + 0.2 + 0.6 * (roll % 1)) * step,
            y: y + (j + 0.2 + 0.6 * ((roll * 7.13) % 1)) * step,
            r: 1.5 + 1.1 * ((roll * 3.7) % 1),
          },
          gap = q.r + 1.2;
        // They stand together in some places and leave others open.
        if (rolling(q.x, q.y, 0.16) < 0.52) continue;
        if (!within(ring, q) || clear(ring, q) < q.r + 0.8) continue;
        // Clear of the building, which is asked about closely only where
        // the box round it is not enough.
        if (
          q.x > home.x - gap &&
          q.x < home.x + home.w + gap &&
          q.y > home.y - gap &&
          q.y < home.y + home.h + gap &&
          (within(house, q) || apart(house, q) < gap)
        )
          continue;
        trees.push(q);
      }
  }
  return { ring, trees, wide, of: p.parent };
}
// How far a point outside a ring is from it.
function apart(poly: Poly, q: Point) {
  let least = Infinity;
  for (const [i, a] of poly.entries()) {
    const b = poly[(i + 1) % poly.length],
      dx = b.x - a.x,
      dy = b.y - a.y,
      t = Math.min(
        1,
        Math.max(
          0,
          ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1),
        ),
      );
    least = Math.min(least, Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y));
  }
  return least;
}
// How far a point inside a lot is from the nearest of its sides.
function clear(poly: Poly, q: Point) {
  let gap = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length],
      dx = b.x - a.x,
      dy = b.y - a.y;
    if (dx || dy)
      gap = Math.min(
        gap,
        Math.abs(dx * (q.y - a.y) - dy * (q.x - a.x)) / Math.hypot(dx, dy),
      );
  }
  return gap;
}
function within(poly: Poly, q: Point) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (
      a.y > q.y !== b.y > q.y &&
      q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

// The buildings that stand so near a channel that its water mirrors them.
export function byWater(files: Place[]) {
  const found = new Set<Place>(),
    banks = new Map<Region, Run[]>();
  for (const p of files) {
    const r = p.parent?.region;
    if (!r?.water) continue;
    let bank = banks.get(r);
    if (!bank) banks.set(r, (bank = runsOf(r.poly)));
    const { x, y } = p.center,
      gap = Math.sqrt((x - r.center.x) ** 2 + (y - r.center.y) ** 2) * 0.085,
      reach = gap + Math.sqrt(area(p.tile.poly)) * 0.9;
    if (nears(bank, x, y, reach)) found.add(p);
  }
  return found;
}
// The sides of a ring in runs of a few, each with a circle round it: a
// place farther from the circle than it asks about is far from all of them.
const RUN = 12;
function runsOf(poly: Poly) {
  const runs: Run[] = [];
  for (let from = 0; from < poly.length; from += RUN) {
    const part: Poly = [];
    for (let i = from; i <= Math.min(from + RUN, poly.length); i++)
      part.push(poly[i % poly.length]);
    const x = part.reduce((n, q) => n + q.x, 0) / part.length,
      y = part.reduce((n, q) => n + q.y, 0) / part.length;
    const r = Math.max(...part.map((q) => Math.hypot(q.x - x, q.y - y)));
    runs.push({ x, y, r, part });
  }
  return runs;
}
// Whether any side of a ring comes nearer to a place than `reach`.
function nears(runs: Run[], x: number, y: number, reach: number) {
  for (const run of runs) {
    const far = run.r + reach + 1e-6;
    if ((x - run.x) ** 2 + (y - run.y) ** 2 > far * far) continue;
    for (let i = 1; i < run.part.length; i++) {
      const a = run.part[i - 1],
        b = run.part[i],
        ex = b.x - a.x,
        ey = b.y - a.y,
        t = Math.max(
          0,
          Math.min(1, ((x - a.x) * ex + (y - a.y) * ey) / (ex * ex + ey * ey)),
        );
      if ((a.x + ex * t - x) ** 2 + (a.y + ey * t - y) ** 2 < reach * reach)
        return true;
    }
  }
  return false;
}
