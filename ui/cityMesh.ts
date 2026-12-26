import type {
  Building,
  Engine,
  Mesh,
  Model,
  Place,
  Point,
  Poly,
  Region,
  Steps,
  Street,
  Tree,
} from "./types.ts";
import { cityCamera } from "./cityCamera.ts";
import { hills, rolling } from "./hills.ts";
import { summit } from "./massing.ts";
import type { Lawn } from "./cityLots.ts";
import { byWater, grown, lawnOf } from "./cityLots.ts";
import { here } from "./cityEngine.ts";

// The city as the buffers a GPU draws: every building, every piece of
// ground and every road once, in map units. The camera is applied on the
// GPU, so nothing here is made again when the view moves.

// A colour in numbers from 0 to 255, or a tint in parts of one.
type Rgb = [r: number, g: number, b: number];
// A stretch of the map in cells.
interface Sheet extends Point {
  w: number;
  h: number;
  cell: number;
  columns: number;
  rows: number;
}
type Rows = ReturnType<typeof rows>;
type Part =
  | "water"
  | "shallows"
  | "shelf"
  | "banks"
  | "land"
  | "trees"
  | "groves"
  | "kerbs"
  | "roads"
  | "bridges"
  | "bays"
  | "lamps"
  | "glints"
  | "floods"
  | "beacons";
// What a city is painted from.
export interface CityMesh {
  ground: {
    vertices: Uint8Array<ArrayBuffer>;
    indices: Uint32Array<ArrayBuffer>;
  };
  lines: Uint8Array<ArrayBuffer>;
  trees: Uint8Array<ArrayBuffer>;
  points: Uint8Array<ArrayBuffer>;
  // Each span is a district, its first row, the row after its last and its
  // colour.
  floors: {
    rows: Rows;
    indices: Uint32Array<ArrayBuffer>;
    spans: [p: Place, from: number, to: number, color: Rgb][];
  };
  buildings: Mesh;
  // The traffic of the idle city (`flowSteps`).
  flow: Uint8Array;
  // Which part of its list each kind of thing takes, by the name of the kind.
  ranges: Record<Part, [from: number, count: number]>;
  // Whether it was made without its lawns and kerbs.
  bare: boolean;
  tallest: number;
  // Each warning light as its row among the points and the building it stands
  // on, whose height it keeps.
  beacons: [row: number, shape: Building][];
  // The edge of the city, for the light on the water round it.
  perimeter: Poly;
  // Where the land lies, for working out how deep the water is, and where
  // everything that stands is, for how high it stands round a place.
  chart: Sheet;
  skyline: Sheet;
}

// One light for the whole city: a low moon. Its light travels along `sun`
// (cityShaders.ts) on screen and every wall, roof pitch and embankment takes its tone from
// that direction. Nothing casts a shadow. The camera can be turned, and the
// moon stays where it is on the screen: a face is given the way its foot
// runs on the map, and the GPU works out how it stands to the light.
//
// The camera where it first stands, for what is settled once: which side of
// a lot its bays take, where a warning light steps aside.
const basis = cityCamera(1, 0, 0);
const across = (dx: number, dy: number) => basis.a * dx + basis.c * dy,
  down = (dx: number, dy: number) => basis.b * dx + basis.d * dy;

// How long each list of a mesh came to the last time. The next city is
// most often the same one a commit later, and its lists are made to that
// size from the start: one grown from nothing is copied over and over.
const lengths = new Map<string, number>();
const roomFor = (name = "") => Math.ceil(1.05 * (lengths.get(name) ?? 0));

// A list of rows of 32-bit words, which grows as it is written. `f` and `u` are
// the same words, read as fractions and as whole numbers.
function rows(words: number, name?: string) {
  let f = new Float32Array(words * Math.max(1024, roomFor(name))),
    u = new Uint32Array(f.buffer),
    count = 0;
  // Makes room for this many rows in all.
  function reach(all: number) {
    if (all * words <= u.length) return;
    const next = new Uint32Array(Math.max(2 * u.length, all * words));
    next.set(u);
    u = next;
    f = new Float32Array(u.buffer);
  }
  return {
    words,
    // The index of a new row.
    add() {
      reach(count + 1);
      return count++;
    },
    get f() {
      return f;
    },
    get u() {
      return u;
    },
    get count() {
      return count;
    },
    set count(n) {
      count = n;
    },
    get bytes() {
      if (name) lengths.set(name, count);
      return new Uint8Array(u.buffer, 0, count * words * 4);
    },
    // Rows that were made elsewhere, as they are.
    append(made: ArrayLike<number>) {
      const from = count;
      count += made.length / words;
      reach(count);
      u.set(made, from * words);
    },
  };
}
// The same for triangles, each of which is three corners.
function indices(name: string) {
  let u = new Uint32Array(Math.max(4096, roomFor(name))),
    count = 0;
  return {
    push(a: number, b: number, c: number) {
      if (count + 3 > u.length) {
        const next = new Uint32Array(u.length * 2);
        next.set(u);
        u = next;
      }
      u[count++] = a;
      u[count++] = b;
      u[count++] = c;
    },
    get count() {
      return count;
    },
    get data() {
      lengths.set(name, count);
      return u.subarray(0, count);
    },
  };
}
// A colour as one whole number, red in its lowest eight bits, as the GPU
// unpacks it.
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
export const rgba = (r: number, g: number, b: number, a = 255) =>
  (byte(r) | (byte(g) << 8) | (byte(b) << 16) | (byte(a) << 24)) >>> 0;
export function hex(color: string, alpha = 1) {
  const n = parseInt(color.slice(1, 7), 16);
  const a = color.length > 7 ? parseInt(color.slice(7, 9), 16) / 255 : 1;
  return rgba(n >> 16, (n >> 8) & 255, n & 255, 255 * a * alpha);
}

