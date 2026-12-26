// The land between the city and its water: the shores along rivers and coast,
// the woods on them, and the islets off the coast. It is scenery on the flat
// sheet still, as what rivers.ts decides is.
import type { Coast, Point, Poly, Region, Side, Tree, Water } from "./types.ts";
import { rolling } from "./hills.ts";
import { heading } from "./parcels.ts";

// Whether a side lies along the edge of the city.
export type Outer = (a: Point, b: Point) => boolean;
// What a shelf comes to at a corner: how much of the gap is land there, from
// how far along each of the two sides it changes to that, and whether a
// channel opens there or the land runs out into a point.
interface Bend {
  t: number;
  reach: number[];
  mouth?: boolean;
  spit?: boolean;
}

// The water is given its shape by the land left between it and the quay,
// not by the quay: the districts keep the ground and the straight edges
// they were given, and what is cut to a natural line is the planted
// shelf, wood and sand.
//
// These are parts of the gap: how much of it is land where the water comes
// right up to the city, along an ordinary reach, and at most where the land
// runs out into a point, and how far the water goes from one side of its bed to
// the other.
const QUAY = 0.04,
  SHELF = 0.34,
  SPIT = 0.78,
  WANDER = 0.17,
  // These are lengths in widths of the gap: how far from a corner the shelf
  // starts to change, how far up a channel its mouth begins, and for each width
  // a broad river is broader than what it runs into, how long it takes to
  // narrow to it.
  CORNER = 1.6,
  MOUTH = 4,
  TAPER = 9;
