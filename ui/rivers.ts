// The water between the parts of a city: which cuts of the land become rivers,
// and how far the regions on either side draw back for them. Everything is on
// the flat sheet still; it is bent with the rest of the city (`settle` in
// mapLayout.ts).
import type { Link, Place, Point, Poly, Region } from "./types.ts";
import type { Cut } from "./cuts.ts";
import { DISTRICT, area, centroid, rung } from "./parcels.ts";
import { outward, shoreline, type Outer } from "./shores.ts";

// A side of a region that draws back: the way out of the region square to it,
// and how far it asks to stand back.
interface Asking {
  nx: number;
  ny: number;
  length: number;
  sea: boolean;
  apart: number;
  rank: number;
  ask: number;
  ends: Point[];
}
// The ground of the city or a part of it, with the districts on it, what runs
// between them and the rest of the city, and how much that is for each district,
// added up.
interface Part {
  poly: Poly;
  leaves: Region["leaves"];
  // Each link of them that leaves the part, with the rank of the district it
  // leads to, and the ranks of the districts here: up to `to`, without it.
  edges: Link[];
  far: number[];
  from: number;
  to: number;
  volume: number;
  halves?: Halves;
}
// The cut that parted it in two. `river` says that water runs along the cut, and
// `watered` that some does there or along a cut within.
interface Halves {
  a: Part;
  b: Part;
  // How much less crosses it than chance would send over it, and how far apart
  // that makes the two sides: nothing where as much crosses the cut as chance
  // would send over it, one where nothing crosses at all.
  gain: number;
  apart: number;
  river: boolean;
  watered: boolean;
  line: [Point, Point] | null;
}
// A region with the cuts it lies within, from the first of them on, and
// whether it draws back from what is round it.
interface Found {
  region: Region;
  above: Halves[];
  draws: boolean;
}
// How far a region stands back from a neighbour, in the measure of the map:
// NARROW where the two are not apart at all and WIDE more where nothing crosses,
// on an island large enough for it, and never less than LEAST.
const NARROW = 10,
  WIDE = 60,
  LEAST = 6,
  // How much what a side by the sea asks for counts beside what a side on a
  // channel does: the beach may give way, the channels are what is being fitted.
  SEA = 0.05,
  // How firmly a region is held to its own proportions (`fitted`).
  EVEN = 0.01,
  // How small a region may become for the water round it, as a length. Beside
  // the least a region stands back, a region of a few files on a small island
  // is narrow, and nothing would be left of its buildings.
  SMALLEST = 0.5;