// The triangles of a simple polygon, convex or not, as triples of indices.
export function triangulate(poly: Poly) {
  const n = poly.length,
    order = poly.map((_, i) => i),
    result: number[][] = [];
  if (n < 3) return result;
  let turn = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i],
      b = poly[(i + 1) % n];
    turn += a.x * b.y - b.x * a.y;
  }
  if (turn < 0) order.reverse();
  const cross = (a: Point, b: Point, c: Point) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  // Only a corner that turns inward can lie inside an ear, and cutting an
  // ear never makes one that did not.
  const inward = order.filter(
    (k: number, i: number) =>
      cross(poly[order.at(i - 1)!], poly[k], poly[order[(i + 1) % n]]) <= 0,
  );
  while (order.length > 3) {
    let cut = -1;
    for (let i = 0; i < order.length && cut < 0; i++) {
      const a = poly[order[(i + order.length - 1) % order.length]],
        b = poly[order[i]],
        c = poly[order[(i + 1) % order.length]];
      if (cross(a, b, c) < 0) continue;
      let empty = true;
      for (const k of inward) {
        const p = poly[k];
        if (p === a || p === b || p === c) continue;
        if (cross(a, b, p) > 0 && cross(b, c, p) > 0 && cross(c, a, p) > 0) {
          empty = false;
          break;
        }
      }
      if (empty) cut = i;
    }
    // A ring that folds on itself has no ear left: take any corner.
    if (cut < 0) cut = 0;
    const m = order.length;
    result.push([order[(cut + m - 1) % m], order[cut], order[(cut + 1) % m]]);
    const at = inward.indexOf(order[cut]);
    if (at >= 0) inward.splice(at, 1);
    order.splice(cut, 1);
  }
  result.push([order[0], order[1], order[2]]);
  return result;
}

// What stands for code is pale grey and what leads between it is dark grey,
// so the two cannot be taken for each other: roofs are the palest thing in
// the city, the walls and the empty lots stay in their family, and the roads
// lie well below all of them, just above the ground.
// Three materials, all close to neutral and all leaning a little to blue,
// as pale things do at night: a cool grey, a cooler one and a stone. Each
// is brought to the same luminance below.
const materials = [
  [0.925, 1, 1.1],
  [0.905, 0.995, 1.13],
  [0.95, 1, 1.065],
];
// What a building is made of says how long its file has lain untouched.
// Each row is the tint of one era, then how light it is beside the rest:
// first a building whose age is not known, then the eras from the newest
// to the oldest. Every tint is brought to the same luminance before it is
// made lighter or darker, so only what is meant to differ in lightness does.
const luminance = (r: number, g: number, b: number) =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;
const made = (tints: number[][]): Rgb[][] =>
  tints.map(([x, y, z, light = 1]) =>
    materials.map(([r, g, b]): Rgb => {
      const k = (0.67 * light) / luminance(r * x, g * y, b * z);
      return [r * x * k, g * y * k, b * z * k];
    }),
  );
// Stone: the new city keeps the cold of glass and the old town comes out a
// shade warmer, at the same lightness.
const stone = [
  [1, 1, 1],
  [0.99, 1, 1.02],
  [1, 1, 1],
  [1.035, 1, 0.955],
  [1.07, 1, 0.905],
];
const walls = made(stone);
// Roofs, which are most of what is seen from above: pale concrete on the
// new, and on the old the dark warm brown of tile and slate.
const tiles = [
  [1, 1, 1],
  [0.97, 1, 1.05, 1.06],
  [1, 1, 1],
  [1.1, 1, 0.9, 0.86],
  [1.22, 0.98, 0.8, 0.74],
];
const roofs = made(tiles);
// The roofs of a village are darker than its walls in every era, so that a
// house reads as a house from the far side of the island: slate where the
// files are new, and the same brown tile where they are old.
const slates = made([
  [0.9, 1, 1.14, 0.68],
  [0.84, 1, 1.2, 0.72],
  [0.9, 1, 1.14, 0.68],
  [1.14, 1, 0.88, 0.68],
  [1.26, 0.98, 0.78, 0.66],
]);
// The ground: lots, blocks and the floor of a district. Cold paving where
// the files are new, warm stone where they are old.
const tints = [
  [1, 1, 1],
  [0.96, 1, 1.06],
  [1, 1, 1],
  [1.07, 1, 0.91],
  [1.14, 1, 0.82],
];
const grounds = made(tints);
// The lots of a village are gardens: lawn, fresh where the files are new
// and dry where they are old.
const lawns = made([
  [0.8, 1, 0.74, 0.6],
  [0.72, 1, 0.82, 0.6],
  [0.78, 1, 0.76, 0.6],
  [0.92, 1, 0.66, 0.6],
  [1.04, 1, 0.6, 0.6],
]);
// A landmark is of the stuff of the town it stands in: the walls, roofs
// and paving of its era, a shade lighter, as stone is that has been kept.
// It is known by its form, the square round it and the light on it at
// night, and not by a colour nothing else in the city has.
const kept = (of: number[][], lighter: number) =>
  made(of.map(([x, y, z, light = 1]) => [x, y, z, light * lighter]));
const limestone = kept(stone, 1.12),
  copper = kept(tiles, 1.1),
  squares = kept(tints, 1.1);