const ease = (v: number) => {
  const t = Math.min(1, Math.max(0, v));
  return t * t * (3 - 2 * t);
};
// One or the other for a place, the same whoever asks.
const flip = (q: Point) => {
  const turn =
    Math.sin(Math.round(q.x * 8) * 12.9898 + Math.round(q.y * 8) * 78.233) *
    43758.5453;
  return turn - Math.floor(turn) < 0.5 ? -1 : 1;
};
// What the shelf comes to at each corner, the one between the side
// before it and the side that starts there, and from how far along
// each of the two it starts to: nothing where the coast goes round it.
function bends(poly: Poly, sides: Side[]) {
  const n = poly.length;
  return poly.map((q, i): Bend | null => {
    const h = (i + n - 1) % n;
    const [before, after] = [sides[h], sides[i]];
    if (before.sea && after.sea) return null;
    const off = [before.off, after.off];
    if (before.sea || after.sea) {
      // A mouth: the channel's own side opens over a long reach.
      const river = before.sea ? 1 : 0;
      return {
        t: QUAY,
        reach: river ? [0, MOUTH * off[1]] : [MOUTH * off[0], 0],
        mouth: true,
      };
    }
    // Of two channels the one cut later ends at the other.
    const stem = before.rank > after.rank ? 0 : 1,
      wide = off[stem],
      narrow = off[1 - stem];
    const p = poly[h],
      r = poly[(i + 1) % n],
      angle =
        Math.acos(
          Math.max(
            -1,
            Math.min(
              1,
              ((p.x - q.x) * (r.x - q.x) + (p.y - q.y) * (r.y - q.y)) /
                (Math.hypot(p.x - q.x, p.y - q.y) *
                  Math.hypot(r.x - q.x, r.y - q.y) || 1),
            ),
          ),
        ) -
        Math.PI / 2,
      lean = Math.max(-1, Math.min(1, angle / 0.5)),
      // Square corners are told apart by the place: the region on one
      // side of the channel that ends there has it before the corner and
      // the one on the other side after, so they come out opposite.
      turn = Math.max(
        -1,
        Math.min(
          1,
          lean + 0.9 * (stem ? -1 : 1) * flip(q) * (1 - Math.abs(lean)),
        ),
      );
    if (wide > 1.25 * narrow) {
      // What is broader than what it runs into narrows to it, a little
      // less on the side the water turns to.
      const reach = [0, 0];
      reach[stem] = TAPER * (wide - narrow);
      reach[1 - stem] = CORNER * narrow;
      return {
        t: Math.max(
          SHELF,
          Math.min(SPIT, 1 - ((1 - SHELF) * narrow) / wide) -
            0.25 * Math.max(0, turn),
        ),
        reach,
        spit: true,
      };
    }
    return turn >= 0
      ? {
          t: QUAY,
          reach: off.map((w) => (1.2 + 2.8 * turn) * w),
        }
      : {
          t: SHELF + (SPIT - SHELF) * -turn,
          reach: off.map((w) => (1.5 + 2 * -turn) * w),
          spit: true,
        };
  });
}
// The coast is one line however many sides it goes round: its corners
// are worn off by the sea.
function wearCoast(
  shore: Water["shore"],
  foot: Poly,
  seas: boolean[],
  grown: number,
) {
  for (let first = 0; first < shore.length; first++) {
    const open = seas[shore[first].side],
      before = seas[shore.at(first - 1)!.side];
    if (!open || (before && !(first === 0 && seas.every(Boolean)))) continue;
    const run = [];
    for (let k = first; run.length < shore.length; k++) {
      const at = k % shore.length;
      if (!seas[shore[at].side]) break;
      run.push(at);
    }
    const worn = wear(
      run.map((at) => shore[at]),
      run.map((at) => foot[at]),
      run.length === shore.length,
      grown,
    );
    run.forEach((at, k) => Object.assign(shore[at], worn[k]));
    if (run.length === shore.length) break;
  }
}
// What the gap comes to at a place that looks out to sea: how much of it is land,
// and how far the land goes out beyond it, both as parts of the gap, which is
// `wide` there. `ends` is how far it is along the coast to the nearest channel
// either way, and `run` how long that coast is in all.
function beach(
  x: number,
  y: number,
  wide: number,
  ends: number[],
  run: number,
  grown: number,
) {
  let kept = 1;
  for (const far of ends) {
    // Round a corner of the coast the land goes on unbroken.
    if (far === Infinity) continue;
    const reach = Math.min(0.45 * run, Math.max(CORNER * wide, 30 * grown));
    kept = Math.min(kept, ease(far / (reach || 1)));
  }
  const land =
    QUAY +
    kept *
      (SHELF +
        0.1 * Math.sin(x * 0.014 + y * 0.018) +
        0.05 * Math.sin(y * 0.044 - x * 0.031) -
        QUAY);
  return [land, (kept * headland(x, y, grown)) / wide];
}
// Vary the planted shelf inside the reserved gap, preserving both road
// coordinates and a continuous channel even where two shelves meet.
//
// Along a channel the water wanders from bank to bank: where the shelf on
// one side is deep the one opposite is shallow, since both are told by
// where on the line of the cut they are. Where two channels meet neither
// bank comes to a square corner. Of the two regions on either side of the
// channel that ends there, the one whose corner is the wider is cut back
// to the quay in a long curve and the other runs out into a point, so the
// water turns into the channel it joins. Where what ends there is much
// broader than what it runs into, it narrows to it over a long reach
// with wood on both sides, and does not stop at it like a dock.
//
// A side that looks out of the city is the coast of the island, and there
// the land does not stop at the edge of the city: it goes out into the
// sea in headlands and draws back in bays, the same as along a region
// that has no channel, and comes back to the quay at each end of the
// coast, where a channel opens. A channel opens as it comes to the sea:
// its banks part into a mouth, and the sand of the coast comes a little
// way up it.
export function shoreline(
  { bank, poly }: Region,
  sides: Side[],
  grown: number,
) {
  const n = poly.length,
    shore: Water["shore"] = [],
    foot: Poly = [],
    trees: Tree[] = [];
  const seas = sides.map((side) => side.sea),
    lengths = bank.map((q: Point, i: number) => {
      const r = bank[(i + 1) % n];
      return Math.hypot(q.x - r.x, q.y - r.y);
    }),
    // How much coast lies between each side that looks out to sea and
    // the nearest channel, going round one way and the other: a short
    // side at the end of a coast is still the end of it.
    run = (i: number, step: number) => {
      let sum = 0;
      for (let k = 1; k < n; k++) {
        const at = (i + step * k + n * k) % n;
        if (!seas[at]) return sum;
        sum += lengths[at];
      }
      return Infinity;
    };
  const corners = bends(poly, sides);
  for (const [i, a] of bank.entries()) {
    const j = (i + 1) % n,
      b = bank[j];
    const length = lengths[i],
      sea = seas[i],
      // On a small island the same line is drawn in shorter strokes.
      count = Math.ceil(length / Math.min(14, 2 + 2.4 * grown)),
      led = sea ? run(i, -1) : 0,
      trailed = sea ? run(i, 1) : 0,
      // The line of the cut, told the same from both its sides, and which
      // of the two this region is on.
      px = poly[j].x - poly[i].x,
      py = poly[j].y - poly[i].y,
      span = Math.hypot(px, py) || 1,
      way = px > 0 || (px === 0 && py > 0) ? 1 : -1,
      ux = (way * px) / span,
      uy = (way * py) / span,
      wave = 26 * Math.max(6, sides[i].ask),
      phase = (poly[i].x * uy - poly[i].y * ux) * 0.37,
      ends: [Bend | null, number][] = [
        [corners[i], 1],
        [corners[j], 0],
      ];
    for (let k = 0; k < count; k++) {
      const u = k / count;
      const x = a.x * (1 - u) + b.x * u,
        y = a.y * (1 - u) + b.y * u;
      const ox = poly[i].x * (1 - u) + poly[j].x * u,
        oy = poly[i].y * (1 - u) + poly[j].y * u,
        gx = ox - x,
        gy = oy - y,
        wide = Math.hypot(gx, gy) || 1;
      let t: number,
        out = 0,
        sand = false;
      if (sea) {
        const ends = [led + u * length, trailed + (1 - u) * length];
        [t, out] = beach(x, y, wide, ends, led + length + trailed, grown);
      } else {
        // How much of itself the reach still is, this near its ends.
        const own = ends.map(([corner, part], e) =>
          corner
            ? ease(
                ((e ? 1 - u : u) * length) /
                  (Math.min(0.48 * length, corner.reach[part]) || 1),
              )
            : 1,
        );
        t =
          SHELF +
          own[0] *
            own[1] *
            (way *
              WANDER *
              Math.sin((2 * Math.PI * (ox * ux + oy * uy)) / wave + phase) +
              0.04 * Math.sin(y * 0.044 - x * 0.031) +
              0.025 * Math.cos(x * 0.096 + y * 0.082));
        ends.forEach(([corner, part], e) => {
          if (!corner) return;
          // A point of land is round at its end.
          const far = (e ? 1 - u : u) * length,
            reach = Math.min(0.48 * length, corner.reach[part]) || 1,
            tip = corner.spit ? 0.45 + 0.55 * ease(far / (0.3 * reach)) : 1;
          t = corner.t * tip + (t - corner.t * tip) * own[e];
          // Sand wants room: a ditch is not sanded shut.
          if ((corner.mouth || corner.spit) && own[e] < 0.6 && wide > 14)
            sand = true;
        });
        t = Math.min(0.86, Math.max(QUAY, t));
      }
      const dx = gx * (t + out),
        dy = gy * (t + out);
      shore.push({ x: x + dx, y: y + dy, side: i, sand });
      foot.push({ x, y });
      if (!sea && t > 0.29 && k > 0) {
        const gap =
          Math.abs(dx * (b.y - a.y) - dy * (b.x - a.x)) /
          Math.hypot(b.x - a.x, b.y - a.y);
        if (gap > 7)
          trees.push({
            x: x + dx * 0.51,
            y: y + dy * 0.51,
            r: Math.min(4.8, gap * 0.35),
          });
      }
    }
  }
  wearCoast(shore, foot, seas, grown);
  wood(trees, foot, shore, grown, (i: number) => seas[shore[i].side]);
  // What is sanded is coast as well, a little way up a mouth.
  const seaward = shore.map((q) => seas[q.side] || q.sand);
  return { shore, foot, trees, seaward };
}