const flow = (edges: Link[]) => {
  let sum = 0;
  for (const edge of edges) sum += Math.sqrt(edge.weight);
  return sum;
};
// Numbers the districts in the order the cuts have them.
function ranked(cut: Cut, ranks = new Map<Place, number>()) {
  if (cut.p) ranks.set(cut.p, ranks.size);
  else ranked(cut.b, ranked(cut.a, ranks));
  return ranks;
}
// Adds the links of a part that do not lead to the `other` part to `edges`, and
// the ranks they lead to to `far`. Returns those that do lead there. The loop is
// not written out in `weighed`: a loop in a function that calls itself is
// compiled anew and given up again thousands of times in a large city.
function leaving(part: Part, other: Part, edges: Link[], far: number[]) {
  const crossing: Link[] = [];
  for (let i = 0; i < part.edges.length; i++) {
    const to = part.far[i];
    if (to < other.from || to >= other.to) {
      edges.push(part.edges[i]);
      far.push(to);
    } else crossing.push(part.edges[i]);
  }
  return crossing;
}
// Goes up the cuts the land was divided by, and says of each how much crosses
// it. `total` is how much there is in all, and `ranks` the number of each
// district (`ranked`). On either side of a cut lie districts that follow one
// another, so where a link leads is told by comparing numbers.
function weighed(cut: Cut, total: number, ranks: Map<Place, number>): Part {
  const { poly } = cut;
  if (cut.p) {
    const { p } = cut,
      edges = p.incoming.concat(p.outgoing),
      from = ranks.get(p)!;
    return {
      poly,
      leaves: [{ p, poly }],
      edges,
      far: edges.map((e) => ranks.get(e.a === p ? e.b : e.a)!),
      from,
      to: from + 1,
      volume: flow(edges),
    };
  }
  const a = weighed(cut.a, total, ranks),
    b = weighed(cut.b, total, ranks),
    edges: Link[] = [],
    far: number[] = [];
  leaving(a, b, edges, far);
  const crossing = leaving(b, a, edges, far);
  const cross = flow(crossing),
    chance = (a.volume * b.volume) / (total || 1),
    shared = a.poly.filter((p) =>
      b.poly.some(
        (q) =>
          Math.abs(p.x - q.x) < 1e-6 && Math.hypot(p.x - q.x, p.y - q.y) < 1e-6,
      ),
    );
  return {
    poly,
    leaves: a.leaves.concat(b.leaves),
    edges,
    far,
    from: a.from,
    to: b.to,
    volume: a.volume + b.volume,
    halves: {
      a,
      b,
      gain: (chance - cross) / (total || 1),
      apart: chance > 0 ? Math.max(0, 1 - cross / chance) : 1,
      river: false,
      watered: false,
      line: shared.length >= 2 ? [shared[0], shared.at(-1)!] : null,
    },
  };
}
// Decides where rivers run. The cuts stay where the names of the folders put
// them. One becomes a river when less crosses it than chance would send over it,
// and when neither side of it is too small to be a region of its own. `size` is
// the area of the island. Says whether there is any water in the part.
function watered({ poly, halves }: Part, size: number): boolean {
  if (!halves || area(poly) < size * 0.09) return false;
  const { a, b, gain } = halves,
    left = watered(a, size),
    right = watered(b, size);
  halves.river =
    gain > 0.002 && Math.min(area(a.poly), area(b.poly)) >= size * 0.045;
  return (halves.watered = halves.river || left || right);
}