// One tone for the whole city, a little paler where more files depend on
// the building.
function tone(shape: Building, of: Rgb[][]): Rgb {
  const era = shape.form.era,
    row = era == null ? 0 : 1 + era,
    [r, g, b] = of[row][shape.form.seed % 3];
  // Sixteen steps of brightness below, and up to three more for the files that
  // depend on it.
  const value =
    34 +
    6 * Math.round(15 + Math.min(3, Math.log2(1 + shape.p.incoming.length)));
  return [value * r, value * g, value * b];
}
// How old the files of a place are, taken together: between 0 and 3, or
// nothing where no age is known.
function aged(files: Place[]) {
  let sum = 0,
    count = 0;
  for (const f of files)
    if (f.era != null) {
      sum += f.era;
      count++;
    }
  return count ? sum / count : null;
}
// A colour of the ground as it is where the files are that old: warmer or
// colder, and no lighter.
export function weathered(color: string, age: number | null): Rgb {
  const n = parseInt(color.slice(1, 7), 16),
    r = n >> 16,
    g = (n >> 8) & 255,
    b = n & 255;
  if (age == null) return [r, g, b];
  const lo = Math.min(3, Math.floor(age)),
    hi = Math.min(3, lo + 1),
    f = age - lo,
    [x, y, z] = [0, 1, 2].map(
      (i) => tints[1 + lo][i] * (1 - f) + tints[1 + hi][i] * f,
    ),
    k = luminance(r, g, b) / luminance(r * x, g * y, b * z);
  return [r * x * k, g * y * k, b * z * k];
}
// The colour of a roof where it is drawn flat, as the city fades into code.
const roofing = (shape: Building) =>
  shape.p.landmark ? copper : shape.p.village ? slates : roofs;
export function roofColor(shape: Building) {
  const [r, g, b] = tone(shape, roofing(shape));
  return `rgb(${byte(r)},${byte(g)},${byte(b)})`;
}

// Every building as triangles. A vertex has two places: on the plain prism
// over the footprint and on the building's full form. The GPU moves it from
// one to the other as the building grows on screen, so a setback of a pixel
// is never drawn and none appears at a jump.
//
// Heights are parts of the building's own height, which the GPU is told
// apart from the form, so a building can grow or sink without being made
// again. Every file has its lot as well, paving inside a kerb, which is all
// that shows of a building with no height.
//
// `shapes` are the buildings: { p, height, form }. The result holds 9 words
// a vertex (plain x y, full x y, plain height, full height, colour, index
// and flags, the way the face runs) and 8 words a building: the shorter
// side of its lot, the height it had, the light a selection puts on it and
// the height it has. The other four are filled in by cityGpu.ts.
//
// The triangles themselves are made in Rust (city/src/buildings.rs), by
// `engine`: here and now, or beside the page, and then what is returned is
// a promise of them.
export function buildingMesh(shapes: Building[], engine: Engine = here) {
  const { whole, parts } = told(shapes);
  return engine.buildings(whole, parts);
}

// The tints of every material, a row of numbers.
const tables = [
  walls,
  roofs,
  slates,
  grounds,
  lawns,
  limestone,
  copper,
  squares,
];
const palette = Float64Array.from(tables.flat(3));

// The buildings told in two rows of numbers, whole ones and fractions, as
// `city/src/buildings.rs` reads them.
function told(shapes: Building[]) {
  let ints = 1 + tables.length,
    nums = palette.length;
  for (const { p, form } of shapes) {
    const n = p.tile.poly.length;
    ints += 8;
    nums += 5 + 2 * n + (form.slope ? n : 0) + (form.ridge ? n : 0);
    for (const t of form.tiers) {
      const places = t.at?.length ?? 0;
      ints += 2 + places;
      nums += 5 + places;
    }
  }
  const whole = new Int32Array(ints),
    parts = new Float64Array(nums);
  let i = 0,
    k = palette.length;
  whole[i++] = shapes.length;
  for (const table of tables) whole[i++] = table.length;
  parts.set(palette);
  for (const shape of shapes) {
    const { p, form, height } = shape,
      poly = p.tile.poly,
      c = p.center;
    whole[i++] = poly.length;
    whole[i++] =
      (p.landmark ? 1 : 0) |
      (shape.riverside ? 2 : 0) |
      (p.village ? 4 : 0) |
      (form.slope ? 8 : 0);
    whole[i++] = form.era ?? -1;
    whole[i++] = form.seed;
    whole[i++] = p.incoming.length;
    whole[i++] = form.anchor;
    whole[i++] = form.ridge ? form.ridge.edge : -1;
    whole[i++] = form.tiers.length;
    parts[k++] = Math.min(p.tile.w, p.tile.h);
    parts[k++] = height;
    parts[k++] = c.x;
    parts[k++] = c.y;
    parts[k++] = form.offset;
    for (const q of poly) {
      parts[k++] = q.x;
      parts[k++] = q.y;
    }
    if (form.slope) {
      parts.set(form.slope, k);
      k += poly.length;
    }
    if (form.ridge) {
      parts.set(form.ridge.along, k);
      k += poly.length;
    }
    for (const t of form.tiers) {
      whole[i++] = (t.shed ? 1 : 0) | (t.wall ? 2 : 0);
      whole[i++] = t.at?.length ?? 0;
      if (t.at) for (const [corner] of t.at) whole[i++] = corner;
      parts[k++] = t.s0;
      parts[k++] = t.s1;
      parts[k++] = t.lo;
      parts[k++] = t.hi;
      parts[k++] = t.ridge ?? 0;
      if (t.at) for (const [, toward] of t.at) parts[k++] = toward;
    }
  }
  return { whole, parts };
}

// Kinds of ground: a flat colour, water, and green land.
const FLAT = 0,
  WATER = 1,
  LAND = 4;
// Styles of line. The width of a line is in pixels of the screen, so that a
// lane stays legible from far, unless its style says otherwise.
const FIXED = 0,
  // The width is in units of the map.
  MAPPED = 1,
  // Lines on a lot, which come in as the lot grows on the screen.
  BAY = 3,
  // The ends too are in pixels of the screen.
  SCREEN = 4,
  // As `MAPPED`, but gone from far.
  KERB = 5;
