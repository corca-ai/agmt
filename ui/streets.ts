// The streets of a city, from this side of the border to Rust: the city is told
// in numbers, `city/src/streets.rs` finds the streets and the way of every
// dependency along them, and what it found is made into objects again. Before
// that, `crossings` finds where the bridges stand, and `blocks` which files
// share a block.

import type {
  Aside,
  Engine,
  FoundStreets,
  Link,
  Model,
  Place,
  Point,
  Poly,
  Region,
  Steps,
  Street,
  Ways,
} from "./types.ts";
import { compare } from "./spatial.ts";
import { here } from "./cityEngine.ts";

// A corner of the borders of the districts, and a stretch of border between
// two of them that has a junction at each end.
interface Corner extends Point {
  index: number;
  main?: boolean;
}
interface Border {
  a: Corner;
  b: Corner;
  length: number;
  districts: Place[];
}
type Grid = ReturnType<typeof lattice>;

// The order the files of a district came in: the one first changed
// earliest first, and by name where that is the same or is not known. A
// file nobody has committed yet is the newest of all.
export const arrival = (
  a: Pick<Place, "id" | "identity" | "first">,
  b: Pick<Place, "id" | "identity" | "first">,
) => (a.first ?? Infinity) - (b.first ?? Infinity) || compare(a, b);

// The files of a district in blocks of up to eight that depend on each
// other. The blocks are made in the order the files came: each file joins
// the block it is tied to most among those of the files before it, and
// starts one of its own where it is tied to none or they are full: a small
// cap keeps a central utility from swallowing the whole district. So a
// file that comes does not take an older block apart, and a block is
// called by the file that started it for as long as that file is there.
export function blocks(files: Place[]) {
  const ties = new Map(
    files.map((p): [Place, Map<Place, number>] => [p, new Map()]),
  );
  for (const p of files)
    for (const { b, weight } of p.outgoing) {
      if (b.parent !== p.parent || p === b || !ties.has(b)) continue;
      ties.get(p)!.set(b, (ties.get(p)!.get(b) ?? 0) + weight);
      ties.get(b)!.set(p, (ties.get(b)!.get(p) ?? 0) + weight);
    }
  // Normalize by local degree only: cross-district calls should not
  // reassign a file to another block. Nearby names break weak ties.
  function strength(a: Place, b: Place, n: number) {
    let common = 0;
    while (common < a.name.length && a.name[common] === b.name[common])
      common++;
    const locality =
      1 + (2 * common) / Math.max(1, a.name.length, b.name.length);
    return (n * locality) / Math.sqrt(ties.get(a)!.size * ties.get(b)!.size);
  }
  const membership = new Map<Place, Place[]>(),
    groups: Place[][] = [];
  for (const p of files.slice().sort(arrival)) {
    const pull = new Map<Place[], number>();
    for (const [q, n] of ties.get(p)!) {
      const block = membership.get(q);
      if (!block || block.length >= 8) continue;
      pull.set(block, (pull.get(block) ?? 0) + strength(p, q, n));
    }
    let home: Place[] | null = null,
      most = 0;
    for (const [block, total] of pull)
      if (
        total > most ||
        (total === most && home && compare(block[0], home[0]) < 0)
      ) {
        home = block;
        most = total;
      }
    if (home) home.push(p);
    else groups.push((home = [p]));
    membership.set(p, home);
  }
  return groups;
}

// Every corner of the borders once, however many districts meet at it. Rounding to
// a millionth joins the two copies of a shared corner after recursive
// floating-point partitions.
function lattice() {
  const vertices = new Map<string, Corner>(),
    list: Corner[] = [];
  function point(x: number, y: number) {
    // Whole millionths make a shorter key than the fractions do.
    const xi = Math.round(x * 1e6),
      yi = Math.round(y * 1e6);
    const key = xi + "," + yi;
    let v = vertices.get(key);
    if (!v) {
      v = { x: xi / 1e6, y: yi / 1e6, index: list.length };
      vertices.set(key, v);
      list.push(v);
    }
    return v;
  }
  return { point, list };
}
const byX = (a: Point, b: Point) => a.x - b.x || a.y - b.y;

