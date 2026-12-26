// The shapes buildings are raised in: the lot itself in a city, houses and
// towers with roofs in a village, with a monument for each landmark there. And where
// the parts of such a shape are, for drawing it and for finding what is under the
// pointer.
import type { Building, Form, Place, Point, Poly, Tier } from "./types.ts";
import { area, centroid } from "./parcels.ts";

// How to build a silhouette, given how much of the height its pitch may take.
type Build = (pitch: number) => Tier[];
// How often a silhouette is drawn in each era, how it is built, and how far
// off the middle its upper part stands: so far, or as setbacks do.
type Option = [weights: number[], build: Build, offset?: number | true];
// How a monument is built, how much of its lot it stands on, and how tall on
// its lot a file has to be and may be for it.
type Monument = [
  build: () => Tier[],
  stand: number,
  least: number,
  most: number,
];
// A place on a lot, as a part of the way from the middle to one of its corners.
type Spot = [corner: number, toward: number];
interface Steading {
  part: number;
  places: Spot[][];
  middle: boolean;
}
// The point a tier is scaled about, with the middle of the lot if it is known.
interface Seat extends Point {
  cx?: number;
  cy?: number;
}

// A building's form is a stack of tiers over its parcel. Every tier is the
// footprint scaled about one fixed point, and the highest point keeps the
// height the file was given. In a city there is one tier, the parcel
// itself. In a village, which silhouettes a building may have comes from
// its proportions and from how long the file has lain untouched; which of
// those it has comes from the path, and is its face, not a measure.
const tier = (
  s0: number,
  s1: number,
  lo: number,
  hi: number,
  extra?: Partial<Tier>,
): Tier => ({ s0, s1, lo, hi, ...extra });
const body = (hi: number) => tier(1, 1, 0, hi);
export const plain = [body(1)];

function hash(id: string) {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++)
    h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

// How old-fashioned a building is, from how long its file has lain
// untouched among the others: 0 for the quarter of the files changed last,
// 3 for the quarter left alone longest. Given the age of every file, this
// returns the era of an age. Files of one age are of one era, so the
// quarters are only as even as the history is: a commit that touched a
// third of the files puts that third in one era. Each age stands at the
// middle of the files that share it.
export function eras(ages: (number | null | undefined)[]) {
  const known = ages.filter((age) => age != null).sort((a, b) => a - b),
    middle = new Map<number, number>();
  for (let i = 0, j; i < known.length; i = j) {
    for (j = i; j < known.length && known[j] === known[i]; j++);
    middle.set(known[i], (i + j) / 2 / known.length);
  }
  return (age?: number | null) =>
    middle.has(age!)
      ? Math.min(3, Math.floor(4 * middle.get(age!)!))
      : undefined;
}