// Kinds of point: the head of a trip, a warning light, a glint on the water and
// the light on a landmark. Kind 3 is a lamp, which `city/src/lights.rs` makes.
export const HEAD = 0;
const BEACON = 1,
  GLINT = 2,
  FLOOD = 4;

// How a line is added to a mesh, and a point.
type Line = (
  a: Point,
  b: Point,
  width: number,
  color: number,
  style?: number,
  param?: number,
) => void;
type Mark = (
  x: number,
  y: number,
  h: number,
  size: number,
  kind: number,
) => void;

// Sand, the outer half of which shows: the land is laid over the rest.
// It gathers where the coast draws back, in broad beaches, and is thin
// where the land stands out into the sea.
function layBeach(
  points: Poly,
  closed: boolean,
  size: number,
  line: Line,
  when: (i: number) => unknown = () => true,
) {
  const n = points.length,
    reach = Math.max(2, Math.round(n / 60)),
    at = (i: number) =>
      points[closed ? (i + 2 * n) % n : Math.min(n - 1, Math.max(0, i))];
  const wide = points.map((a: Point, i: number) => {
    // Left of the way the line runs is out to sea: how far this place
    // lies inside the line from one side of it to the other.
    const p = at(i - reach),
      q = at(i + reach),
      far = Math.hypot(q.x - p.x, q.y - p.y) || 1,
      deep =
        ((a.x - p.x) * (q.y - p.y) - (a.y - p.y) * (q.x - p.x)) / far / far,
      drift = rolling(a.x - 173, a.y + 59, 0.5 * size) - 0.42;
    return Math.min(4.2, Math.max(0.55, 1 - 16 * deep + 3.2 * drift));
  });
  // The sand thins out over a stretch of shore, not from one step to
  // the next.
  for (let i = 0; i < n - (closed ? 0 : 1); i++) {
    if (!when(i)) continue;
    let sum = 0;
    for (let k = -4; k <= 5; k++)
      sum +=
        wide[
          closed ? (i + k + 2 * n) % n : Math.min(n - 1, Math.max(0, i + k))
        ];
    line(
      points[i],
      at(i + 1),
      (0.14 + 0.26 * Math.min(1, 6 * size)) * sum,
      hex("#77705c"),
      MAPPED,
    );
  }
}
// Bays on the lots wide enough to show them: along the longest side, and
// along the one across from it when the lot is deep enough for two rows.
// Each line leans with the sides next to it, so the row follows a lot of
// any shape.
//
// Bays are of the new city. The lot of a file long untouched is a yard:
// no lines on it, and in the old town a course of paler stone set in from
// its edge.
function markLots(shapes: Building[], line: Line) {
  for (const shape of shapes) {
    if (shape.height || shape.p.absent) continue;
    const { tile, center: c } = shape.p,
      poly = tile.poly,
      n = poly.length,
      size = Math.min(tile.w, tile.h);
    if (size < 4) continue;
    // In a village an old lot is an orchard and has no lines at all.
    if (shape.p.village && shape.p.era! >= 2) continue;
    if (shape.p.era! >= 2) {
      if (shape.p.era! < 3) continue;
      const set = poly.map((q: Point) => ({
        x: q.x + (c.x - q.x) * 0.24,
        y: q.y + (c.y - q.y) * 0.24,
      }));
      for (let i = 0; i < n; i++)
        line(set[i], set[(i + 1) % n], 0, hex("#dccbb2"), BAY, size);
      continue;
    }
    const span = (a: Point, b: Point) =>
      Math.hypot(across(b.x - a.x, b.y - a.y), down(b.x - a.x, b.y - a.y));
    let from = 0,
      longest = 0;
    for (let i = 0; i < n; i++) {
      const d = span(poly[i], poly[(i + 1) % n]);
      if (d > longest * 1.000001) {
        longest = d;
        from = i;
      }
    }
    const inner = (q: Point) => ({
      x: q.x + (c.x - q.x) * 0.1,
      y: q.y + (c.y - q.y) * 0.1,
    });
    // A new lot in a village is a kitchen garden: rows right across it.
    const plot = shape.p.village;
    const rows = !plot && n === 4 && shape.form.seed % 2 ? 2 : 1;
    for (let row = 0; row < rows; row++) {
      const i = (from + 2 * row) % n,
        a = inner(poly[i]),
        b = inner(poly[(i + 1) % n]),
        h = inner(poly[(i + n - 1) % n]),
        k = inner(poly[(i + 2) % n]);
      const depth = (span(a, h) + span(b, k)) / 2;
      if (!depth) continue;
      const count = Math.round(span(a, b) / (plot ? 3.4 : 2.6)),
        reach = plot ? 0.84 : Math.min(0.4, 5 / depth);
      if (count < 2) continue;
      for (let m = 0; m <= count; m++) {
        const f = m / count,
          x = a.x + (b.x - a.x) * f,
          y = a.y + (b.y - a.y) * f;
        line(
          { x, y },
          {
            x: x + (h.x - a.x + (k.x - b.x - (h.x - a.x)) * f) * reach,
            y: y + (h.y - a.y + (k.y - b.y - (h.y - a.y)) * f) * reach,
          },
          0,
          hex(plot ? "#b4d29a" : "#b9cadb"),
          BAY,
          size,
        );
      }
    }
  }
}
// The broken line down the middle of a wide street.
function markLanes(model: Model, line: Line) {
  const dash = 0.14 * model.lot;
  for (const { path } of model.lanes) {
    // How far along the street the next dash begins.
    let next = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i],
        b = path[i + 1],
        long = Math.hypot(b.x - a.x, b.y - a.y),
        on = (t: number) => ({
          x: a.x + ((b.x - a.x) * t) / long,
          y: a.y + ((b.y - a.y) * t) / long,
        });
      for (; next < long; next += 2.5 * dash)
        line(
          on(next),
          on(Math.min(long, next + dash)),
          0.018 * model.lot,
          hex("#7d828a"),
          MAPPED,
        );
      next -= long;
    }
  }
}
// Places on a channel where the light catches the water: one for about every
// eleven units of its bank, at random between the bank and the middle.
function scatterGlints(r: Pick<Region, "bank" | "poly" | "open">, point: Mark) {
  const { bank, poly } = r;
  let k = 0;
  for (const [i, a] of bank.entries()) {
    // Toward the sea there is land outside the bank.
    if (r.open?.[i]) continue;
    const j = (i + 1) % bank.length,
      b = bank[j];
    const count = Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / 11);
    for (let m = 0; m < count; m++, k++) {
      // A number that is as good as random and the same every time.
      const roll = Math.abs(Math.sin(k * 12.9898 + i * 78.233) * 43758.5453);
      const u = (m + (roll % 1)) / count,
        t = 0.66 + 0.32 * ((roll * 7.13) % 1);
      const x = a.x * (1 - u) + b.x * u,
        y = a.y * (1 - u) + b.y * u;
      point(
        x + (poly[i].x * (1 - u) + poly[j].x * u - x) * t,
        y + (poly[i].y * (1 - u) + poly[j].y * u - y) * t,
        0,
        (roll * 3.7) % 6.2832,
        GLINT,
      );
    }
  }
}