// The vertices that lie on the side from `a` to `b`, in order along it:
// both ends and every junction. `sorted` is ordered by x.
function along(sorted: Corner[], a: Corner, b: Corner) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const eps = 2.5e-6,
    tolerance = eps * Math.hypot(dx, dy);
  const xmin = Math.min(a.x, b.x) - eps,
    xmax = Math.max(a.x, b.x) + eps;
  const ymin = Math.min(a.y, b.y) - eps,
    ymax = Math.max(a.y, b.y) + eps;
  let lo = 0,
    hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].x < xmin) lo = mid + 1;
    else hi = mid;
  }
  const line: Corner[] = [];
  for (let i = lo; i < sorted.length && sorted[i].x <= xmax; i++) {
    const v = sorted[i];
    if (
      v.y < ymin ||
      v.y > ymax ||
      Math.abs((v.x - a.x) * dy - (v.y - a.y) * dx) > tolerance
    )
      continue;
    line.push(v);
  }
  line.sort((v, w) => (v.x - w.x) * dx + (v.y - w.y) * dy);
  return line.slice(line.indexOf(a), line.indexOf(b) + 1);
}

// The borders between districts: each side of each district from one corner
// or junction to the next, for a bridge to be placed along. It is done a
// district at a time, so that a frame can be drawn between two of them.
function* borders(districts: Place[]): Steps<Border[]> {
  const grid = lattice(),
    known = new Map<number, Border>(),
    found: Border[] = [],
    rings: Corner[][] = [];
  for (const p of districts) {
    yield;
    const ring = p.plot.poly.map((v) => grid.point(v.x, v.y));
    for (const v of ring) v.main = true;
    junctions(grid, ring, ...facing(p));
    rings.push(ring);
  }
  const sorted = grid.list.slice().sort(byX);
  yield;
  for (const [d, p] of districts.entries()) {
    yield;
    const ring = rings[d];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i],
        b = ring[(i + 1) % ring.length];
      if (a === b) continue;
      const line = along(sorted, a, b);
      let from = line[0];
      for (const v of line.slice(1)) {
        if (!v.main) continue;
        const key =
          Math.min(from.index, v.index) * grid.list.length +
          Math.max(from.index, v.index);
        const border = known.get(key);
        if (border) border.districts.push(p);
        else {
          const length = Math.hypot(from.x - v.x, from.y - v.y),
            made = { a: from, b: v, length, districts: [p] };
          known.set(key, made);
          found.push(made);
        }
        from = v;
      }
    }
  }
  return found;
}

// A number for the name of each district and file, the same in every city. The
// ways through a district are kept from one city to the next by these numbers.
const names = new Map<string, number>();
function named(id: string) {
  let n = names.get(id);
  if (!n) names.set(id, (n = names.size + 1));
  return n;
}

// Where a district lies on the flat sheet the city was
// laid out on (`lie.ts`). Streets are found there, where a corner that lies
// on a side is on a straight line.
const sheet = (p: Place) => p.flat ?? p;

// A city told in two rows of numbers, whole ones and fractions, as `find`
// in `city/src/streets.rs` reads them. The top of that file says what each
// number is. `order` is the files in the order they were told in.
function told(model: Model, ordered: Place[]) {
  const [districts, files] = model.levels;
  const whole = [
      ordered.length,
      model.crossings.length,
      districts.links.length,
      files.links.length,
    ],
    parts: number[] = [],
    // Where each file comes in `order`, by its place among the names: it is
    // asked for twice for every dependency.
    place = new Int32Array(files.points.length),
    order: Place[] = [];
  const ring = (poly: Poly) => {
    for (const v of poly) parts.push(v.x, v.y);
  };
  for (const district of ordered) {
    const plots = district.children.slice().sort(compare),
      // The streets round it: round the block it is a part of, where it
      // has none of its own.
      rim = district.ground.block?.middle ?? sheet(district).plot.poly;
    whole.push(
      named(district.id),
      plots.length,
      rim.length,
      district.rings.length,
    );
    parts.push(...facing(district));
    ring(rim);
    for (const block of district.rings) {
      whole.push(block.length);
      ring(block);
    }
    for (const p of plots) {
      place[p.order] = order.length;
      order.push(p);
      whole.push(named(p.id));
      parts.push(p.door.x, p.door.y);
    }
    for (const p of district.children) whole.push(place[p.order]);
  }
  for (const { a, b } of model.crossings) parts.push(a.x, a.y, b.x, b.y);
  const at = new Map(ordered.map((p, i): [Place, number] => [p, i]));
  for (const { a, b, weight } of districts.links) {
    whole.push(at.get(a)!, at.get(b)!);
    parts.push(weight);
  }
  for (const e of files.links) whole.push(place[e.a.order], place[e.b.order]);
  // How the sheet lies as an island: the streets come back as they lie there.
  const bend = model.lie?.told ?? [];
  whole.push(bend.length / 5);
  for (const n of bend) parts.push(n);
  return {
    whole: Int32Array.from(whole),
    parts: Float64Array.from(parts),
    order,
  };
}