// A small codebase is a village, and is built as one: houses under ridges
// and hips in gardens of their own, and what stands tall among them ends in
// a pointed roof. A new house has one fall of roof or none, and an old one
// a ridge. Each silhouette comes with how often it is drawn: first where
// nothing is known of the file's age, then in each era from the newest to
// the oldest.
const cottage = (wall = 0.46, more?: Partial<Tier>) => [
  body(wall),
  tier(1, 0, wall, 1, { ridge: 0.6, ...more }),
];
const village: Record<"towers" | "houses", Option[]> = {
  // What many files depend on stands over the houses, and is what a
  // village has that stands over houses: a church, a mill, a tower.
  towers: [
    // A church: a nave under a ridge and a steeple at one corner of it.
    [
      [18, 8, 14, 24, 28],
      () => [
        body(0.3),
        tier(1, 0, 0.3, 0.5, { ridge: 0.6 }),
        tier(0.36, 0.36, 0, 0.72),
        tier(0.36, 0, 0.72, 1),
      ],
      0.55,
    ],
    // A mill: walls that lean in, under a cap.
    [
      [12, 6, 10, 14, 16],
      () => [tier(1, 0.68, 0, 0.76, { wall: true }), tier(0.8, 0, 0.76, 1)],
    ],
    // A tower under a pointed roof.
    [[14, 10, 14, 18, 18], () => [body(0.72), tier(1, 0, 0.72, 1)]],
    // A belfry: one step, and a point on it.
    [
      [12, 4, 8, 16, 20],
      () => [body(0.58), tier(0.78, 0.78, 0.58, 0.8), tier(0.78, 0, 0.8, 1)],
    ],
    // A tall house under a ridge.
    [[16, 12, 16, 20, 22], () => cottage(0.7)],
    [
      [14, 30, 20, 8, 0],
      (k) => [body(1 - k), tier(1, 1, 1 - k, 1, { shed: true })],
    ],
    [[14, 30, 18, 0, 0], () => [body(0.64), tier(0.72, 0.72, 0.64, 1)], true],
  ],
  houses: [
    [[24, 16, 24, 26, 24], () => cottage()],
    // The same with a chimney through the roof.
    [
      [12, 4, 10, 18, 22],
      () => [
        body(0.42),
        tier(1, 0, 0.42, 0.9, { ridge: 0.6 }),
        tier(0.15, 0.15, 0, 1),
      ],
      0.42,
    ],
    // A barn: low walls under a long, high roof.
    [
      [8, 2, 6, 10, 12],
      () => [body(0.36), tier(1, 0, 0.36, 1, { ridge: 0.8 })],
    ],
    [[12, 6, 10, 16, 16], () => [body(0.5), tier(1, 0, 0.5, 1)]],
    // A house and its wing: one end a floor higher, each under its ridge.
    [
      [10, 6, 10, 14, 14],
      () => [
        body(0.36),
        tier(1, 0, 0.36, 0.6, { ridge: 0.6 }),
        tier(0.58, 0.58, 0, 0.66),
        tier(0.58, 0, 0.66, 1, { ridge: 0.6 }),
      ],
      0.5,
    ],
    // An upper floor that leans out over the street, as old houses do.
    [
      [0, 0, 4, 10, 16],
      () => [
        tier(0.84, 0.84, 0, 0.34),
        tier(1, 1, 0.34, 0.58),
        tier(1, 0, 0.58, 1, { ridge: 0.6 }),
      ],
    ],
    // A wide ground floor and a gabled floor set back on it.
    [
      [8, 4, 8, 10, 12],
      () => [
        body(0.46),
        tier(0.74, 0.74, 0.46, 0.64),
        tier(0.74, 0, 0.64, 1, { ridge: 0.6 }),
      ],
    ],
    // New houses: all roof, one fall of roof, or none.
    [
      [8, 16, 10, 2, 0],
      () => [body(0.12), tier(1, 0, 0.12, 1, { ridge: 0.75 })],
    ],
    [
      [12, 26, 16, 4, 0],
      (k) => [body(1 - k), tier(1, 1, 1 - k, 1, { shed: true })],
    ],
    [[8, 16, 10, 2, 0], () => [body(0.8), tier(0.5, 0.5, 0.8, 1)], true],
    [[6, 12, 8, 2, 0], () => plain],
  ],
};
// A house in a village keeps a garden round it, whatever its age.
const gardens = [0.8, 0.76, 0.78, 0.82, 0.86];

// A landmark is built as nothing else in the city is, so that it is known
// from across the island: each is a monument, and stands in a square of
// its own. There are a dozen kinds, told in an order in which no two that
// follow each other have the same outline: a point, a dome, a head on a
// shaft, steps. Each is told as its tiers, how much of its lot it stands
// on, and how tall on its lot a file may be for it: a hall is not built
// six times as high as it is wide, nor a column half as high.
const dome = (wide: number, lo: number, hi: number) =>
  [
    [1, 0.87, 0, 0.5],
    [0.87, 0.57, 0.5, 0.82],
    [0.57, 0.24, 0.82, 0.97],
    [0.24, 0, 0.97, 1],
  ].map(([s0, s1, from, to]) =>
    tier(wide * s0, wide * s1, lo + (hi - lo) * from, lo + (hi - lo) * to),
  );