// The city is an island. A region that has drawn back from its neighbours
// has a shore of its own, and where that shore looks out of the city it is
// the coast. A region that has not runs to the very edge of the city: there
// land is added outside the edge, a planted strip of uneven depth with the
// beach along it, and it runs out where the next region's channel opens to
// the sea.
export function coast(
  perimeter: Poly,
  regions: Region[],
  size = 1,
  name = "",
): Coast[] {
  const outer = outward(perimeter);
  const strips: Coast[] = [];
  for (const { poly, water } of regions) {
    if (water) continue;
    const n = poly.length,
      sides = poly.map((a: Point, i: number) => outer(a, poly[(i + 1) % n]));
    if (!sides.some(Boolean)) continue;
    const closed = sides.every(Boolean);
    for (let first = 0; first < n; first++) {
      if (!sides[first] || (!closed && sides[(first + n - 1) % n])) continue;
      const corners = [poly[first]];
      for (let i = first; sides[i % n] && corners.length <= n; i++)
        corners.push(poly[(i + 1) % n]);
      strips.push(strip(corners, closed, size));
      if (closed) break;
    }
  }
  const lines = strips.map((s) => s.line);
  for (const { water } of regions)
    if (water) lines.push(water.shore.filter((_, i) => water.seaward[i]));
  return strips.concat(islets(lines, size, name));
}

