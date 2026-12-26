import type { Lie, Point, Poly } from "./types.ts";
import { heading } from "./parcels.ts";

// The lie of the land. A city is laid out on a flat sheet of straight cuts,
// where every file is given its ground exactly, and the sheet is then bent
// into an island: rivers wind, avenues follow the ground and the coast has
// capes and bays, all by the same bend, so that whatever met on the sheet
// still meets.
//
// The bend is a few shears one after another. A shear slides the land along
// one way by a wave that runs across it, and moves no more ground out of any
// place than it moves in: every lot, district and region has the area it
// was given, whatever shape it comes to. Long waves make the island, shorter
// ones the turns of a river.
//
// Which way the waves run and where they begin hangs on the name of the
// repository and on nothing else: a repository keeps its island from one
// commit to the next, and no two have the same. `size` is that of the
// island, and the bend is in its measure.
//
// How far the land moves is a balance. The more it is bent, the more an
// island it looks and the more askew the lots are, and a building, which
// stays a rectangle, has then to be smaller than its lines ask for.
//
// Each row: how long the wave is, how far it moves the land, both in units
// of the largest island, and which way it runs, in turns of a circle.
const WAVES = [
  [3300, 195, 0.02],
  [2900, 172, 0.27],
  [1750, 58, 0.13],
  [1500, 48, 0.4],
  [860, 13, 0.06],
  [790, 11, 0.31],
];
export function lie(name: string, size = 1): Lie {
  const waves = WAVES.map(([length, reach, way], i) => {
    // `heading` gives a number between -0.64 and 0.64 for a name.
    const roll = (what: string) => heading(name + "~" + what + i) / 1.28 + 0.5,
      angle = 2 * Math.PI * (way + 0.16 * (roll("way") - 0.5));
    return {
      // The way the wave runs; the land slides square to it.
      x: Math.cos(angle),
      y: Math.sin(angle),
      k: (2 * Math.PI) / (length * size * (0.88 + 0.24 * roll("long"))),
      reach: reach * size * (0.85 + 0.3 * roll("far")),
      from: 2 * Math.PI * roll("from"),
    };
  });
  const moved = (x: number, y: number) => {
    for (let i = 0; i < WAVES.length; i++) {
      const w = waves[i],
        s = w.reach * Math.sin(w.k * (x * w.x + y * w.y) + w.from);
      x -= s * w.y;
      y += s * w.x;
    }
    return { x: x - o.x, y: y - o.y };
  };
  // The middle of the sheet stays the middle of the island.
  let o = { x: 0, y: 0 };
  o = moved(0, 0);
  // Whatever else is known of a place goes with it.
  const to = <Q extends Point>(q: Q): Q => {
    const { x, y } = moved(q.x, q.y),
      copy = { ...q };
    copy.x = x;
    copy.y = y;
    return copy;
  };
  // For whoever is told the bend in numbers alone, that shift is two waves
  // more, which slide all of the land by as much.
  waves.push({ x: 1, y: 0, k: 0, reach: -o.y, from: Math.PI / 2 });
  waves.push({ x: 0, y: 1, k: 0, reach: o.x, from: Math.PI / 2 });
  return {
    to,
    // The same as a row of numbers, for `city/src/streets.rs`.
    told: waves.flatMap((w) => [w.x, w.y, w.k, w.reach, w.from]),
    // Which way what ran along `angle` at a place runs there now.
    turned(q: Point, angle: number, a = moved(q.x, q.y)) {
      const b = moved(q.x + Math.cos(angle), q.y + Math.sin(angle));
      return Math.atan2(b.y - a.y, b.x - a.x);
    },
    // A ring, or a line, with its long sides told in short ones first.
    ring(points: Poly, step = Infinity, closed = true) {
      const line: Poly = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i],
          b = points[(i + 1) % points.length];
        line.push(moved(a.x, a.y));
        if (!closed && i === points.length - 1) break;
        const count = parts(a, b, step);
        for (let k = 1; k < count; k++)
          line.push(
            moved(
              a.x + ((b.x - a.x) * k) / count,
              a.y + ((b.y - a.y) * k) / count,
            ),
          );
      }
      return line;
    },
  };
}
function parts(a: Point, b: Point, step: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  // Most sides are a good deal shorter than a step.
  if (dx * dx + dy * dy < 0.99 * step * step) return 1;
  return Math.max(1, Math.ceil(Math.hypot(dx, dy) / step));
}