// The ways of a city's dependencies along its streets. They are kept as they
// were found, in one row of numbers: dependency `i` goes along the streets at
// the places `steps[ends[i]]` up to `steps[ends[i + 1]]` in `streets`. A list
// of the streets themselves is made only of the few ways a selection shows,
// since a city has millions of steps in all.
function ways(streets: Street[], ends: Int32Array, steps: Int32Array): Ways {
  return {
    streets,
    route(i: number) {
      const route = new Array(ends[i + 1] - ends[i]);
      for (let k = ends[i], n = 0; k < ends[i + 1]; k++)
        route[n++] = streets[steps[k]];
      return route;
    },
    // Whether the way goes over the street at this place.
    passes(i: number, index: number) {
      for (let k = ends[i]; k < ends[i + 1]; k++)
        if (steps[k] === index) return true;
      return false;
    },
  };
}

// Gives each dependency its way, the i-th of them the i-th of `kept`. A link
// of `projectGraph.ts` makes the list of its streets when that is first read,
// and is only told where to look; any other object is given the list now.
export function lead(links: Link[], kept: Ways) {
  for (const [i, e] of links.entries())
    if ("route" in e && !Object.hasOwn(e, "route")) {
      e.ways = kept;
      e.way = i;
      e.path = undefined;
    } else e.route = kept.route(i);
}

// Finds the streets of a city at once, keeping nothing for the next.
export function buildStreets(model: Model) {
  for (const _ of streetSteps(model));
}

// Finds the streets of a city, in parts, so that a frame can be drawn between
// two of them. `engine` does the finding. `roads` is the number under which it
// keeps the ways through the districts for the next city. `after` is called
// when the city has its streets.
//
// An engine may answer with a promise. Without `aside` the promise is yielded,
// and the caller hands its answer to `next`. With `aside` nothing waits: `aside`
// is given the rest of the work, to do when the answer comes, and the city is
// returned without its streets, so that the page can meanwhile make what does
// not need them. What does need them waits for `model.pending` first, and then
// looks whether there are `model.streets`: the work may have been given up.
export function* streetSteps(
  model: Model,
  roads?: { id: number } | null,
  engine: Engine = here,
  aside?: Aside,
  after?: () => void,
): Steps {
  const [districts] = model.levels;
  const ordered = districts.points.slice().sort(compare);
  const city = told(model, ordered);
  yield;
  const found = engine.streets(city.whole, city.parts, roads?.id ?? 0);
  if (!(found instanceof Promise))
    yield* laid(model, ordered, city, found, after);
  else if (aside)
    model.pending = aside(
      (function* () {
        yield* laid(model, ordered, city, yield found, after);
      })(),
    );
  else yield* laid(model, ordered, city, yield found, after);
}

// Gives a city the streets that were found for it.
function* laid(
  model: Model,
  ordered: Place[],
  city: ReturnType<typeof told>,
  found: FoundStreets,
  after?: () => void,
): Steps {
  const [, files] = model.levels;
  const { rows, measures, places } = found;
  // Only the corners something stands at come back, each once.
  const corners = new Array<Point>(places.length >> 1);
  const corner = (i: number) =>
    (corners[i] ??= { x: places[2 * i], y: places[2 * i + 1] });
  const streets = new Array<Street>(rows.length >> 3);
  for (let i = 0; i < streets.length; i++) {
    const o = 8 * i,
      flags = rows[o + 5];
    streets[i] = {
      a: corner(rows[o]),
      b: corner(rows[o + 1]),
      length: measures[3 * i],
      load: rows[o + 2],
      forth: rows[o + 3],
      back: rows[o + 4],
      major: (flags & 1) !== 0,
      bridge: (flags & 2) !== 0,
      run: measures[3 * i + 1],
      flip: (flags & 4) !== 0,
      whole: measures[3 * i + 2],
      before: null,
      after: null,
      index: i,
    };
  }
  yield;
  for (let i = 0; i < streets.length; i++) {
    const before = rows[8 * i + 6],
      after = rows[8 * i + 7];
    if (before >= 0) streets[i].before = streets[before];
    if (after >= 0) streets[i].after = streets[after];
  }
  for (const [i, p] of city.order.entries())
    p.gate = corner(found.fileGates[i]);
  for (const [i, p] of ordered.entries())
    p.gate = corner(found.districtGates[i]);
  model.flow = found.flow;
  model.ways = ways(streets, found.ends, found.ways);
  lead(files.links, model.ways);
  yield;
  model.bridges = Array.from(found.bridges, (i) => streets[i]);
  model.streets = streets;
  model.drawn = {
    bridges: new Uint32Array(found.bridgeLines.buffer),
    lamps: new Uint32Array(found.lamps.buffer),
  };
  after?.();
  yield;
}