// Whether a side of a region lies along the edge of the city.
export function outward(perimeter: Poly): Outer {
  let reach = 0;
  for (const q of perimeter) reach = Math.max(reach, Math.hypot(q.x, q.y));
  const eps = 1e-7 * reach;
  const off = (q: Point, a: Point, b: Point) =>
    Math.abs((q.x - a.x) * (b.y - a.y) - (q.y - a.y) * (b.x - a.x)) /
    (Math.hypot(b.x - a.x, b.y - a.y) || 1);
  return (a: Point, b: Point) =>
    perimeter.some((p: Point, i: number) => {
      const q = perimeter[(i + 1) % perimeter.length];
      return off(a, p, q) < eps && off(b, p, q) < eps;
    });
}

// How far the land goes out past the edge of the city at a place. An
// island has another coast on every side: along some of it the city comes
// down to the water, and elsewhere there is broad wild land before the sea.
function headland(x: number, y: number, grown: number) {
  const size = (grown - 1) / 5,
    wild = ease(
      0.5 +
        0.62 * Math.sin((x * 0.0021 + y * 0.0029) / size + 0.7) +
        0.4 * Math.sin((y * 0.0047 - x * 0.0038) / size + 3.9),
    );
  return (
    grown *
    (6 +
      33 * wild +
      (2 + 5 * wild) * Math.sin((x * 0.031 + y * 0.043) / grown) +
      (1 + 2 * wild) * Math.sin((y * 0.097 - x * 0.071) / grown))
  );
}