// From how many times as tall as its lot is wide a file may be a tower.
const TOWER = 1.25;
const monuments: Monument[] = [
  // A spire: a third of it tower and the rest a point.
  [
    () => [
      body(0.36),
      tier(0.84, 0.84, 0.36, 0.42),
      tier(0.66, 0.66, 0.42, 0.52),
      tier(0.66, 0, 0.52, 1),
    ],
    0.7,
    TOWER,
    Infinity,
  ],
  // A hall under a dome on a drum, and a lantern on the dome.
  [
    () => [
      body(0.36),
      tier(0.66, 0.66, 0.36, 0.52),
      ...dome(0.66, 0.52, 0.86).slice(0, 3),
      tier(0.13, 0.13, 0.85, 0.93),
      tier(0.13, 0, 0.93, 1),
    ],
    0.8,
    0,
    3,
  ],
  // A watchtower: a slim shaft, a room at the head of it wider than the
  // shaft, and a mast on the level roof.
  [
    () => [
      body(0.07),
      tier(0.44, 0.44, 0.07, 0.7),
      tier(0.96, 0.96, 0.7, 0.86),
      tier(0.62, 0.62, 0.86, 0.91),
      tier(0.09, 0.09, 0.91, 1),
    ],
    0.72,
    1.5,
    Infinity,
  ],
  // A stepped pyramid with a temple on it.
  [
    () => [
      tier(1, 0.88, 0, 0.26, { wall: true }),
      tier(0.76, 0.66, 0.26, 0.5, { wall: true }),
      tier(0.54, 0.46, 0.5, 0.72, { wall: true }),
      tier(0.34, 0.28, 0.72, 0.88, { wall: true }),
      tier(0.16, 0.16, 0.88, 1),
    ],
    0.9,
    0,
    3.6,
  ],
  // A pagoda: four floors, each narrower and each under its own eaves.
  [
    () => [
      tier(0.8, 0.8, 0, 0.16),
      tier(1, 0.66, 0.16, 0.26),
      tier(0.66, 0.66, 0.26, 0.4),
      tier(0.84, 0.54, 0.4, 0.49),
      tier(0.54, 0.54, 0.49, 0.61),
      tier(0.7, 0.44, 0.61, 0.69),
      tier(0.44, 0.44, 0.69, 0.79),
      tier(0.58, 0, 0.79, 1),
    ],
    0.78,
    TOWER,
    Infinity,
  ],
  // A rotunda: a round of wall, and all the rest of it dome.
  [
    () => [body(0.46), tier(1.06, 1.06, 0.46, 0.5), ...dome(0.96, 0.5, 1)],
    0.8,
    0,
    2.6,
  ],
  // A clock tower: a shaft, a ledge, a belfry and a cap.
  [
    () => [
      body(0.64),
      tier(1.14, 1.14, 0.64, 0.68),
      tier(0.82, 0.82, 0.68, 0.84),
      tier(0.96, 0, 0.84, 1),
    ],
    0.6,
    TOWER,
    Infinity,
  ],
  // A cathedral: a nave under a ridge and a spire over the crossing.
  [
    () => [
      body(0.36),
      tier(1, 0, 0.36, 0.58, { ridge: 0.6 }),
      tier(0.3, 0.3, 0, 0.66),
      tier(0.3, 0, 0.66, 1),
    ],
    0.82,
    0,
    3,
  ],
  // A domed tower: a shaft, a cornice, a drum and its dome.
  [
    () => [
      body(0.58),
      tier(1.12, 1.12, 0.58, 0.62),
      tier(0.8, 0.8, 0.62, 0.74),
      ...dome(0.8, 0.74, 0.95).slice(0, 3),
      tier(0.12, 0.12, 0.94, 1),
    ],
    0.6,
    1.4,
    Infinity,
  ],
  // An obelisk on a plinth.
  [
    () => [
      body(0.07),
      tier(0.58, 0.36, 0.07, 0.9, { wall: true }),
      tier(0.36, 0, 0.9, 1, { wall: true }),
    ],
    0.82,
    1.6,
    Infinity,
  ],
  // A lighthouse: a tapered shaft, a gallery and a lantern.
  [
    () => [
      tier(1, 0.64, 0, 0.7, { wall: true }),
      tier(0.84, 0.84, 0.7, 0.74),
      tier(0.46, 0.46, 0.74, 0.88),
      tier(0.6, 0, 0.88, 1),
    ],
    0.62,
    TOWER,
    Infinity,
  ],
  // A column: a plinth, a plain shaft, its capital, and what stands on it.
  [
    () => [
      body(0.1),
      tier(0.34, 0.34, 0.1, 0.84),
      tier(0.56, 0.56, 0.84, 0.88),
      tier(0.2, 0.2, 0.88, 1),
    ],
    0.8,
    1.8,
    Infinity,
  ],
];
// How tall a building stands on its lot.
const slenderness = (p: Place, height: number) =>
  height / (p.village ? footing(p) : Math.sqrt(area(p.tile.poly)));