// Makes regions of what lies between the rivers. Each region that is parted from
// its neighbours is then drawn back from them, and given a shore. `scale` is the
// size of the island beside the largest.
export function regions(
  tree: Cut | void,
  folders: Place[],
  scale = 1,
): Region[] {
  if (!tree) return [];
  const total = folders.reduce(
      (n, p) => n + flow([...p.outgoing, ...p.incoming]),
      0,
    ),
    size = area(tree.poly),
    whole = weighed(tree, total, ranked(tree));
  watered(whole, size);
  const found: Found[] = [],
    outer = outward(tree.poly),
    // The widths of the water are in the measure of the island.
    span = Math.sqrt(size);
  function emit(
    { poly, leaves, halves }: Part,
    active: boolean,
    above: Halves[],
  ) {
    if (halves?.watered) {
      const over = above.concat(halves);
      emit(halves.a, active || halves.river, over);
      emit(halves.b, active || halves.river, over);
      return;
    }
    const region: Region = {
      poly,
      bank: poly,
      center: centroid(poly),
      scale: 1,
      leaves,
    };
    for (const { p } of leaves) p.region = region;
    found.push({ region, above, draws: active && area(poly) / size >= 0.045 });
  }
  emit(whole, false, []);
  for (const one of found) {
    if (!one.draws) continue;
    const { region } = one,
      { to, sides, part } = drawn(one, found, outer, span);
    region.scale = part;
    region.bank = region.poly.map(to);
    region.water = { to, sides, ...shoreline(region, sides, 1 + 5 * scale) };
  }
  return found.map(({ region }) => region);
}
// How much of a side has nobody over it who draws back too: there the
// region makes the whole of the water alone, and the least it stands
// back by is twice what it is where two do.
function alone(found: Found[], region: Region, a: Point, b: Point) {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1,
    ux = (b.x - a.x) / length,
    uy = (b.y - a.y) / length;
  let met = 0;
  for (const other of found) {
    if (other.region === region || !other.draws) continue;
    const poly = other.region.poly;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i],
        q = poly[(i + 1) % poly.length],
        off = (v: Point) => Math.abs((v.x - a.x) * uy - (v.y - a.y) * ux);
      if (off(p) > 1e-6 * length || off(q) > 1e-6 * length) continue;
      const s = (p.x - a.x) * ux + (p.y - a.y) * uy,
        t = (q.x - a.x) * ux + (q.y - a.y) * uy;
      met += Math.max(
        0,
        Math.min(length, Math.max(s, t)) - Math.max(0, Math.min(s, t)),
      );
    }
  }
  return Math.max(0, 1 - met / length);
}
// A region draws back from each of its sides by as much as it is apart
// from what lies over that side: a canal where the two halves of a cut
// still have much to do with each other, a broad river where next to
// nothing crosses. Its districts keep their shapes, so all of it is
// drawn in about one point by one measure, and the point and the measure
// are the ones that come nearest to what every side asks for: the point
// lies away from the side with the widest water.
function drawn(
  { region, above }: Found,
  found: Found[],
  outer: Outer,
  span: number,
) {
  const { poly } = region,
    n = poly.length,
    c = region.center,
    sides: Asking[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i],
      b = poly[(i + 1) % n],
      length = Math.hypot(b.x - a.x, b.y - a.y) || 1,
      // Out of the region: its corners go round clockwise on the page.
      nx = (b.y - a.y) / length,
      ny = -(b.x - a.x) / length,
      h = (a.x - c.x) * nx + (a.y - c.y) * ny,
      sea = outer(a, b);
    let apart = 0,
      rank = -1;
    if (!sea)
      for (let k = above.length - 1; k >= 0; k--)
        if (along(above[k], a, b)) {
          // Only a cut that earned its place says how far apart its
          // two sides are. Where the ground is merely divided, a file
          // that has nothing to do with anybody is not an island with
          // a river round it: a canal is all that parts it.
          apart = above[k].river ? above[k].apart : 0;
          rank = k;
          break;
        }
    sides.push({
      nx: h < 0 ? -nx : nx,
      ny: h < 0 ? -ny : ny,
      length,
      sea,
      apart,
      // By the sea a region stands back for its beach by the same part
      // of its breadth everywhere. From a neighbour it stands back by how
      // far apart the two are, in the measure of a street and its
      // buildings, which is the same in a village as in a city, but never
      // by more of the island than a small one can spare, and never by so
      // little that sand would shut the mouth of the water. It goes by the
      // steps of a district, or a dependency more would move the region.
      ask: sea
        ? 0.07 * Math.abs(h)
        : rung(
            Math.max(
              LEAST * (1 + alone(found, region, a, b)),
              Math.min(
                span * (0.02 + 0.03 * apart),
                NARROW + WIDE * apart ** 0.7,
              ),
            ),
            DISTRICT,
          ),
      ends: [a, b],
      rank,
    });
  }
  const { rows, asked } = fitted(sides, c),
    kept = spared(asked),
    [dxx, dxy, dyx, dyy, tx, ty] = kept;
  return {
    to<Q extends Point>(q: Q): Q {
      const x = q.x - c.x,
        y = q.y - c.y;
      return {
        ...q,
        x: q.x - dxx * x - dxy * y + tx,
        y: q.y - dyx * x - dyy * y + ty,
      };
    },
    // How much smaller it is, as a length.
    part: Math.sqrt((1 - dxx) * (1 - dyy) - dxy * dyx),
    sides: sides.map(({ sea, apart, rank, ask }, i) => ({
      sea,
      apart,
      rank,
      ask,
      off: (gap(kept, rows[2 * i]) + gap(kept, rows[2 * i + 1])) / 2,
    })),
  };
}
// The same drawing in, by only as much of it as leaves a region its smallest size.
function spared(drawn: number[]) {
  const [dxx, dxy, dyx, dyy] = drawn,
    both = dxx + dyy,
    square = dxx * dyy - dxy * dyx,
    lost = 1 - SMALLEST ** 2;
  if (1 - both + square >= 1 - lost && both < 2) return drawn;
  // The area left goes with the square of the part.
  const part =
    (2 * lost) / (both + Math.sqrt(Math.max(0, both ** 2 - 4 * square * lost)));
  return drawn.map((x) => part * x);
}
// How far a side has come back at one of its ends, a row of `fitted`, when the
// region is drawn in by `d`.
const gap = (d: number[], row: number[]) =>
  row.reduce((n, x, i) => n + x * d[i], 0);