// The lists that everything but the buildings is written in, and how each kind
// of thing is put into them.
function lists() {
  const ground = rows(6, "ground"),
    tri = indices("corners"),
    lines = rows(8, "lines"),
    trees = rows(4, "trees"),
    points = rows(8, "points");
  function corner(
    x: number,
    y: number,
    ax: number,
    ay: number,
    color: number,
    kind: number,
  ) {
    const i = ground.add(),
      o = i * 6;
    ground.f[o] = x;
    ground.f[o + 1] = y;
    ground.f[o + 2] = ax;
    ground.f[o + 3] = ay;
    ground.u[o + 4] = color;
    ground.u[o + 5] = kind;
    return i;
  }
  function fill(
    poly: Poly,
    color: number,
    kind = FLAT,
    aux: (q: Point) => [number, number] = () => [0, 0],
  ) {
    const at = poly.map((q: Point) => corner(q.x, q.y, ...aux(q), color, kind));
    for (const [a, b, c] of triangulate(poly)) tri.push(at[a], at[b], at[c]);
  }
  function line(
    a: Point,
    b: Point,
    width: number,
    color: number,
    style = FIXED,
    param = 0,
  ) {
    const o = lines.add() * 8;
    lines.f[o] = a.x;
    lines.f[o + 1] = a.y;
    lines.f[o + 2] = b.x;
    lines.f[o + 3] = b.y;
    lines.f[o + 4] = width;
    lines.f[o + 5] = param;
    lines.u[o + 6] = color;
    lines.u[o + 7] = style;
  }
  function stroke(ring: Poly, width: number, color: number, style?: number) {
    for (const [i, a] of ring.entries())
      line(a, ring[(i + 1) % ring.length], width, color, style);
  }
  // `rise` says how high the land is where a tree stands. The last word of a
  // tree holds which of the twelve crowns it has, 16 if it stands by a shore,
  // and above that the height of its ground in quarters.
  function plant(list: Tree[], shore?: boolean, rise?: (t: Tree) => number) {
    for (const [i, t] of list.entries()) {
      const o = trees.add() * 4;
      trees.f[o] = t.x;
      trees.f[o + 1] = t.y;
      trees.f[o + 2] = t.r;
      trees.f[o + 3] =
        (i % 12) +
        (shore ? 16 : 0) +
        (rise && t.at !== undefined ? 32 * Math.round(4 * rise(t)) : 0);
    }
  }
  function point(x: number, y: number, h: number, size: number, kind: number) {
    const o = points.add() * 8;
    points.f[o] = x;
    points.f[o + 1] = y;
    points.f[o + 2] = h;
    points.f[o + 3] = size;
    points.f[o + 4] = 0;
    points.u[o + 5] = 0xffffffff;
    points.u[o + 6] = 0xffffffff;
    points.u[o + 7] = kind;
  }
  return {
    ground,
    tri,
    lines,
    trees,
    points,
    corner,
    fill,
    line,
    stroke,
    plant,
    point,
  };
}

// The stretches of the map that are drawn once from above, for all the land and
// some sea round it (`CityMesh`). `edges` are the lines the land ends at.
function sheets(edges: Poly[]) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const line of edges)
    for (const q of line) {
      left = Math.min(left, q.x);
      top = Math.min(top, q.y);
      right = Math.max(right, q.x);
      bottom = Math.max(bottom, q.y);
    }
  // The chart goes past the reach of the widest shelf, so that it ends in open
  // sea. Its cells are no smaller than three units of the map, and there are no
  // more than 2048 of them either way.
  const sea = 150,
    wide = right - left + 2 * sea,
    high = bottom - top + 2 * sea,
    unit = Math.max(3, wide / 2048, high / 2048),
    chart: Sheet = {
      x: left - sea,
      y: top - sea,
      w: wide,
      h: high,
      cell: unit,
      columns: Math.ceil(wide / unit),
      rows: Math.ceil(high / unit),
    };
  // The skyline is drawn over a closer sheet: how high the city stands
  // round every place (citySky.ts), for the light of the sky that what
  // stands there keeps from it. Where it lies and how large it is go by
  // steps, so that an island that grows a little is drawn over the same
  // sheet as before, and the shade of one city can turn into the shade of
  // the next.
  const margin = 32,
    step = 128,
    x = Math.floor((left - margin) / step) * step,
    y = Math.floor((top - margin) / step) * step,
    w = Math.ceil((right + margin - x) / step) * step,
    h = Math.ceil((bottom + margin - y) / step) * step,
    cell = Math.max(0.5, w / 2048, h / 2048),
    columns = Math.ceil(w / cell / 64) * 64,
    rows = Math.ceil(h / cell / 64) * 64;
  return {
    chart,
    skyline: { x, y, w: columns * cell, h: rows * cell, cell, columns, rows },
  };
}