// The monuments a file that tall on its lot may be, by their numbers.
const fitting = (slender: number) =>
  monuments.flatMap(([, , least, most], k) =>
    (least ? slender > least : true) && slender <= most ? [k] : [],
  );
// The landmarks of a city are each a monument of another kind while there
// are kinds left: the first takes the first that fits it, and each after
// it the next that fits and is not taken. `list` is the landmarks with
// the heights they stand at. A landmark that is asked about by itself is
// the one its rank gives it among those that fit.
export function monumental(list: Pick<Building, "p" | "height">[]) {
  const taken = new Set<number>();
  for (const { p, height } of list
    .filter(({ p, height }) => p.landmark && height)
    .sort((a, b) => a.p.landmark! - b.p.landmark!)) {
    const fits = fitting(slenderness(p, height)),
      from = (p.landmark! - 1) % fits.length;
    let kind = fits[from];
    for (let j = 0; j < fits.length; j++) {
      const k = fits[(from + j) % fits.length];
      if (taken.has(k)) continue;
      kind = k;
      break;
    }
    taken.add(kind);
    p.monument = kind;
  }
}

// A lot too large for one house is a homestead: several houses round a
// yard, each the shape of the lot made small and set toward a corner of
// it, a side or the middle. What is told here is where they may stand, as
// parts of the way from the middle of the lot to its corners, and how
// large each is beside the lot. The first place is the middle one, if
// there is one.
//
// A lot whose side is shorter than `lone` has one house, and one of `wide` or
// more has room for a house in the middle too.
const lone = 26,
  wide = 44;
function steading(n: number, side: number): Steading | null {
  if (side < lone || n > 7) return null;
  const corners = (o: number) =>
    Array.from({ length: n }, (_, i): Spot[] => [[i, o]]);
  if (side >= wide && n === 4)
    return {
      part: 0.22,
      places: [
        [],
        ...corners(0.7),
        ...corners(0.35).map(([[i, o]]): Spot[] => [
          [i, o],
          [(i + 1) % n, o],
        ]),
      ],
      middle: true,
    };
  if (side >= wide || n > 4)
    return { part: 0.25, places: [[], ...corners(0.72)], middle: true };
  return n === 3
    ? { part: 0.3, places: corners(0.56), middle: false }
    : { part: 0.36, places: corners(0.62), middle: false };
}
// The side of the house a file's height is measured against: of the house
// alone where the lot has several, and of the lot where it has one
// building.
export function footing(p: Place) {
  const side = Math.sqrt(area(p.tile.poly));
  if (!p.village || p.landmark) return side;
  const plan = steading(p.tile.poly.length, side);
  return plan ? plan.part * side : 0.8 * side;
}
// One house of a homestead: the tiers of a house that fills its lot, made
// `part` as large about the place it stands at and `rise` as high. `side`
// is the corner its own tiers are scaled about and how far toward it, if
// they are not scaled about its middle. Each tier knows which house of
// the lot it is of.
function housed(
  tiers: Tier[],
  place: Spot[],
  part: number,
  rise: number,
  side: Spot | null,
  house: number,
): Tier[] {
  return tiers.map((t) => {
    const k = 1 - part * t.s0,
      at = place.map(([i, w]): Spot => [i, (w * (1 - part)) / k]);
    if (side) at.push([side[0], (part * side[1] * (1 - t.s0)) / k]);
    return {
      ...t,
      s0: t.s0 * part,
      s1: t.s1 * part,
      lo: t.lo * rise,
      hi: t.hi * rise,
      at,
      house,
    };
  });
}