// How long a side may be before it is divided, so that its parts can be bent
// with the land it lies on. A small island is bent in smaller turns.
export const reach = (size = 1) => Math.max(4, 40 * size);

// Where a district looks: toward the districts it has most to do with.
function facing(p: Place): [number, number] {
  let vx = 0,
    vy = 0;
  const { center } = sheet(p);
  for (const links of [p.incoming, p.outgoing])
    for (const e of links) {
      const q = sheet(e.a === p ? e.b : e.a).center,
        x = q.x - center.x,
        y = q.y - center.y,
        weight = Math.sqrt(e.weight) / Math.max(1, Math.hypot(x, y));
      vx += weight * x;
      vy += weight * y;
    }
  return [vx, vy];
}

// Puts junctions on the border of a district. Its gate is on a long side
// that also faces the busiest neighbouring districts, `vx, vy`, and each side
// that was the best so far while choosing keeps a junction at its middle.
// Bridges stand on the stretches these junctions divide the borders into, and
// stay where they are for as long as the junctions do.
function junctions(grid: Grid, ring: Corner[], vx: number, vy: number) {
  let highest = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = ring[(i + 1) % ring.length];
    if (a === b) continue;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const facing = (vx * dy - vy * dx) / Math.max(1, Math.hypot(vx, vy));
    const score = Math.hypot(dx, dy) + 0.72 * facing;
    if (score > highest) {
      highest = score;
      grid.point((a.x + b.x) / 2, (a.y + b.y) / 2).main = true;
    }
  }
}

// Whether a district has a corner on the edge of its region, less than a
// thousandth off.
function outermost(p: Place) {
  const edge = p.region.poly;
  for (const v of p.plot.poly)
    for (let i = 0; i < edge.length; i++) {
      const a = edge[i],
        b = edge[(i + 1) % edge.length],
        dx = b.x - a.x,
        dy = b.y - a.y,
        length = Math.hypot(dx, dy) || 1,
        t = ((v.x - a.x) * dx + (v.y - a.y) * dy) / length;
      if (
        t > -1e-3 &&
        t < length + 1e-3 &&
        Math.abs((v.x - a.x) * dy - (v.y - a.y) * dx) < 1e-3 * length
      )
        return true;
    }
  return false;
}