// Everything that lies flat or stands as a mark: the ground in the order it
// is painted, the lines over it, the trees, the bridges and the lights.
// Each list is cut into the ranges the painter takes one after another.
export function cityMesh(model: Model, shapes: Building[]): CityMesh {
  const steps = cityMeshSteps(model, shapes);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value!;
}

// The same, a part at a time, so that a frame can be drawn between two. The mesh is what the last part returns.
//
// The buildings are `engine`'s to make. They are asked for first, so that
// one that answers later has its answer ready when the rest is made.
// `bare` leaves out what is seen only by someone who has stopped to look,
// the lawns and the kerbs: for a city that gives way to the next at once.
export function* cityMeshSteps(
  model: Model,
  shapes: Building[],
  engine: Engine = here,
  bare = false,
): Steps<CityMesh | undefined> {
  const [folders, files] = model.levels;
  const waterside = byWater(files.points);
  for (const shape of shapes) shape.riverside = waterside.has(shape.p);
  yield;
  let buildings = buildingMesh(shapes, engine);
  // Should this city be given up before it is done, nothing waits for the
  // buildings any more, and a failure there must not count as unhandled.
  (buildings as Promise<Mesh>).catch?.(() => {});
  yield;
  const {
    ground,
    tri,
    lines,
    trees,
    points,
    corner,
    fill,
    line,
    stroke,
    plant,
    point,
  } = lists();
  // How old each district is, worked out once.
  const eras = new Map<Place, number | null>();
  function district(p: Place): number | null {
    if (!p) return null;
    if (!eras.has(p)) eras.set(p, aged(p.children));
    return eras.get(p)!;
  }
  const ranges = {} as CityMesh["ranges"];
  function mark(
    name: Part,
    list: { readonly count: number },
    body: () => void,
  ) {
    const from = list.count;
    body();
    ranges[name] = [from, list.count - from];
  }
  const rivers = (model.regions ?? []).flatMap(({ water, bank, poly, open }) =>
    water ? [{ ...water, bank, poly, open }] : [],
  );

  // The green land as it rises, laid between the places at its foot and at
  // its shore. A corner says how high it is in sixteenths, over its kind,
  // and how the land slopes there.
  const size = model.size ?? 1,
    raised = new Map<object, ReturnType<typeof hills>>();
  function relief(
    strip: object,
    land: ReturnType<typeof hills>,
    closed: boolean,
  ) {
    raised.set(strip, land);
    const { across, count } = land,
      green = hex("#1b2d26"),
      first = ground.count;
    for (let o = 0; o < count * across; o++)
      corner(
        land.x[o],
        land.y[o],
        land.gx[o],
        land.gy[o],
        green,
        LAND + 256 * Math.round(16 * Math.max(0, land.h[o])),
      );
    for (let i = 0; i < count - (closed ? 0 : 1); i++) {
      const a = first + i * across,
        b = first + ((i + 1) % count) * across;
      for (let k = 0; k + 1 < across; k++) {
        tri.push(a + k, a + k + 1, b + k);
        tri.push(a + k + 1, b + k + 1, b + k);
      }
    }
  }
  const rise = (strip: object) => (t: Tree) =>
    raised.get(strip)!.height(t.at!, t.t!);

  // The city is an island, and what lies round it is the same water that
  // runs through it. It is laid down once, as far as anyone can pan, and the
  // land over it.
  const coast = model.coast ?? [];
  // How far each point of the water lies from the land is worked out once over
  // the chart, and every corner of the water knows where on it it is.
  const { chart, skyline } = sheets([
    model.perimeter,
    ...coast.map((c) => c.line),
    ...rivers.map((r) => r.shore),
  ]);
  const charted = (q: Point): [number, number] => [
    (q.x - chart.x) / chart.w,
    (q.y - chart.y) / chart.h,
  ];
  mark("water", tri, () => {
    let reach = 0;
    for (const q of model.perimeter)
      reach = Math.max(reach, Math.abs(q.x), Math.abs(q.y));
    reach *= 60;
    fill(
      [
        { x: -reach, y: -reach },
        { x: reach, y: -reach },
        { x: reach, y: reach },
        { x: -reach, y: reach },
      ],
      hex("#0b2532"),
      WATER,
      charted,
    );
  });
  yield;
  // The shallows themselves are the water's own, drawn from the chart. What
  // is drawn here is the edge of the land: a waterline along a channel, and
  // sand where the land looks out to sea.
  mark("shallows", lines, () => {
    for (const { shore, seaward } of rivers)
      for (const [i, a] of shore.entries())
        if (!seaward[i])
          line(a, shore[(i + 1) % shore.length], 0.85, hex("#55807f"), MAPPED);
    for (const r of rivers)
      layBeach(r.shore, true, size, line, (i) => r.seaward[i]);
    for (const c of coast) layBeach(c.line, c.closed, size, line);
  });
  yield;
  mark("shelf", tri, () => {
    for (const c of coast)
      relief(c, hills(c.foot, c.line, c.closed, size, c.islet), c.closed);
    for (const r of model.regions ?? [])
      if (!r.water) fill(r.poly, hex("#0b1016"));
    for (const r of rivers) {
      relief(r, hills(r.foot, r.shore, true, size), true);
      fill(r.bank, hex("#0b1016"));
    }
  });
  yield;
  mark("banks", lines, () => {
    for (const r of rivers) stroke(r.bank, 1.4, hex("#4b5a54"), MAPPED);
  });
  yield;
  // What needs no streets is made first. The floors of the districts
  // have rows of their own, so the order of the rest is as it was.
  const floors = rows(6, "floors"),
    floorTri = indices("floor corners"),
    spans: CityMesh["floors"]["spans"] = [];
  for (const p of folders.points) {
    const poly = p.tile.poly,
      from = floors.count;
    const at = poly.map((q: Point) => {
      const i = floors.add(),
        o = i * 6;
      floors.f[o] = q.x;
      floors.f[o + 1] = q.y;
      floors.u[o + 5] = FLAT;
      return i;
    });
    for (const [a, b, c] of triangulate(poly))
      floorTri.push(at[a], at[b], at[c]);
    spans.push([p, from, floors.count, weathered("#15181b", district(p))]);
  }
  yield;
  let tallest = 0;
  for (const shape of shapes) tallest = Math.max(tallest, shape.height);
  yield;
  // Everything from here on lies along the streets or between them. A city
  // whose streets are still being found beside the page (streets.ts) is
  // waited for here, with its buildings asked for already; one that was given
  // up meanwhile never has them, and nothing more is made of it.
  if (model.pending) yield model.pending;
  if (!model.streets) return;
  // The blocks: a pavement with a kerb, and the yards inside it. What is
  // left between them is the ground of the districts, and that is the
  // streets.
  const lawns: Lawn[] = [];
  for (const [i, shape] of bare ? [] : shapes.entries()) {
    const lawn = lawnOf(shape.p);
    if (lawn) lawns.push(lawn);
    if (i % 1024 === 1023) yield;
  }
  yield;
  const land = tri.count;
  for (const { ring, yard, district: p } of model.islands) {
    const age = district(p);
    fill(ring, rgba(...weathered("#363b42", age), 255));
    if (yard) fill(yard, rgba(...weathered("#23272c", age), 255));
  }
  yield;
  const grass = new Map<Place, number>();
  for (const [i, { ring, of }] of lawns.entries()) {
    let tone = grass.get(of);
    if (tone === undefined)
      grass.set(of, (tone = rgba(...weathered("#1d2723", district(of)), 255)));
    fill(ring, tone);
    if (i % 1024 === 1023) yield;
  }
  yield;
  for (const { center: c, plot } of model.parks)
    fill(
      plot.poly.map((q) => ({
        x: c.x + (q.x - c.x) * 0.97,
        y: c.y + (q.y - c.y) * 0.97,
      })),
      hex("#1a2f25"),
    );
  // All of it is one stretch of the ground: the blocks, the lawns on them
  // and the parks.
  ranges.land = [land, tri.count - land];
  yield;
  mark("trees", trees, () => {
    for (const r of rivers) plant(r.trees, true, rise(r));
    for (const c of coast) plant(c.trees, true, rise(c));
    for (const park of model.parks) plant(park.trees);
  });
  yield;
  // What grows on the lots of a village is drawn after the lots, which are
  // laid with the buildings.
  mark("groves", trees, () => {
    plant(shapes.filter((shape) => shape.p.village).flatMap(grown));
    for (const lawn of lawns) plant(lawn.trees);
  });
  yield;
  // The streets lie between the blocks and need no drawing: only the wide
  // ones are marked, with a broken line down the middle. The bridges are
  // made with the streets themselves (`city/src/lights.rs`), as the lamps
  // below are.
  mark("kerbs", lines, () => {
    const stone = hex("#565c63"),
      gravel = hex("#343a40");
    if (bare) return;
    for (const { ring } of model.islands)
      stroke(ring, 0.022 * model.lot, stone, KERB);
    // A lawn of some size has a walk round it.
    for (const { ring, wide } of lawns)
      if (wide > 34) stroke(ring, 0.03 * model.lot, gravel, KERB);
  });
  yield;
  mark("roads", lines, () => markLanes(model, line));
  mark("bridges", lines, () => lines.append(model.drawn.bridges));
  yield;
  mark("bays", lines, () => markLots(shapes, line));
  yield;
  // Lamps stand along the busier roads.
  mark("lamps", points, () => points.append(model.drawn.lamps));
  yield;
  // Points on the water that glint.
  mark("glints", points, () => {
    for (const r of rivers) scatterGlints(r, point);
  });
  yield;
  // The light that falls on the square a landmark stands in.
  mark("floods", points, () => {
    for (const shape of shapes)
      if (shape.p.landmark && shape.height)
        point(
          shape.p.center.x,
          shape.p.center.y,
          0,
          Math.sqrt(shape.p.tile.w * shape.p.tile.h),
          FLOOD,
        );
  });
  yield;
  // Warning lights on the roofs of unstable foundations (beacons.ts). The
  // lamp rests on the roof: at its tip, or in the corner farthest from the
  // camera when a crane has the middle.
  const beacons: CityMesh["beacons"] = [];
  mark("beacons", points, () => {
    for (const shape of shapes) {
      const { p, height, form } = shape;
      if (!p.beacon) continue;
      const poly = p.tile.poly,
        c = p.center;
      let x, y;
      if (p.crane) {
        let far = poly[0];
        for (const q of poly) if (down(q.x, q.y) < down(far.x, far.y)) far = q;
        x = far.x + (c.x - far.x) * 0.25;
        y = far.y + (c.y - far.y) * 0.25;
      } else {
        ({ x, y } = summit(form, poly, c.x, c.y));
      }
      beacons.push([points.count, shape]);
      point(x, y, height, (form.seed % 628) / 100, BEACON);
    }
  });
  yield;
  // Where the streets were found beside the page, their lights were worked
  // out there as well.
  const flow = model.flow ?? (yield* flowSteps(model.streets));
  yield;
  if (typeof (buildings as Promise<Mesh>).then === "function")
    buildings = yield buildings;
  return {
    ground: { vertices: ground.bytes, indices: tri.data },
    lines: lines.bytes,
    trees: trees.bytes,
    points: points.bytes,
    floors: { rows: floors, indices: floorTri.data, spans },
    buildings: buildings as Mesh,
    flow,
    ranges,
    bare,
    tallest,
    beacons,
    perimeter: model.perimeter,
    chart,
    skyline,
  };
}