// How far off the middle the upper part of a silhouette stands. A setback stands
// a little off it; what says how far itself is a part that stands at one side of
// the building.
const aside = (offset: number | true) => (offset === true ? 0.3 : offset);

const level = new Map(
  [village.towers, village.houses].map((options): [Option[], Option[]] => [
    options,
    options.filter(([, build]) =>
      build(0.1).every((t) => t.s0 === t.s1 && !t.shed),
    ),
  ]),
);

// The silhouette that `roll` draws of `options`. With `even` it is one that has a
// level roof, for a crane to stand on.
function choose(all: Option[], roll: number, column: number, even: boolean) {
  const options = even ? level.get(all)! : all;
  let total = 0;
  for (const [weights] of options) total += weights[column];
  let at = (roll % 1000) * (total / 1000);
  for (const option of options) {
    at -= option[0][column];
    if (at < 0) return option;
  }
  return options[0];
}

// The houses of a homestead. One is as high as the file's height, and has a level
// roof where a crane is to stand on it. Most of the other places are built on,
// each with a lower house of its own kind, and the rest are left to the yard.
function homestead(
  p: Place,
  height: number,
  { places, part }: Steading,
  seed: number,
  column: number,
) {
  const side = Math.sqrt(area(p.tile.poly)),
    first = (seed >>> 10) % places.length,
    pitch = Math.min(0.3, (0.38 * part * side) / height),
    tiers: Tier[] = [];
  let others = 0;
  for (let k = 0; k < places.length; k++) {
    const roll = hash(p.id + "#" + k),
      main = k === first,
      level = main && !!p.crane;
    if (
      !main &&
      places.length > 5 &&
      roll % 5 === 0 &&
      (others || k < places.length - (first === places.length - 1 ? 2 : 1))
    )
      continue;
    if (!main) others++;
    const [, build, offset] = choose(
        main && height > part * side ? village.towers : village.houses,
        main ? seed : roll,
        column,
        level,
      ),
      // No house is taller than the first, nor much taller than wide.
      rise = main
        ? 1
        : Math.min(
            0.5 + ((roll >>> 12) % 36) / 100,
            (1.1 * part * side) / height,
          );
    tiers.push(
      ...housed(
        build(pitch),
        places[k],
        part,
        rise,
        offset && !level
          ? [(roll >>> 16) % p.tile.poly.length, aside(offset)]
          : null,
        k,
      ),
    );
  }
  return tiers;
}
// How far down the fall of a roof each corner of a lot lies, about its middle
// `c`. The line it falls along is fixed on the ground, so the camera cannot turn
// the roof.
function fall(poly: Poly, c: Point, seed: number) {
  const v = poly[(seed >>> 13) % poly.length],
    along = poly.map(
      (q) => (q.x - c.x) * (v.x - c.x) + (q.y - c.y) * (v.y - c.y),
    ),
    lo = Math.min(...along),
    hi = Math.max(...along);
  return along.map((d) => (hi > lo ? (d - lo) / (hi - lo) : 0));
}
// The ridge runs with the longest side of the lot. It is told as that side and
// how far along it each corner lies from the middle, in lengths of the side: the
// same on the map and on any screen.
function ridge(poly: Poly, c: Point): Form["ridge"] {
  let edge = 0,
    longest = 0;
  for (const [i, a] of poly.entries()) {
    const b = poly[(i + 1) % poly.length],
      d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d > longest) {
      longest = d;
      edge = i;
    }
  }
  const a = poly[edge],
    b = poly[(edge + 1) % poly.length];
  return {
    edge,
    along: poly.map(
      (q) =>
        ((q.x - c.x) * (b.x - a.x) + (q.y - c.y) * (b.y - a.y)) /
        (longest * longest || 1),
    ),
  };
}