// Finds by how much a region with its middle at `c` is drawn in. It is least
// squares in six unknowns: how much the region is drawn in each way and across
// (`dxx` to `dyy`, which are nothing where it stays as it is) and how far it is
// moved (`tx`, `ty`). What a side asks for it asks at both its ends. A little is
// asked besides for the region to be drawn in the same both ways and not across,
// so its districts are not pulled askew for a hair of water, and so there is an
// answer where the sides alone do not give one.
function fitted(sides: Asking[], c: Point) {
  const rows: number[][] = [],
    asks: number[] = [],
    weights: number[] = [];
  let reach = 0;
  for (const s of sides) {
    const weight = (s.length / 2) * (s.sea ? SEA : 1);
    for (const q of s.ends) {
      const x = q.x - c.x,
        y = q.y - c.y;
      rows.push([s.nx * x, s.nx * y, s.ny * x, s.ny * y, -s.nx, -s.ny]);
      asks.push(s.ask);
      weights.push(weight);
      reach += weight * (x * x + y * y);
    }
  }
  const even = Math.sqrt(EVEN * reach);
  rows.push([0, even, 0, 0, 0, 0], [0, 0, even, 0, 0, 0]);
  rows.push([even, 0, 0, -even, 0, 0]);
  asks.push(0, 0, 0);
  weights.push(1, 1, 1);
  const m = Array.from({ length: 6 }, () => new Array(6).fill(0)),
    v = new Array(6).fill(0);
  rows.forEach((row, r) => {
    for (let i = 0; i < 6; i++) {
      v[i] += weights[r] * row[i] * asks[r];
      for (let j = 0; j < 6; j++) m[i][j] += weights[r] * row[i] * row[j];
    }
  });
  // Where no answer is to be had it is drawn in evenly about its middle.
  const plain = [0.07, 0, 0, 0.07, 0, 0],
    answer = solve(m, v) ?? plain;
  // No side is left with less than half of what it asked for at either
  // end: the answer is brought toward the plain one until that holds.
  const mixed = (part: number) =>
      answer.map((x, i) => part * x + (1 - part) * plain[i]),
    short = (part: number) => {
      const d = mixed(part);
      return rows
        .slice(0, -3)
        .some(
          (row, r) =>
            gap(d, row) < Math.min(0.5 * asks[r], 0.5 * gap(plain, row)),
        );
    };
  let part = 1;
  if (short(1)) {
    let low = 0,
      high = 1;
    for (let i = 0; i < 20; i++) {
      const mid = (low + high) / 2;
      if (short(mid)) high = mid;
      else low = mid;
    }
    part = low;
  }
  return { rows, asked: mixed(part) };
}
// Whether a side lies along the line a part of the city was cut in two by.
function along({ line }: Halves, a: Point, b: Point) {
  if (!line) return false;
  const [p, q] = line,
    length = Math.hypot(q.x - p.x, q.y - p.y) || 1,
    off = (v: Point) =>
      Math.abs((v.x - p.x) * (q.y - p.y) - (v.y - p.y) * (q.x - p.x)) / length;
  return off(a) < 1e-6 * length && off(b) < 1e-6 * length;
}
// As many equations as unknowns, or nothing where they do not tell the
// unknowns apart.
function solve(m: number[][], v: number[]) {
  const n = v.length,
    a = m.map((row: number[]) => row.slice()),
    b = v.slice();
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let r = i + 1; r < n; r++)
      if (Math.abs(a[r][i]) > Math.abs(a[pivot][i])) pivot = r;
    if (Math.abs(a[pivot][i]) < 1e-12) return null;
    [a[i], a[pivot]] = [a[pivot], a[i]];
    [b[i], b[pivot]] = [b[pivot], b[i]];
    for (let r = i + 1; r < n; r++) {
      const f = a[r][i] / a[i][i];
      for (let c = i; c < n; c++) a[r][c] -= f * a[i][c];
      b[r] -= f * b[i];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i];
    for (let c = i + 1; c < n; c++) sum -= a[i][c] * x[c];
    x[i] = sum / a[i][i];
  }
  return x;
}
