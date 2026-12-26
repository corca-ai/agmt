// How the ground of a city is divided: first among the districts, down the tree
// of the folders, then inside each district among its files. Every cut leaves
// a street, and what no street runs through is a block. The rules and their
// reasons are in docs/City layout.md, and `layoutSteps` runs the whole of it.
// The cuts are made in cuts.ts. Where the water runs is decided in rivers.ts,
// what its shores are like in shores.ts, and where the dependencies go in
// streets.ts.
import type {
  Aside,
  Block,
  Engine,
  Lie,
  Model,
  Park,
  Place,
  Plan,
  Point,
  Poly,
  Region,
  Steps,
} from "./types.ts";
import {
  BLOCK,
  LANE,
  QUAY,
  even,
  split,
  sum,
  type Cut,
  type Holder,
  type Lane,
  type Middle,
  type Placing,
  type Town,
} from "./cuts.ts";
import { regions } from "./rivers.ts";
import { coast } from "./shores.ts";
import { planting } from "./parks.ts";
import {
  DISTRICT,
  area,
  bounds,
  edging,
  setback,
  centroid,
  clearance,
  bearing,
  inset,
  rectangle,
  rung,
} from "./parcels.ts";
import { lie } from "./lie.ts";
import {
  reach,
  arrival,
  blocks,
  streetSteps,
  crossings,
  lead,
} from "./streets.ts";
import { lease } from "./cityEngine.ts";
import { compare } from "./spatial.ts";

// A folder of folders, which goes by the first `depth` + 1 parts of its path.
interface Branch extends Holder {
  depth: number;
  children: Place[];
}
// The files of a district that share a block.
interface Group extends Holder {
  level: 1.5;
  children: Place[];
}
// A park, which holds nothing.
interface Green extends Holder {
  green: true;
}
// What the inside of a district came to: what `file` found for each of its
// files, the ground of its blocks out to the middle of the streets, their kerbs,
// the lines down the middle of its wide streets, and its park.
interface Inside {
  files: Map<string, Partial<Place>>;
  rings: Poly[];
  kerbs: Omit<Model["islands"][number], "district">[];
  lanes: Model["lanes"];
  park?: Park;
}
// The groups of a district: what they were made from, each as the places of its
// files among those of the district, and what the inside is made from of them.
interface Grouping {
  within: unknown[];
  members: number[][];
  grouped: string;
}
// How a district was divided inside, kept for the city of the next commit
// (`folder`), with all it was made from: the ground and the groups of files.
export interface Interior extends Grouping {
  signature: (number | string)[];
  inside: Inside;
}
// The measures a city is laid out in.
interface Measures {
  size: number;
  // The edge of the city.
  box: Poly;
  lot: number;
  // How much of its ground a file would build on, one way, were the ground
  // of the city given out by lines alone.
  scale: number;
  // Half the width of the street along the water and the edge of the city.
  quay: number;
  each: number;
  land: Lie;
}
// How far apart the steps of the land are (`rung`), besides those of a district.
const FILE = 1.25,
  ISLAND = 1.1;
// The pavement between the kerb and the buildings, in lots.
const WALK = 0.07;
// Ground of no more than this part of the city is laid out one way.
const QUARTER = 0.12;
// The plot every file has besides the ground for its lines, as a part of what
// an average file has for them.
const PLOT = 0.5;
// How much of the ground is built on, one way.
const FLOOR = 0.5;
// The street that runs along the side from `a` to `b`, by half its width.
function street(cuts: Lane[], a: Point, b: Point) {
  for (const c of cuts)
    if (
      Math.abs(a.x * c.nx + a.y * c.ny - c.at) < 1e-4 &&
      Math.abs(b.x * c.nx + b.y * c.ny - c.at) < 1e-4
    )
      return c.half;
  return 0;
}
const sidesOf = <T>(poly: Poly, tell: (a: Point, b: Point) => T) =>
  poly.map((a: Point, i: number) => tell(a, poly[(i + 1) % poly.length]));