export function massing(p: Place, height: number) {
  const poly = p.tile.poly,
    seed = hash(p.id),
    // Where nothing is known of the file's age the forms are of no era.
    column = p.era == null ? 0 : 1 + p.era;
  const form: Form = {
    seed,
    era: p.era,
    tiers: plain,
    anchor: -1,
    offset: 0,
    slope: null,
    ridge: null,
  };
  // A building of a city is its lot raised to its height and nothing
  // else: what tells one from another there is how much ground it has,
  // how high it stands and what it is made of. Only a village has forms.
  if (!height || poly.length < 3 || !p.village) return form;
  const side = Math.sqrt(area(poly)),
    // A house is tall or not beside itself, not beside its garden.
    slender = height / footing(p),
    plan = p.landmark ? null : steading(poly.length, side);
  let part = 1;
  if (p.landmark) {
    // The monument the city gave it (`monumental`), while it is one a
    // file this tall may be.
    const fits = fitting(slender),
      kind =
        p.monument !== undefined && fits.includes(p.monument)
          ? p.monument
          : fits[(p.landmark - 1) % fits.length],
      [build, stand] = monuments[kind];
    form.tiers = build();
    part = stand;
  } else if (plan) form.tiers = homestead(p, height, plan, seed, column);
  else {
    // A house is a tower of some kind once it is taller than wide. A crane
    // stands on the roof at the centroid, so its tower stays level.
    const [, build, offset] = choose(
      slender > 1 ? village.towers : village.houses,
      seed,
      column,
      !!p.crane,
    );
    // Limit the pitch so a tall slab does not end in a blade.
    form.tiers = build(Math.min(0.3, (0.38 * side) / height));
    if (offset && !p.crane) {
      form.anchor = (seed >>> 10) % poly.length;
      form.offset = aside(offset);
    }
    part = gardens[column];
  }
  if (part < 1)
    form.tiers = form.tiers.map((t) => ({
      ...t,
      s0: t.s0 * part,
      s1: t.s1 * part,
    }));
  const c = p.center ?? centroid(poly);
  if (form.tiers.some((t) => t.shed)) form.slope = fall(poly, c, seed);
  if (form.tiers.some((t) => t.ridge)) form.ridge = ridge(poly, c);
  return form;
}

// Where the top of a tier's corner `i` lies, given where its points are
// (on the map or on a screen) and the point `a` every tier is scaled about.
// A tier narrows toward its own middle, which is the middle of the lot
// where it is scaled about that and somewhere else where it is not: `a`
// may say where the middle of the lot is, as `seat` does.
export function crest(form: Form, t: Tier, points: Poly, i: number, a: Seat) {
  // The middle of the tier at its foot.
  let x = a.x,
    y = a.y;
  if (a.cx != null) {
    x += (a.cx - a.x) * t.s0;
    y += (a.cy! - a.y) * t.s0;
  }
  if (!t.ridge) {
    return {
      x: x + (a.x + (points[i].x - a.x) * t.s0 - x) * (t.s1 / t.s0),
      y: y + (a.y + (points[i].y - a.y) * t.s0 - y) * (t.s1 / t.s0),
    };
  }
  const n = points.length,
    from = points[form.ridge!.edge],
    to = points[(form.ridge!.edge + 1) % n],
    k = form.ridge!.along[i] * t.ridge * t.s0;
  return { x: x + (to.x - from.x) * k, y: y + (to.y - from.y) * k };
}