// A coast worn by the sea: what stands out in a corner is rounded off, and
// then the line is broken again, in coves of every length. It never comes
// nearer to the city than a strip of grass, and its two ends stay.
function wear(line: Poly, foot: Poly, closed: boolean, grown: number) {
  const n = line.length;
  if (n < 4) return line.map(({ x, y }) => ({ x, y }));
  let total = 0;
  for (let i = 1; i < n; i++)
    total += Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y);
  const step = total / (n - 1) || 1,
    reach = Math.min(Math.floor(n / 6), Math.round((16 * grown) / step));
  let xs = line.map((q: Point) => q.x),
    ys = line.map((q: Point) => q.y);
  // Three runs of a plain mean come to a soft one.
  const even = (v: number[]) => {
    const sums = [0];
    const at = (i: number) => v[(i + 4 * n) % n];
    if (closed) {
      for (let i = -reach; i < n + reach; i++) sums.push(sums.at(-1)! + at(i));
      return v.map(
        (_, i) => (sums[i + 2 * reach + 1] - sums[i]) / (2 * reach + 1),
      );
    }
    for (const x of v) sums.push(sums.at(-1)! + x);
    return v.map((_, i) => {
      const r = Math.min(reach, i, n - 1 - i);
      return (sums[i + r + 1] - sums[i - r]) / (2 * r + 1);
    });
  };
  if (reach > 0)
    for (let pass = 0; pass < 3; pass++) {
      xs = even(xs);
      ys = even(ys);
    }
  return line.map((q: Point, i: number) => {
    const a = foot[i],
      wide = Math.hypot(q.x - a.x, q.y - a.y) || 1,
      ux = (q.x - a.x) / wide,
      uy = (q.y - a.y) / wide,
      far = closed ? 1 : ease((Math.min(i, n - 1 - i) * step) / (14 * grown)),
      out = (xs[i] - a.x) * ux + (ys[i] - a.y) * uy,
      cove =
        far *
        Math.min(1, wide / (12 * grown)) *
        (1.5 * grown * Math.sin((q.x * 0.23 + q.y * 0.17) / grown) +
          0.9 * grown * Math.sin((q.y * 0.41 - q.x * 0.33) / grown) +
          0.9 * Math.sin(q.x * 0.31 - q.y * 0.27)),
      // Along the shore it lies where the mean brought it.
      along = -(xs[i] - a.x) * uy + (ys[i] - a.y) * ux,
      depth = Math.max(Math.min(wide, 3 * grown), out + cove);
    return {
      x: a.x + ux * depth - uy * along,
      y: a.y + uy * depth + ux * along,
    };
  });
}

// Woods on the land between the city and the sea, thick in places and open
// in others. Each tree knows between which two places it was planted and how
// far across, for how high the hill is there (hills.ts).
function wood(
  trees: Tree[],
  foot: Poly,
  shore: Poly,
  grown: number,
  when: (i: number) => unknown = () => true,
) {
  const size = (grown - 1) / 5,
    row = 5 + 1.1 * grown;
  let since = 0;
  for (let i = 1; i < foot.length; i++) {
    if (!when(i)) continue;
    const a = foot[i],
      b = shore[i],
      depth = Math.hypot(b.x - a.x, b.y - a.y),
      sx = shore[i].x - shore[i - 1].x,
      sy = shore[i].y - shore[i - 1].y,
      stride = Math.hypot(sx, sy);
    since += Math.min(stride, 2 * row);
    if (since < row) continue;
    since = 0;
    for (let d = 5; d < depth - 6; d += row) {
      const turn = Math.sin(a.x * 12.9898 + a.y * 78.233 + d) * 43758.5453,
        roll = turn - Math.floor(turn),
        far = d + 0.7 * row * ((roll * 13) % 1),
        x = a.x + ((b.x - a.x) * far) / depth,
        y = a.y + ((b.y - a.y) * far) / depth,
        thick = 1.7 * rolling(x + 311, y - 97, 0.4 * size) - 0.25;
      if (far > depth - 5 || roll > thick) continue;
      // Out of line with its neighbours, so the wood is not an orchard.
      const aside = (((roll * 7) % 1) - 0.5) * Math.min(1, row / (stride || 1));
      trees.push({
        x: x + sx * aside,
        y: y + sy * aside,
        r: 2.3 + 0.12 * grown + 2.2 * ((roll * 31) % 1),
        at: i,
        t: far / depth,
      });
    }
  }
}