// The sides of a piece of ground as the streets along them.
const lines = (poly: Poly, halves: number[]): Lane[] =>
  poly.flatMap((a: Point, i: number) => {
    const b = poly[(i + 1) % poly.length],
      length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-9) return [];
    const nx = (b.y - a.y) / length,
      ny = (a.x - b.x) / length;
    return [{ nx, ny, at: a.x * nx + a.y * ny, half: halves[i] }];
  });
// A block: its ground out to the middle of the streets round it, and what
// is left of that inside the kerb. A piece too small for its streets has
// them closer.
function kerbed(poly: Poly, halves: number[]) {
  for (let part = 1; part > 0.05; part *= 0.7) {
    const land = setback(
      poly,
      halves.map((h: number) => h * part),
    );
    if (land && Math.abs(area(land)) > 0.25 * Math.abs(area(poly))) return land;
  }
  return poly;
}
// The corners of a kerb are rounded.
function rounded(poly: Poly, radius: number) {
  const n = poly.length;
  return poly.flatMap((v: Point, i: number) => {
    const a = poly[(i + n - 1) % n],
      b = poly[(i + 1) % n],
      la = Math.hypot(a.x - v.x, a.y - v.y),
      lb = Math.hypot(b.x - v.x, b.y - v.y),
      r = Math.min(radius, 0.3 * la, 0.3 * lb);
    if (r < 1e-6) return [v];
    const p = {
        x: v.x + ((a.x - v.x) * r) / la,
        y: v.y + ((a.y - v.y) * r) / la,
      },
      q = { x: v.x + ((b.x - v.x) * r) / lb, y: v.y + ((b.y - v.y) * r) / lb };
    return [
      p,
      { x: (p.x + q.x + 2 * v.x) / 4, y: (p.y + q.y + 2 * v.y) / 4 },
      q,
    ];
  });
}
// The place on the middle of the street nearest to `p`.
function doorstep(ring: Poly, p: Point) {
  let best = ring[0],
    least = Infinity;
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length],
      dx = b.x - a.x,
      dy = b.y - a.y,
      span = dx * dx + dy * dy;
    if (span < 1e-12) continue;
    const t = Math.max(
        0.02,
        Math.min(0.98, ((p.x - a.x) * dx + (p.y - a.y) * dy) / span),
      ),
      q = { x: a.x + dx * t, y: a.y + dy * t },
      far = Math.hypot(q.x - p.x, q.y - p.y);
    if (far < least) {
      least = far;
      best = q;
    }
  }
  return best;
}
// A district of this many files or more has a park of its own, on this
// much of its ground.
const PARKED = 24,
  GREEN = 0.06;
// A file nobody depends on is built on less of its lot than one that many
// do: the middle of a city is built up close, and the edge of it has
// yards. By how many depend on it: none, one or two, more.
const LOOSE = [0.7, 0.85, 1],
  loose = (f: Place) => {
    const n = f.incoming?.length ?? 0;
    return n === 0 ? 0 : n < 3 ? 1 : 2;
  };