// The traffic of the idle city. Lights run along every street the way its
// dependencies go, from the file that depends to the file it depends on,
// and the more of them a street carries that way the closer its lights
// follow one another.
//
// Nothing of this is worked out for a frame. Along each run of streets
// (streets.ts) lie places a light may be, one every `grain` units of the
// map, all of them moving on together. Half of the places are of rank 0, a
// quarter of rank 1 and so on, and a place is lit when its rank is high
// enough for what its street carries and for how far the camera stands: the
// GPU decides that for each row here, which is one place on one street in
// one direction (cityShaders.ts). A light that the next street will not
// keep goes out before it gets there.
export const grain = 4;
const level = (count: number) => (count > 0 ? Math.log2(count) : -1);
// How many pixels apart on screen the lights of a street stand that carries
// one dependency that way, and how much closer with every doubling.
export const GAP = 240,
  CLOSER = 0.75;
export function* flowSteps(streets: Street[]): Steps<Uint8Array<ArrayBuffer>> {
  const list = rows(11);
  let seen = 0;
  for (const s of streets) {
    if (++seen % 2048 === 0) yield;
    for (const forth of [true, false]) {
      const count = (forth ? s.forth : s.back) ?? 0;
      if (!count || !(s.length > 0)) continue;
      const from = forth ? s.a : s.b,
        to = forth ? s.b : s.a;
      // Where the street begins on its run, counted the way the lights go.
      const start = s.flip === forth ? s.run + s.length : s.run,
        rising = s.flip !== forth,
        offset = rising ? start : -start;
      // The same way of travel on the streets before and after.
      const carried = (t: Street | null, into: boolean, q: Point) =>
        !t
          ? -1
          : level(((into ? t.b === q : t.a === q) ? t.forth : t.back) ?? 0);
      const here = level(count),
        before = carried(rising ? s.before : s.after, true, from),
        after = carried(rising ? s.after : s.before, false, to);
      // No closer than the lights of this street ever come, however near
      // the camera stands.
      const step =
        grain *
        2 **
          Math.max(
            0,
            Math.min(
              12,
              Math.floor(Math.log2(GAP / (1 + CLOSER * here) / 8 / grain)),
            ),
          );
      for (let j = 0; j < Math.ceil(s.length / step); j++) {
        const o = list.add() * 11;
        list.f[o] = from.x;
        list.f[o + 1] = from.y;
        list.f[o + 2] = to.x;
        list.f[o + 3] = to.y;
        list.f[o + 4] = offset;
        list.f[o + 5] = step;
        list.f[o + 6] = j;
        list.f[o + 7] = here;
        list.f[o + 8] = before;
        list.f[o + 9] = after;
        list.f[o + 10] = s.whole ?? s.length;
      }
    }
  }
  return list.bytes;
}