// Finds where the bridges stand: wherever two pieces of land that water parts
// face each other, on the longest stretches of border between them and well
// apart from one another. A region that has drawn back is a piece of land of
// its own. Regions that have not are one piece where they touch, whatever cuts
// lie between them.
//
// It is done in parts, since in a city of thousands of districts the borders
// alone take a fifth of a second to find. Only a district with a corner on the
// edge of its region can have a border with another region, so the others,
// most of a large city, are left out.
export function* crossings(folders: Place[]): Steps<{ a: Point; b: Point }[]> {
  const ordered = folders.slice().sort(compare),
    rank = new Map<Region, number>();
  for (const p of ordered)
    if (!rank.has(p.region)) rank.set(p.region, rank.size);
  const shared = (yield* borders(ordered.filter(outermost))).filter(
    (s) =>
      s.districts.length === 2 &&
      s.districts[0].region !== s.districts[1].region,
  );
  yield;
  const parent = new Map([...rank.keys()].map((r): [Region, Region] => [r, r]));
  // The first of all the regions joined to `r`. Every region passed on the way
  // is tied to it directly, so that the next search takes one step.
  function root(r: Region) {
    let top = r;
    while (parent.get(top) !== top) top = parent.get(top)!;
    while (r !== top) {
      const next = parent.get(r)!;
      parent.set(r, top);
      r = next;
    }
    return top;
  }
  for (const {
    districts: [a, b],
  } of shared)
    if (!a.region.water && !b.region.water)
      parent.set(root(a.region), root(b.region));
  const pairs = new Map<Region, Map<Region, Border[]>>();
  for (const s of shared) {
    const [a, b] = s.districts
      .map((d) => root(d.region))
      .sort((a, b) => rank.get(a)! - rank.get(b)!);
    if (a === b) continue;
    if (!pairs.has(a)) pairs.set(a, new Map());
    const row = pairs.get(a)!;
    if (!row.has(b)) row.set(b, []);
    row.get(b)!.push(s);
  }
  const bridges: { a: Point; b: Point }[] = [];
  for (const row of pairs.values())
    for (const edges of row.values()) {
      const sites: Poly = [];
      for (const s of edges.sort((a, b) => b.length - a.length)) {
        const x = (s.a.x + s.b.x) / 2,
          y = (s.a.y + s.b.y) / 2;
        if (sites.some((p) => Math.hypot(x - p.x, y - p.y) < 480)) continue;
        sites.push({ x, y });
        // Cross the water squarely. The two banks are the same side as
        // each of the two regions drew it back, so they are as good as
        // parallel: slide the ends apart along it until the bridge stands
        // at right angles to it, as far as the side is long.
        const ux = (s.b.x - s.a.x) / s.length,
          uy = (s.b.y - s.a.y) / s.length;
        const at = (t: number) => ({ x: x + t * ux, y: y + t * uy });
        const bank = ({ region: { water } }: Place, t = 0) =>
          water ? water.to(at(t)) : at(t);
        const [p, q] = s.districts.map((d) => bank(d));
        const skew = ((q.x - p.x) * ux + (q.y - p.y) * uy) / 2;
        // How far along its bank each end goes for a step along the side.
        const [m, n] = s.districts.map((d) => {
          const o = bank(d),
            e = bank(d, 1);
          return Math.hypot(e.x - o.x, e.y - o.y);
        });
        const reach = Math.min(
          1,
          (0.4 * s.length * Math.min(m, n)) / Math.max(1e-9, Math.abs(skew)),
        );
        const a = bank(s.districts[0], (reach * skew) / m),
          b = bank(s.districts[1], (-reach * skew) / n);
        bridges.push({ a, b });
      }
    }
  return bridges;
}

// A piece of road carries every dependency whose way goes over it. `passage`
// makes a place of the piece, to be selected like any other. It has the fields a
// district has: the files the dependencies come from are its incoming side and
// the files they go to its outgoing side, each with how many go over this piece.
// The passages of a city are its own: the city of the next commit may have the
// very same streets, and other files along them.
const passages = new WeakMap<Model, WeakMap<Street, Place>>();
export function passage(model: Model, segment: Street) {
  let opened = passages.get(model);
  if (!opened) passages.set(model, (opened = new WeakMap()));
  let road = opened.get(segment);
  if (road) return road;
  // A way that is still numbers is looked through as numbers: making a list
  // of streets of every way in the city would be a long pause.
  const arcs = model.levels[1].links.filter((e) =>
    e.ways?.streets[segment.index] === segment && e.path === undefined
      ? e.ways.passes(e.way, segment.index)
      : e.route?.includes(segment),
  );
  const kind = segment.bridge
    ? "Bridge"
    : segment.major
      ? "Arterial"
      : "Street";
  road = {
    road: { street: segment, arcs },
    id: kind,
    name: kind,
    level: 0,
    parent: null,
    children: [],
    mass: arcs.length,
  } as unknown as Place;
  const side = (end: "a" | "b"): Link[] => {
    const count = new Map<Place, number>();
    for (const arc of arcs) count.set(arc[end], (count.get(arc[end]) ?? 0) + 1);
    return [...count]
      .sort(
        ([p, n], [q, m]) => m - n || (p.id < q.id ? -1 : p.id > q.id ? 1 : 0),
      )
      .map(([p, weight]) =>
        end === "a" ? { a: p, b: road, weight } : { a: road, b: p, weight },
      ) as unknown as Link[];
  };
  road.incoming = side("a");
  road.outgoing = side("b");
  opened.set(segment, road);
  return road;
}