// How much of the floor its lines ask for a file is built on.
export const cover = (f: Place) => LOOSE[loose(f)];
// How much ground a file of so many lines is given.
export const massOf = (lines: number) => rung(lines || 1, FILE);
// After how many small pieces of work, each of some thousandths of a
// millisecond, the page may draw a frame. A stop costs a part of that as well.
const OFTEN = 32;
// A path in its parts, taken apart once: a district is asked for them at
// every depth of every city it is in.
const apart = new Map<string, string[]>();
function parts(id: string) {
  let found = apart.get(id);
  if (!found) apart.set(id, (found = id.split("/")));
  return found;
}
// Divides the ground among folders down the tree of their names: at every
// depth among the parts their paths have there. `extras` stand among them, and
// are of a folder above.
function hierarchy(
  folders: Place[],
  box: Poly,
  place: (p: Place, poly: Poly, town: Town) => Cut,
  town: Town,
  later: (() => void)[],
  depth = 0,
  extras: (Place | Branch)[] = [],
): Cut | void {
  let items: (Place | Branch)[];
  for (;;) {
    const paths = new Map<string, Place[]>();
    items = [...extras];
    for (const f of folders) {
      const part = parts(f.id)[depth];
      if (!part) {
        items.push(f);
        continue;
      }
      const list = paths.get(part);
      if (list) list.push(f);
      else paths.set(part, [f]);
    }
    for (const list of paths.values())
      items.push(
        list.length === 1
          ? list[0]
          : {
              id:
                parts(list[0].id)
                  .slice(0, depth + 1)
                  .join("/") + "/",
              mass: rung(sum(list), DISTRICT),
              depth,
              children: list,
            },
      );
    // A repository dominated by one prefix, such as src/, otherwise leaves
    // isolated files spanning the full map height in subpixel strips. What
    // stands beside such a folder is divided together with what is in it.
    const threshold = 0.9 * sum(items);
    const dominant = items.find(
      (p): p is Branch => "depth" in p && p.mass > threshold,
    );
    if (!dominant || items.length === 1) break;
    folders = dominant.children;
    depth = dominant.depth + 1;
    extras = items.filter((p) => p !== dominant);
  }
  const down: Placing<Place | Branch> = (p, b, _, town, carried) =>
    "depth" in p
      ? hierarchy(p.children, b, place, town, later, p.depth + 1, carried)
      : place(p, b, town);
  return split({ place: down, later }, items, box, town);
}
// What is in a file stands in a row inside it.
export function seat(p: Place) {
  const step = Math.min(2, (p.r * 1.7) / Math.max(1, p.children.length));
  for (const [i, s] of p.children.entries()) {
    s.x = p.x;
    s.y = p.y + step * (i - (p.children.length - 1) / 2);
    s.r = step / 2;
  }
}
// How near the view has to come for what is written in a file to be read.
const reading = (p: Place) =>
  Math.max(180, 468 / p.r, (18 * (p.lines + 3)) / (1.52 * p.r));
// Bends everything but the inside of the districts, which was bent as it was
// divided, and the streets, which come bent from Rust: the ground of the
// districts, the banks and shores, and the coast.
function* settle(model: Model): Steps {
  const { lie: land } = model,
    step = reach(model.size),
    ring = (poly: Poly) => land.ring(poly, step),
    row = <Q extends Point>(list: Q[]): Q[] => list.map(land.to);
  for (const [i, p] of model.levels[0].points.entries()) {
    if (i % OFTEN === 0) yield;
    p.flat = { center: p.center, plot: p.plot };
    centred(p, land.to(p.center));
    p.plot = p.tile = bounds(ring(p.plot.poly));
  }
  for (const region of model.regions) {
    yield;
    const { water } = region;
    // The edge of a region and its bank are divided into as many parts, so
    // that each part of the one has its part of the other.
    const { poly, bank } = region,
      quay: Poly = [],
      edge: Poly = [],
      open: boolean[] = [];
    for (const [i, a] of poly.entries()) {
      const j = (i + 1) % poly.length,
        b = poly[j],
        count = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
      for (let k = 0; k < count; k++) {
        const at = (p: Point, q: Point) =>
          land.to({
            x: p.x + ((q.x - p.x) * k) / count,
            y: p.y + ((q.y - p.y) * k) / count,
          });
        edge.push(at(a, b));
        quay.push(at(bank[i], bank[j]));
        open.push(!!water?.sides[i].sea);
      }
    }
    region.flat = { poly, bank };
    region.poly = edge;
    region.bank = quay;
    // Which of those parts look out to sea and not over a channel.
    region.open = open;
    region.center = land.to(region.center);
    if (water) {
      water.shore = row(water.shore);
      water.foot = row(water.foot);
      water.trees = row(water.trees);
    }
  }
  for (const strip of model.coast) {
    strip.line = row(strip.line);
    strip.foot = row(strip.foot);
    strip.trees = row(strip.trees);
  }
  model.flat = { perimeter: model.perimeter };
  model.perimeter = ring(model.perimeter);
}