// Rows for what changes from frame to frame, written anew each time.
export function batch(words: number) {
  const list = rows(words);
  return {
    clear() {
      list.count = 0;
    },
    get count() {
      return list.count;
    },
    get bytes() {
      return list.bytes;
    },
    // A line between two points of the screen, in its own pixels.
    // `more` is the light it gives off beyond its own colour.
    line(
      ax: number,
      ay: number,
      bx: number,
      by: number,
      width: number,
      color: number,
      more = 0,
    ) {
      const o = list.add() * 8;
      list.f[o] = ax;
      list.f[o + 1] = ay;
      list.f[o + 2] = bx;
      list.f[o + 3] = by;
      list.f[o + 4] = width;
      list.f[o + 5] = more;
      list.u[o + 6] = color;
      list.u[o + 7] = SCREEN;
    },
    // A name: where it lies on the page, the piece of the sheet it is cut
    // from, how strongly it shows and how near the camera its roof stands
    // (negative for a name nothing can stand in front of).
    name(
      x: number,
      y: number,
      w: number,
      h: number,
      u: number,
      v: number,
      uw: number,
      vh: number,
      alpha: number,
      near: number,
    ) {
      const o = list.add() * 12;
      list.f[o] = x;
      list.f[o + 1] = y;
      list.f[o + 2] = w;
      list.f[o + 3] = h;
      list.f[o + 4] = u;
      list.f[o + 5] = v;
      list.f[o + 6] = uw;
      list.f[o + 7] = vh;
      list.f[o + 8] = alpha;
      list.f[o + 9] = near;
      list.f[o + 10] = list.f[o + 11] = 0;
    },
    // A light at a point of the screen: a core inside a halo.
    head(
      x: number,
      y: number,
      core: number,
      halo: number,
      inner: number,
      outer: number,
    ) {
      const o = list.add() * 8;
      list.f[o] = x;
      list.f[o + 1] = y;
      list.f[o + 2] = 0;
      list.f[o + 3] = core;
      list.f[o + 4] = halo;
      list.u[o + 5] = inner;
      list.u[o + 6] = outer;
      list.u[o + 7] = HEAD;
    },
  };
}