// The point a tier is scaled about, on the map or on a screen, with the
// middle of the lot beside it. Most tiers are scaled about the point the
// form names; a house of a homestead has a point of its own, told as parts
// of the way from the middle to some of the corners.
export function seat(
  form: Form,
  t: Tier,
  points: Poly,
  cx: number,
  cy: number,
) {
  let x = cx,
    y = cy;
  if (t.at) {
    for (const [i, w] of t.at) {
      const v = points[i % points.length];
      x += (v.x - cx) * w;
      y += (v.y - cy) * w;
    }
  } else if (form.anchor >= 0) {
    const v = points[form.anchor % points.length];
    x += (v.x - cx) * form.offset;
    y += (v.y - cy) * form.offset;
  }
  return { x, y, cx, cy };
}
// Where the highest part of a building stands: the middle of the tier
// that reaches its full height.
export function summit(form: Form, points: Poly, cx: number, cy: number) {
  let top = form.tiers[0];
  for (const t of form.tiers) if (t.hi >= top.hi) top = t;
  const a = seat(form, top, points, cx, cy);
  return { x: a.x + (cx - a.x) * top.s0, y: a.y + (cy - a.y) * top.s0 };
}

// Intersect a vertical screen-space ray with the convex footprint.
function inside(points: Poly, x: number, y: number, rise: number) {
  let low = 0,
    high = rise;
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length],
      dx = b.x - a.x;
    const cross = dx * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (dx > 0) low = Math.max(low, -cross / dx);
    else if (dx < 0) high = Math.min(high, -cross / dx);
    else if (cross < 0) return false;
    if (low > high) return false;
  }
  return true;
}

// Whether a point lies in a triangle, whichever way round its corners go.
function within(a: Point, b: Point, c: Point, x: number, y: number) {
  const side = (p: Point, q: Point) =>
    (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x);
  const u = side(a, b),
    v = side(b, c),
    w = side(c, a);
  return (u >= 0 && v >= 0 && w >= 0) || (u <= 0 && v <= 0 && w <= 0);
}
// Whether a point of the screen lies on a tier that narrows or falls to one
// side: on one of its faces, as they are drawn.
function onFaces(
  form: Form,
  t: Tier,
  points: Poly,
  a: Seat,
  x: number,
  y: number,
  rise: number,
) {
  const n = points.length,
    foot = points.map((p) => ({
      x: a.x + (p.x - a.x) * t.s0,
      y: a.y + (p.y - a.y) * t.s0 - t.lo * rise,
    })),
    head = points.map((_, i) => {
      const top = crest(form, t, points, i, a),
        fall = t.shed ? form.slope![i] * (t.hi - t.lo) * 0.92 : 0;
      return { x: top.x, y: top.y - (t.hi - fall) * rise };
    });
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (
      within(foot[i], foot[j], head[j], x, y) ||
      within(foot[i], head[j], head[i], x, y) ||
      (t.s1 && within(head[0], head[i], head[j], x, y))
    )
      return true;
  }
  return false;
}

// A pointer picks the building it is over, not the air beside a setback or a
// sloped roof.
export function covers(
  form: Form | null | undefined,
  points: Poly,
  cx: number,
  cy: number,
  x: number,
  y: number,
  rise: number,
) {
  if (!form || form.tiers === plain || rise <= 0)
    return inside(points, x, y, rise);
  for (const t of form.tiers) {
    const s = t.s0,
      a = seat(form, t, points, cx, cy);
    // The prism around a tier rules most of them out.
    if (
      inside(
        points,
        a.x + (x - a.x) / s,
        a.y + (y - a.y + t.lo * rise) / s,
        ((t.hi - t.lo) * rise) / s,
      ) &&
      ((t.s0 === t.s1 && !t.shed && !t.ridge) ||
        onFaces(form, t, points, a, x, y, rise))
    )
      return true;
  }
  return false;
}