// Sets a city's measures by how many files it has and how many lines, and
// gives every file and district the mass its ground is given out by.
function measure(model: Model): Measures {
  // The ground a city stands on is in proportion to its files, so a lot is
  // much the same size in a city of seventy files as in one of thousands:
  // a small codebase is a small island, seen from nearer. Past six thousand
  // files the island is as large as it gets and the lots grow smaller.
  const size = (model.size = Math.max(
    0.05,
    Math.min(1, Math.sqrt(rung(model.levels[1].points.length, ISLAND) / 6000)),
  ));
  // A small place is a village and is built as one: houses in gardens. As
  // it grows it is built up, and the files most depended on are built up
  // first, as the middle of a town is: `urban` is the part of the files
  // that are city buildings, none of them below a hundred files or so and
  // all of them from two thousand.
  const grown = Math.min(1, Math.max(0, (size - 0.13) / 0.45));
  const urban = grown * grown * (3 - 2 * grown);
  model.village = urban < 0.5;
  const standing = [...model.levels[1].points],
    built = Math.round(urban * standing.length);
  // Where all of them are, no order has to be found.
  if (built < standing.length)
    standing.sort(
      (a, b) =>
        (b.incoming?.length ?? 0) - (a.incoming?.length ?? 0) ||
        (b.lines || 0) - (a.lines || 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  for (const [i, p] of standing.entries()) p.village = i >= built;
  model.halfWidth = 1100 * size;
  model.halfHeight = 880 * size;
  model.radius = 1500 * size;
  // How far the land and its shallows may reach past the edge of the city.
  model.shore = 60 + 300 * size;
  // The edge of the city: a rectangle with its corners cut off unevenly.
  const box = [
    [-1, -0.63],
    [-0.81, -0.94],
    [-0.31, -1],
    [0.68, -0.98],
    [0.93, -0.84],
    [1, -0.56],
    [0.99, 0.6],
    [0.87, 0.94],
    [0.52, 1],
    [-0.72, 0.97],
    [-0.97, 0.79],
    [-1, 0.36],
  ].map(([x, y]) => ({ x: x * 1540 * size, y: y * 880 * size }));
  // As much is built on it as would be on the whole rectangle.
  const scale = FLOOR * Math.sqrt((3080 * 1760 * size * size) / area(box));
  // How far apart the files would stand were they all of one size: the
  // measure of the streets and the blocks. It goes by steps, as the size
  // of the island does.
  const lot = (model.lot = Math.sqrt(
    area(box) / rung(Math.max(1, model.levels[1].points.length), ISLAND),
  ));
  // The lanes of a village are narrower, and so is the one round it.
  const quay = (model.village ? LANE : QUAY) * lot;
  model.perimeter = box;
  const land = (model.lie = lie(model.name ?? "", size));
  // What a file is built on goes by its lines. Its ground is that and a
  // plot besides, the same for all: a small house has a pavement before it
  // and streets round its block as a large one does.
  for (const file of model.levels[1].points) file.built = massOf(file.lines);
  const stock = model.levels[1].points.reduce((n, p) => n + p.built, 0),
    plot =
      PLOT * rung(stock / Math.max(1, model.levels[1].points.length), FILE);
  for (const folder of model.levels[0].points) {
    for (const file of folder.children) file.mass = file.built + plot;
    folder.mass = rung(sum(folder.children), DISTRICT);
  }
  // How much is built for each line there is, the same all over the city. It
  // goes by steps, or a line more anywhere would build every file anew.
  const each = (model.each = (scale * scale * area(box)) / rung(stock, ISLAND));
  return { size, box, lot, scale, quay, each, land };
}
// Says where the middle of a place is. The page measures across in units of
// 1.4 of the city's.
function centred(p: Place, center: Point) {
  p.center = center;
  p.x = center.x / 1.4;
  p.y = center.y;
}
// Gives a place its ground. The city as a whole has its middle at zero.
function position(p: Place, poly: Poly, box: Poly) {
  centred(p, poly === box ? { x: 0, y: 0 } : centroid(poly));
  p.plot = p.tile = bounds(poly);
  p.r = Math.max(1e-4, clearance(poly, p.center) / 1.4);
}
// A file on its lot, which is a piece of a block inside the kerb. `kerb`
// is that block and `middle` the ground out to the middle of its streets.
function file(
  measures: Measures,
  p: Place,
  poly: Poly,
  grid: number,
  { land: kerb, middle }: Block,
) {
  const { size, box, lot, scale, each, land } = measures;
  position(p, poly, box);
  const asked = each * p.built * LOOSE[loose(p)],
    // Where the middle of the lot comes to lie, and the lot itself.
    lies = land.to(p.center),
    own = land.ring(poly, reach(size)),
    way = land.turned(p.center, grid, lies);
  // The building stands at the pavement of the longest side the lot has
  // on a street, as wide as the lot, and its yard is behind it: so the
  // buildings of a block stand side by side round its edge. A file that
  // has a block to itself stands in the middle of it.
  let front: Point | null = null,
    longest = 0,
    open = 0;
  const margins = sidesOf(poly, (a: Point, b: Point) => {
    if (!edging(a, b, kerb)) return 0.012 * lot;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    open++;
    if (length > longest) {
      longest = length;
      front = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    return WALK * lot;
  });
  p.flat = { center: p.center, plot: p.plot };
  p.door = doorstep(middle, front ?? p.center);
  const alone = open === poly.length || p.village,
    facing = front && !alone ? land.to(front) : undefined;
  const built = (part: number) => {
    const yard = setback(
      poly,
      margins.map((m) => m * part),
    );
    if (!yard) return null;
    const bent = yard === poly ? own : land.ring(yard, reach(size));
    return rectangle(bent, asked / Math.abs(area(bent)), way, 24, facing);
  };
  // Where the pavement leaves too little room for the building, the
  // building has more of it.
  let stood: Poly | null = null;
  for (const part of [1, 0.4, 0]) {
    const found = built(part);
    if (found && (!stood || area(found) > area(stood) * 1.02)) stood = found;
    if (stood && area(stood) > 0.98 * asked) break;
  }
  // A lot too pointed for any rectangle is built on as it is shaped.
  p.tile = bounds(
    stood ??
      inset(
        own,
        centroid(own),
        Math.min(FLOOR, Math.sqrt(asked / Math.abs(area(own)))),
      ),
  );
  p.plot = bounds(own);
  // What is written in the file keeps to the middle of its ground, where there
  // is most room for it. What stands on the building, its roof, its name or a
  // crane, goes by the middle of the building.
  centred(p, lies);
  p.center = centroid(p.tile.poly);
  p.scale = scale;
}
// The kerb of a block as it is drawn, on the island.
function island({ lot, land, size }: Measures, kerb: Poly) {
  const yard = setback(
    kerb,
    kerb.map(() => 0.05 * lot),
  );
  return {
    ring: land.ring(rounded(kerb, 0.12 * lot), reach(size)),
    yard: yard && land.ring(yard, reach(size)),
  };
}
const lined = ({ land, size }: Measures, { a, b, half }: Middle) => ({
  path: land.ring([a, b], reach(size), false),
  half,
});
// Whether two lists hold the same.
const alike = (a: unknown[], b: unknown[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
// The files of a district in groups, each of which shares a block. The groups
// come of the files, in the order the district has them, and of what they
// depend on each other for. Where all of that is what it was in the city before,
// the groups are those of `known`, and are not worked out again.
function grouping(files: Place[], known?: Grouping): Grouping {
  const within: unknown[] = [];
  for (const f of files) {
    within.push(f.id, f.built, f.mass, f.first, loose(f), f.village);
    for (const e of f.outgoing)
      if (e.b.parent === f.parent && e.b !== f) within.push(e.b.id, e.weight);
  }
  if (known && alike(known.within, within)) return known;
  const place = new Map(files.map((f, i): [Place, number] => [f, i])),
    groups = blocks(files),
    told = (f: Place) => [f.id, f.built, f.mass, loose(f), f.village].join(":");
  return {
    within,
    members: groups.map((group) => group.map((f) => place.get(f)!)),
    grouped: groups
      .map((group) => group.slice().sort(arrival).map(told).join(" "))
      .join("|"),
  };
}
// Divides a district inside: into blocks with streets between them, or,
// where it is only a part of a block, into the lots of its files. `grid` is the
// way its streets run.
function divide(
  measures: Measures,
  p: Place,
  grid: number,
  groups: Group[],
  village: boolean,
): Inside {
  const { lot, each, land, size } = measures,
    border = p.plot.poly,
    { ways, block } = p.ground,
    inside: Inside = { files: new Map(), rings: [], kerbs: [], lanes: [] },
    laid: Middle[] = [],
    holders: (Group | Green)[] = [...groups];
  // A district of some size keeps a piece of its ground open: a small
  // park among its files, beside the middle one of its groups.
  if (p.children.length >= PARKED)
    holders.push({
      id: groups[groups.length >> 1].id + "#",
      mass: GREEN * sum(groups),
      green: true,
    });
  const town: Town = {
    lot,
    least: BLOCK * lot * lot,
    village,
    way: grid,
    cuts: lines(border, ways),
    lines: laid,
    enclose(poly, cuts) {
      const ways = sidesOf(poly, (a, b) => street(cuts, a, b)),
        kerb = kerbed(poly, ways);
      inside.kerbs.push(island(measures, kerb));
      inside.rings.push(poly);
      return { land: kerb, middle: poly, ways };
    },
    // Part of a block that other districts have the rest of.
    block,
  };
  // The park, inside the pavement of its block.
  function plant(parcel: Poly, { land: kerb }: Block) {
    const green =
      setback(
        parcel,
        sidesOf(parcel, (a, b) => (edging(a, b, kerb) ? WALK * lot : 0)),
      ) ?? parcel;
    inside.park = {
      id: p.id + "#park",
      plot: bounds(land.ring(green, reach(size))),
      center: land.to(centroid(green)),
      trees: planting(green).map((tree) => land.to(tree)),
    };
  }
  // A file alone is a block, and so is a park, so each of them finds one.
  const place: Placing<Place> = (f, poly, _, { block }) =>
    file(measures, f, poly, grid, block!);
  // A group on its parcel, a part of a block or all of it. One that has a block
  // to itself is put in it only as its files are parted.
  const stand: Placing<Group | Green> = (group, parcel, tight, town) => {
    if ("children" in group)
      split(
        { place, grid, local: true, floor: each },
        group.children,
        parcel,
        town,
        tight,
      );
    else plant(parcel, town.block!);
  };
  split(
    { place: stand, grid },
    holders,
    block ? kerbed(border, ways) : border,
    town,
  );
  for (const f of p.children) {
    const { flat, door, center, plot, tile, x, y, r, scale } = f;
    inside.files.set(f.id, { flat, door, center, plot, tile, x, y, r, scale });
  }
  inside.lanes = laid.map((middle) => lined(measures, middle));
  return inside;
}
// Gives a district its inside, and returns what is kept of it for the next
// city. `known` is what the city before kept: where the district is made from
// the same, that is taken over.
function folder(
  model: Model,
  measures: Measures,
  p: Place,
  known?: Interior,
): Interior {
  const border = p.plot.poly,
    { ways, block, way } = p.ground,
    grid = way ?? bearing(border),
    { within, members, grouped } = grouping(p.children, known);
  // What the inside of the district is made from: the measures of the city, its
  // ground, the streets round it, and its files in the order they stand in.
  const signature = [
    measures.each,
    measures.size,
    measures.lot,
    grid,
    grouped,
    border.length,
    block?.middle.length ?? 0,
    ...ways,
  ];
  for (const poly of block ? [border, block.middle] : [border])
    for (const v of poly) signature.push(v.x, v.y);
  let inside: Inside;
  if (known && alike(known.signature, signature)) {
    inside = known.inside;
    model.kept++;
    for (const f of p.children) Object.assign(f, inside.files.get(f.id));
  } else {
    const groups = members.map((places): Group => {
      const children = places.map((i) => p.children[i]);
      return { id: children[0].id, mass: sum(children), level: 1.5, children };
    });
    inside = divide(measures, p, grid, groups, model.village);
  }
  for (const f of p.children) {
    // A file may have more lines by now and the same lot.
    f.readZoom = reading(f);
    model.maxReadZoom = Math.max(model.maxReadZoom, f.readZoom);
    seat(f);
  }
  model.blocks += members.length;
  p.rings = inside.rings;
  for (const kerb of inside.kerbs) model.islands.push({ ...kerb, district: p });
  model.lanes.push(...inside.lanes);
  if (inside.park) model.parks.push(inside.park);
  return { within, members, grouped, signature, inside };
}
// Divides the land among the districts and returns the cuts. Each district is
// told, in `ground`, how the streets round it run and which block it shares.
function* districts(
  model: Model,
  { box, lot, quay }: Measures,
): Steps<Cut | void> {
  const later: (() => void)[] = [],
    widths = (poly: Poly, cuts: Lane[]) =>
      sidesOf(
        poly,
        (a, b) => street(cuts, a, b) || (edging(a, b, box) ? quay : 0),
      );
  const tree = hierarchy(
    model.levels[0].points,
    box,
    (p, poly, { way, block, cuts }) => {
      p.ground = { way, block, ways: widths(poly, cuts) };
      return { poly, p };
    },
    {
      lot,
      // No block is so large a part of the city that water could part it.
      least: Math.min(BLOCK * lot * lot, 0.03 * area(box)),
      quarter: QUARTER * area(box),
      village: model.village,
      cuts: [],
      // Every district of a block is given this one object. The block has its
      // kerb only once the regions have drawn back (`quays`).
      enclose: (poly, cuts) => ({
        middle: poly,
        land: poly,
        ways: widths(poly, cuts),
      }),
    },
    later,
  );
  for (let next = later.pop(), n = 1; next; next = later.pop(), n++) {
    next();
    if (n % OFTEN === 0) yield;
  }
  return tree;
}
// Does that to every corner of the ground, so that a district that is where it
// was in the city before is there to the last digit.
function evened(cut: Cut) {
  for (const poly of [cut.poly, cut.p?.ground.block?.middle ?? []])
    for (const corner of poly) {
      corner.x = even(corner.x);
      corner.y = even(corner.y);
    }
  if (cut.p) return;
  evened(cut.a);
  evened(cut.b);
}
// Gives the districts the streets they have once the regions have drawn back
// from the water: a quay along it, and the rest moved with the ground.
function* quays(model: Model, measures: Measures, tree: Cut | void): Steps {
  const { quay } = measures,
    moved = ({ water }: Region, poly: Poly) =>
      water ? poly.map(water.to) : poly,
    along = (region: Region, poly: Poly, ways: number[]) =>
      region.water
        ? sidesOf(poly, (a, b) => edging(a, b, region.bank)).map((wet, i) =>
            wet ? quay : ways[i],
          )
        : ways,
    // The blocks that districts share, as they were cut and as they come to lie.
    shared = new Map<Block, Block>();
  for (const [i, p] of model.levels[0].points.entries()) {
    if (i % OFTEN === 0) yield;
    const { ground, region } = p;
    ground.ways = along(region, p.plot.poly, ground.ways);
    if (!ground.block) continue;
    let block = shared.get(ground.block);
    if (!block) {
      const middle = moved(region, ground.block.middle),
        ways = along(region, middle, ground.block.ways),
        land = kerbed(middle, ways);
      shared.set(ground.block, (block = { middle, land, ways }));
      model.islands.push({ ...island(measures, land), district: p });
    }
    ground.block = block;
  }
  yield;
  // The lines down the middle of the wide streets between the districts.
  const inland = (node: Cut): Region | null => {
    if (node.p) return node.p.region;
    const a = inland(node.a),
      b = inland(node.b);
    if (a !== b || !a) return null;
    if (node.lane?.line) {
      const { a: from, b: to, half } = node.lane.line,
        [p, q] = moved(a, [from, to]);
      model.lanes.push(lined(measures, { a: p, b: q, half }));
    }
    return a;
  };
  if (tree) inland(tree);
}
// Finds the streets of a city that is laid out, or takes over those of the city
// before, and leaves `plan` what the next city may take over.
//
// Where every district is as it was, the same files depend on the same
// files and the districts send each other as much, the roads are the
// roads there were and every dependency goes the way it went. How much
// it is says where a district has its gate and which roads are shared.
// `plan.token` says what the city before was made from, and
// `plan.streets` is what it came to.
function* plannedStreets(
  model: Model,
  plan: Plan,
  engine?: Engine,
  aside?: Aside,
): Steps {
  const folders = model.levels[0].points,
    files = model.levels[1],
    points = [...folders, ...files.points];
  let token: (string | number)[] = [folders.length];
  for (const p of folders) token.push(p.id);
  for (const e of files.links) token.push(e.a.id, e.b.id);
  for (const e of model.levels[0].links) token.push(e.weight);
  model.same =
    model.kept === folders.length && !!plan.token && alike(plan.token, token);
  // The very list marks the city it was made for, so it goes on being the
  // same list for as long as the cities are the same.
  if (model.same) token = plan.token!;
  // The city before may still be waiting for its streets (streets.ts).
  // Only a city that is the same waits with it: any other can ask for
  // its own at once.
  if (model.same && plan.settling) yield plan.settling;
  const known = plan.streets;
  // It has none if it was given up on the way.
  model.same &&= known?.token === token;
  if (known && model.same) {
    for (const p of points) p.gate = known.gates.get(p.id)!;
    lead(files.links, (model.ways = known.ways));
    model.streets = known.streets;
    model.flow = known.flow;
    model.bridges = known.bridges;
    model.drawn = known.drawn;
    return;
  }
  // The ways through the districts are kept in Rust, under `plan.roads`.
  // Until this city has its streets the plan has none: the lots it keeps
  // are this city's, and the streets of the one before are not theirs.
  // Streets that come when the plan has gone on to another city are not
  // the plan's either.
  plan.streets = null;
  plan.token = token;
  yield* streetSteps(model, (plan.roads ??= lease()), engine, aside, () => {
    if (plan.token === token)
      plan.streets = {
        token,
        gates: new Map(points.map((p): [string, Point] => [p.id, p.gate])),
        ways: model.ways,
        streets: model.streets,
        flow: model.flow,
        bridges: model.bridges,
        drawn: model.drawn,
      };
  });
  plan.settling = model.pending ?? null;
}

// Gives everything in a city its place, in parts, so that a frame can be drawn
// between two of them.
//
// `plan` is what one city leaves for the next that is laid out, the same
// repository at another commit: how each district was divided inside. A
// district that has the same ground, the same files of the same sizes in
// the same order is not divided again. What a city leaves is left when the
// last part is done, so a city given up half way leaves nothing.
export function* layoutSteps(
  model: Model,
  plan?: Plan | null,
  engine?: Engine,
  aside?: Aside,
): Steps {
  const folders = model.levels[0].points,
    // As they are now: another city may be laid out under the same plan
    // before this one is done.
    before = plan?.interiors;
  model.kept = 0;
  model.blocks = 0;
  model.parks = [];
  model.islands = [];
  model.lanes = [];
  model.maxReadZoom = 0;
  yield;
  const measures = measure(model),
    { size, box } = measures;
  yield;
  const tree = yield* districts(model, measures);
  if (tree) evened(tree);
  yield;
  model.regions = regions(tree, folders, size);
  yield;
  for (const region of model.regions)
    for (const { p, poly } of region.leaves) position(p, poly, box);
  yield;
  model.coast = coast(box, model.regions, size, model.name);
  yield;
  model.crossings = [];
  if (model.regions.some((r) => r.water)) {
    model.crossings = yield* crossings(folders);
    for (const { water, leaves } of model.regions)
      if (water)
        for (const { p, poly } of leaves) position(p, poly.map(water.to), box);
  }
  yield;
  yield* quays(model, measures, tree);
  yield;
  const interiors = new Map<string, Interior>();
  let since = 0;
  for (const p of folders) {
    interiors.set(p.id, folder(model, measures, p, before?.get(p.id)));
    since += p.children.length;
    if (since < OFTEN) continue;
    since = 0;
    yield;
  }
  model.parks.sort(
    (a, b) => area(b.plot.poly) - area(a.plot.poly) || compare(a, b),
  );
  yield;
  yield* settle(model);
  yield;
  if (plan) {
    yield* plannedStreets(model, plan, engine, aside);
    plan.interiors = interiors;
  } else yield* streetSteps(model, null, engine, aside);
}