// The larger the island, the deeper its headlands and the longer its bays:
// `size` is 1 for the largest city and a tenth of it for a village.
function strip(corners: Poly, closed: boolean, size: number) {
  const grown = 1 + 5 * size;
  let total = 0;
  for (let i = 1; i < corners.length; i++)
    total += Math.hypot(
      corners[i].x - corners[i - 1].x,
      corners[i].y - corners[i - 1].y,
    );
  const foot: Poly = [],
    line: Poly = [],
    trees: Tree[] = [],
    stroke = Math.min(7, 2 + 1.2 * grown);
  let run = 0;
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1],
      b = corners[i],
      length = Math.hypot(b.x - a.x, b.y - a.y),
      count = Math.max(1, Math.ceil(length / stroke));
    for (
      let k = 0;
      k < count + (i === corners.length - 1 && !closed ? 1 : 0);
      k++
    ) {
      const u = k / count,
        x = a.x + (b.x - a.x) * u,
        y = a.y + (b.y - a.y) * u,
        along = run + length * u,
        // Out from the middle of the island: the same way on both sides of
        // a corner, so the strip goes round it without a break.
        far = Math.hypot(x, y) || 1;
      let depth = headland(x, y, grown);
      if (!closed) depth *= ease(Math.min(along, total - along) / (30 * grown));
      foot.push({ x, y });
      line.push({ x: x + (x / far) * depth, y: y + (y / far) * depth });
    }
    run += length;
  }
  const worn = wear(line, foot, closed, grown);
  wood(trees, foot, worn, grown);
  return { closed, line: worn, foot, trees };
}

// A few small islands off the coast, as an island has. They stand off the
// parts of the coast that reach farthest out, in directions the name of the
// repository gives, and are nothing but scenery.
function islets(lines: Poly[], size: number, name: string) {
  const grown = 1 + 5 * size,
    roll = (what: string) => heading(name + "~islet" + what) / 1.28 + 0.5,
    first = 2 * Math.PI * roll("first"),
    found: Coast[] = [];
  for (let k = 0; k < 5; k++) {
    const angle = first + k * 2.4 + 0.5 * roll("turn" + k),
      ux = Math.cos(angle),
      uy = Math.sin(angle);
    let cape: Point | null = null,
      most = -Infinity;
    for (const line of lines)
      for (const q of line) {
        const out = q.x * ux + q.y * uy;
        if (out > most) {
          most = out;
          cape = q;
        }
      }
    if (!cape) break;
    // One larger, and rocks of its own beyond it.
    let x = cape.x,
      y = cape.y,
      gap = grown * (9 + 14 * roll("gap" + k)),
      r = grown * (5 + 9 * roll("size" + k) ** 2);
    for (let j = 0; j < 1 + Math.round(1.6 * roll("rocks" + k)); j++) {
      const way = angle + (j ? 1.3 * (roll("way" + k + j) - 0.5) : 0);
      x += Math.cos(way) * (gap + r);
      y += Math.sin(way) * (gap + r);
      found.push(islet(x, y, r, angle + 1.2 + roll("lie" + k + j), grown));
      x += Math.cos(way) * r;
      y += Math.sin(way) * r;
      r *= 0.42 + 0.2 * roll("less" + k + j);
      gap = 2.5 * grown;
    }
  }
  return found;
}
function islet(x: number, y: number, r: number, lie: number, grown: number) {
  const count = Math.max(18, Math.min(44, Math.round(5 * Math.sqrt(r)))),
    u = Math.cos(lie),
    v = Math.sin(lie),
    line: Poly = [],
    foot: Poly = [],
    trees: Tree[] = [];
  for (let i = 0; i < count; i++) {
    const a = (2 * Math.PI * i) / count,
      far =
        r *
        (1 +
          0.16 * Math.sin(2 * a + x) +
          0.1 * Math.sin(3 * a + y) +
          0.06 * Math.sin(5 * a + x + y)),
      p = 1.35 * far * Math.cos(a),
      q = 0.78 * far * Math.sin(a);
    line.push({ x: x + p * u - q * v, y: y + p * v + q * u });
    foot.push({
      x: x + 0.05 * (p * u - q * v),
      y: y + 0.05 * (p * v + q * u),
    });
  }
  if (r > 9) wood(trees, foot, line, grown);
  return { closed: true, islet: true, line, foot, trees };
}
