// How a piece of ground is divided among those that stand on it: it is cut in
// two again and again, every cut leaves a street, and what no street runs
// through is a block. `split` is the whole of it, and is used for the land
// between districts, for the blocks of a district and for the lots of a block.
// What stands there and what is made of its ground is for mapLayout.ts to say.

import type { Block, Place, Point, Poly } from "./types.ts";
import {
  type Axes,
  area,
  bearing,
  frame,
  heading,
  partition,
} from "./parcels.ts";
import { stretch } from "./parks.ts";
import { arrival } from "./streets.ts";
import { compare } from "./spatial.ts";

// Anything that is given a part of the ground: a district, a file, a folder of
// folders, a group of files or a park.
export interface Holder {
  id: string;
  mass: number;
  level?: number;
  depth?: number;
  green?: boolean;
  built?: number;
  first?: number;
}
// The line down the middle of a wide street, and the street itself, as the
// line of the cut that made it.
export interface Middle {
  a: Point;
  b: Point;
  half: number;
}
export interface Lane {
  nx: number;
  ny: number;
  at: number;
  half: number;
  line?: Middle;
}
// How the ground that is being divided is made into streets and blocks.
export interface Town {
  // How far apart the files would stand were they all of one size.
  lot: number;
  // Ground of this area or less is a block.
  least: number;
  // Ground of this area or less is laid out one way, which is `way` then.
  quarter?: number;
  way?: number;
  village: boolean;
  // The streets round the ground, and the lines down the middle of wide ones.
  cuts: Lane[];
  lines?: Middle[];
  // The block the ground lies in, once it is small enough to be in one, as
  // `enclose` makes it.
  block?: Block;
  enclose(poly: Poly, cuts: Lane[]): Block;
}
// Sets one of the holders down on the ground that is its own. `tight` is how
// much less ground than its lines ask for it was left, and `carried` what was
// not cut off above and is to be set down on this ground as well. The land
// between districts is returned as it was cut.
export type Placing<H> = (
  p: H,
  poly: Poly,
  tight: number,
  town: Town,
  carried: H[],
) => Cut | void;
// What stays the same from the first cut of a piece of ground to the last.
interface Rules<H> {
  place: Placing<H>;
  // The way every cut inside a district runs. The land between districts has
  // none.
  grid?: number;
  // Whether it is the inside of a block, where files stand in the order they
  // came.
  local?: boolean;
  // How much a file builds on for each line, where it is files that are placed.
  floor?: number;
  // Where the cuts of either half are left to be made, the next one last, so
  // that a frame can be drawn between two of them. They are made at once where
  // there is no such list, and then no tree of them is returned.
  later?: (() => void)[];
}
// The ground of the city as it was divided: a district `p`, or a cut with
// what lies on either side of it and the street it leaves, if it leaves one.
export type Cut =
  | { poly: Poly; p: Place }
  | { poly: Poly; p?: undefined; a: Cut; b: Cut; lane?: Lane };

export const sum = (items: { mass: number }[]) =>
  items.reduce((n, p) => n + p.mass, 0);
// How much longer than wide ground has to be for its shape to say which
// way it is cut.
const CLEAR = 1.5;
// A cut between more blocks than this is not turned to suit the ground:
// whether it is turned hangs on a hair too, and there it would carry
// hundreds of files across the district. The cuts below it mend what
// it leaves long.
const WIDE = 64;
// The turns a cut may be given: between districts, and where the ground is
// laid out one way.
const ASKEW = [-0.55, 0.55, Math.PI / 2],
  SQUARE = [Math.PI / 2];
// What a part of a district is given where its lines ask for a sliver:
// ground no thinner than one in `THIN`, and wide enough for its largest
// building to stand no more than `SLIM` times as long as wide. `DENSE` is
// how much less ground than its lines ask for the rest may be left for
// that, and `SPARE` how much of what it needs a part has to have of its
// own to be cut off where it is.
const SLIM = 1.5,
  DENSE = 1.5,
  THIN = 4,
  SPARE = 0.5;
// How much the largest file in `items` builds on, in the measure of its lines.
const largest = (items: Holder[]) =>
  items.reduce((n, p) => Math.max(n, p.built ?? 0), 0);
// How far in from the edge of its plot, as a part of the way to the
// middle, a building has to stand: the street runs along that edge. A
// plot too pointed to hold its building this far in is built on less.
const ROOM = 0.93;
// A city is made of its streets. Every cut that divides its ground takes a
// strip out of it, as wide as the ground it divides is large, until what is
// left is a block: a piece of about `BLOCK` lots, with a kerb all round it
// and no street inside. A street is what lies between two blocks and is
// nowhere drawn as a thing of its own, so it is as wide from one end to
// the other as it is anywhere, it ends at another street, and nothing
// stands in it.
//
// All of it is in the measure of a lot: how far apart the files of the city
// would stand were they all of one size. `WIDTHS` are the ground a cut has
// to divide, in lots, for a street of this half width to run along it.
export const BLOCK = 10,
  // Along the water and round the edge of the city.
  QUAY = 0.2,
  // Everywhere in a village.
  LANE = 0.1;
const WIDTHS = [
    [700, 0.4],
    [150, 0.26],
    [0, 0.15],
  ],
  // No piece between two streets is narrower than this.
  STRIP = 1.7,
  // And none is cut off that has less of that ground of its own.
  FILLED = 0.8,
  // The least corner cut off a large district for a small one, in lots.
  CORNER = 5,
  // The cuts between districts go by steps of this length, in lots, or a
  // district that grows would move every border in the city by a hair.
  STEP = 0.25;
// A number without its last digits, which depend on the order it was worked out
// in: a corner of a district that nothing has moved is found from other corners
// that may have moved along their sides.
const GRAIN = 2 ** 24;
export const even = (n: number) => Math.round(n * GRAIN) / GRAIN;
// The order in which ground is divided among holders.
const ordered = <H extends Holder>(items: H[], local?: boolean) =>
  items.slice().sort(local ? arrival : compare);
// Which of `items`, which are in their order (`ordered`), go to either side of
// the next cut: those before `index`, and the rest. `key` names this part of the
// city from one commit to the next, and `axis` is the way the cut runs, `given`
// where there is one.
//
// Districts and blocks are parted by the first letter their names differ in,
// as in a radix tree. One that comes changes only the branch it falls in,
// while the place of the cut still follows the lines on either side. Inside a
// block the files stand in the order they came, and the first two, four or
// eight stay together on one side, whatever follows them: so a file that comes
// takes its ground beside those that were there and does not go between them.
function parted(items: Holder[], local: boolean, given?: number) {
  if (local || items.length === 1) {
    const index = local
      ? 1 << (31 - Math.clz32(items.length - 1))
      : Math.ceil(items.length / 2);
    return {
      index,
      key: local ? items[0].id + "|" + index : "",
      axis: given ?? heading(items[0].id) * 0.65,
    };
  }
  const a = items[0].id,
    b = items.at(-1)!.id;
  let k = 0;
  while (k < a.length && a[k] === b[k]) k++;
  // Zero is kept for the end of a name.
  const digit = (id: string) => (k < id.length ? id.charCodeAt(k) + 1 : 0);
  const bit = 1 << (31 - Math.clz32(digit(a) ^ digit(b)));
  const boundary = items.findIndex((p) => (digit(p.id) & bit) !== 0),
    key = a.slice(0, k) + "|" + bit;
  return {
    index: boundary > 0 ? boundary : Math.ceil(items.length / 2),
    key,
    axis: given ?? heading(key) * 0.65,
  };
}
// The two parts of a piece of ground and the cut between them: square to
// `axis` where it is `vertical`, and along it where not.
interface Halves {
  parts: [Poly, Poly];
  axis: number;
  vertical: boolean;
}
// A corner of the ground for the smaller part, cut off askew the way that
// leaves it the least long. `share` is how much of the ground the corner is,
// and `first` whether it is the first part.
function cornered(
  poly: Poly,
  axis: number,
  share: number,
  first: boolean,
  step: number,
) {
  let best: Halves | null = null,
    least = Infinity;
  for (const turn of [Math.PI / 4, -Math.PI / 4])
    for (const vertical of [true, false]) {
      const parts = partition(
          poly,
          frame(poly, axis + turn),
          vertical,
          first ? share : 1 - share,
          step,
        ),
        long = stretch(parts[first ? 0 : 1]);
      if (long < least * 0.98) {
        least = long;
        best = { parts, axis: axis + turn, vertical };
      }
    }
  return best;
}
// A cut that would leave a needle is turned, by the one of `turns` that leaves
// the least long parts.
function turned(
  poly: Poly,
  cut: Halves,
  fraction: number,
  turns: number[],
  step: number,
) {
  const quality = ([a, b]: [Poly, Poly]) => Math.max(stretch(a), stretch(b));
  let score = quality(cut.parts),
    best = cut;
  if (score > 5)
    for (const turn of turns) {
      const axis = cut.axis + turn,
        parts = partition(
          poly,
          frame(poly, axis),
          cut.vertical,
          fraction,
          step,
        ),
        candidate = quality(parts);
      if (candidate < score * 0.85) {
        score = candidate;
        best = { ...cut, parts, axis };
      }
    }
  return best;
}
// The street a cut leaves. `lots` is how much ground it divides, by which it
// is wide or narrow.
function laneOf({ parts, axis, vertical }: Halves, lots: number, town: Town) {
  const [first] = parts,
    u = Math.cos(axis),
    v = Math.sin(axis),
    nx = vertical ? u : -v,
    ny = vertical ? v : u,
    at = Math.max(...first.map((p) => p.x * nx + p.y * ny)),
    half =
      town.lot *
      (town.village ? LANE : WIDTHS.find(([least]) => lots >= least)![1]),
    ends = first.filter((p) => Math.abs(p.x * nx + p.y * ny - at) < 1e-6),
    lane: Lane = { nx, ny, at, half };
  // The line down the middle of a wide one, as far as the streets it ends at.
  if (ends.length >= 2 && half >= 0.2 * town.lot) {
    const [p, q] = [ends[0], ends.at(-1)!],
      long = Math.hypot(q.x - p.x, q.y - p.y),
      short = 2.2 * town.lot * QUAY;
    if (long > 4 * short) {
      const on = (t: number) => ({
        x: p.x + ((q.x - p.x) * t) / long,
        y: p.y + ((q.y - p.y) * t) / long,
      });
      lane.line = { a: on(short), b: on(long - short), half };
      town.lines?.push(lane.line);
    }
  }
  return lane;
}
// Holders that are given a piece of ground together, in their order, and what
// they come to. `carried` are others that were not cut off above and are to be
// set down on this ground as well.
interface Share<H> {
  items: H[];
  mass: number;
  carried: H[];
}
// How a piece of ground is parted between two shares: which way the cut runs,
// how much of the ground the lines on the left ask for, and how much of it they
// are given.
interface Division<H> {
  left: Share<H>;
  right: Share<H>;
  axis: number;
  axes: Axes;
  vertical: boolean;
  fair: number;
  fraction: number;
}
// Divides a piece of ground among `items`. They are added up in their order: the
// last digits of a sum hang on it, and a project may list its files in any.
export function split<H extends Holder>(
  rules: Rules<H>,
  items: H[],
  poly: Poly,
  town: Town,
  tight = 1,
) {
  if (!items.length) return;
  const list = ordered(items, rules.local),
    share = { items: list, mass: sum(list), carried: [] };
  return halve(rules, share, poly, town, tight);
}
// Whether the ground of a share is a block, however large it is: that of a
// single file is, and that of a park. What was carried as far as one group of
// files shares its block.
const lone = <H extends Holder>({ items: [p, more], carried }: Share<H>) =>
  !more &&
  (p.level === 1 || p.green || (carried.length > 0 && p.level === 1.5));
// Finds how a piece of ground is parted. Where one side would be left a sliver
// it is not cut off here: the other side is returned then, which has all of the
// ground and carries the first on.
function divided<H extends Holder>(
  { grid, local = false, floor = 0 }: Rules<H>,
  { items, mass, carried }: Share<H>,
  poly: Poly,
  town: Town,
  tight: number,
): Division<H> | Share<H> {
  const { index, key, axis } = parted(items, local, grid ?? town.way),
    axes = frame(poly, axis),
    wide = axes.r - axes.l,
    deep = axes.b - axes.t,
    ratio = wide / deep,
    // Ground that is clearly longer one way is cut across that way. Ground
    // that is nearly square could be cut either way, and which way must not
    // hang on a hair: a line more in a file would turn everything that
    // stands on it by a quarter. There the way is the one this part of the
    // district always has, by what it is called.
    upright = (key: string) =>
      ratio > CLEAR ? true : ratio < 1 / CLEAR ? false : heading(key + "?") > 0,
    // Between two streets a piece has to be wide enough for a block.
    strip = town.block ? 0 : STRIP * town.lot,
    spare = strip ? FILLED : SPARE,
    // How much of this ground a part of it has to be given to be that wide, and
    // for its largest building to stand no longer than `SLIM` times its width.
    least = (across: number, part: H[], more: H[] = []) =>
      Math.min(
        0.5,
        Math.max(
          strip / across,
          (across === wide ? deep : wide) / (THIN * across),
          floor &&
            Math.sqrt((floor * Math.max(largest(part), largest(more))) / SLIM) /
              ROOM /
              across,
        ),
      ),
    extra = sum(carried),
    whole = mass + extra;
  const [before, after] = [items.slice(0, index), items.slice(index)];
  let left: Share<H> = { items: before, mass: sum(before), carried: [] },
    right: Share<H> = { items: after, mass: sum(after), carried: [] },
    // Whether what is carried is set down here.
    down = false,
    vertical = upright(key);
  if (carried.length) {
    // What was carried this far is set down beside what stands here where
    // that is one building, or where there is ground enough for it. It goes on
    // with the smaller of the two parts where not.
    const stand = upright(items[0].id + "|+");
    down =
      items.length === 1 ||
      extra / whole >= spare * least(stand ? wide : deep, carried);
    if (down) {
      left = { items: ordered(carried, local), mass: extra, carried: [] };
      right = { items, mass, carried: [] };
      vertical = stand;
    } else (left.mass <= right.mass ? left : right).carried = carried;
  }
  const fair = (left.mass + (left.carried.length && extra)) / whole;
  let fraction = fair;
  if (grid !== undefined || strip) {
    // Inside a district a file is not left a sliver: a file of a few lines
    // beside thousands would have ground the whole length of theirs and no
    // wider than a path, and a building as thin. Where a cut leaves it
    // less than half the width it needs, it is not cut off here. It is
    // carried on into the other part and set down there beside what is
    // nearer its own size: the strip it is given is then no longer than
    // that, and costs the others that much less.
    const across = vertical ? wide : deep,
      l = least(across, left.items, left.carried),
      r = least(across, right.items, right.carried),
      // One folder of folders takes it in, and one group of files into
      // its block.
      takes = ({ items: [first, more] }: Share<H>) =>
        more !== undefined ||
        first.depth !== undefined ||
        (strip > 0 && first.level === 1.5);
    if (!down) {
      if (fair < spare * l && takes(right))
        return { ...right, carried: [...left.items, ...carried] };
      if (1 - fair < spare * r && takes(left))
        return { ...left, carried: [...right.items, ...carried] };
    }
    // Otherwise it is given the ground its building needs, a yard round a
    // small house, and the other gives it up, but no more than leaves what
    // stands there room to be built: `tight` is how much less ground than
    // its lines ask for this part has been left already, by the cuts above
    // it.
    if (fair < l)
      fraction = Math.max(fair, Math.min(l, 1 - (tight * (1 - fair)) / DENSE));
    else if (1 - fair < r)
      fraction = Math.min(fair, Math.max(1 - r, (tight * fair) / DENSE));
  }
  return { left, right, axis, axes, vertical, fair, fraction };
}
// Cuts a piece of ground in two, and each part again until every holder of the
// share has its own. They are in order already, as any part of an ordered list
// is, and `mass` is known: sorting and adding them up again at every cut would
// take a good part of the time.
function halve<H extends Holder>(
  rules: Rules<H>,
  share: Share<H>,
  poly: Poly,
  town: Town,
  tight: number,
): Cut | void {
  let division: Division<H> | undefined;
  // One turn for each part that is carried on: a call for each would run out of
  // room where hundreds of folders lie one within another.
  while (!division) {
    // Ground small enough is a block.
    if (!town.block) {
      const size = Math.abs(area(poly));
      if (size <= town.least || lone(share)) {
        const block = town.enclose(poly, town.cuts);
        town = { ...town, block };
        poly = block.land;
      }
      // A quarter of the city runs one way, all of its streets along its
      // ground or square to it.
      else if (town.way === undefined && size <= town.quarter!)
        town = { ...town, way: even(bearing(poly)) };
    }
    const { items, carried } = share;
    // What was carried as far as one folder of folders goes on into it. Set
    // down here it would be a strip the whole length of that folder.
    if (items.length === 1 && (!carried.length || items[0].depth !== undefined))
      return rules.place(items[0], poly, tight, town, carried);
    const found = divided(rules, share, poly, town, tight);
    if ("items" in found) share = found;
    else division = found;
  }
  const { left, right, axis, axes, vertical, fair } = division,
    step = rules.grid === undefined ? STEP * town.lot : 0,
    lots = town.block ? 0 : Math.abs(area(poly)) / town.lot ** 2;
  let { fraction } = division,
    cut: Halves | null = null;
  // A small folder beside one large district would have a strip the whole
  // length of it. It has a corner of it instead, cut off askew.
  const small = Math.min(fraction, 1 - fraction),
    due = Math.min(fair, 1 - fair);
  if (small * lots > CORNER && small > 2 * due) {
    const corner = Math.max(due, CORNER / lots),
      first = fraction < 0.5;
    cut = cornered(poly, axis, corner, first, step);
    fraction = first ? corner : 1 - corner;
  }
  if (!cut) {
    const parts = partition(poly, axes, vertical, fraction, step);
    cut = { parts, axis, vertical };
    // Between districts the cut may be turned askew. Inside one it is turned
    // by a quarter or not at all: every cut there runs one of the two ways
    // of the district, so that what it leaves is rectangles.
    if (rules.local || share.items.length <= WIDE) {
      const straight = rules.grid ?? town.way;
      const turns = straight === undefined ? ASKEW : SQUARE;
      cut = turned(poly, cut, fraction, turns, step);
    }
  }
  let lane: Lane | undefined;
  if (!town.block) {
    lane = laneOf(cut, lots, town);
    town = { ...town, cuts: [lane, ...town.cuts] };
  }
  const [first, second] = cut.parts,
    one = () => halve(rules, left, first, town, (tight * fair) / fraction),
    other = () =>
      halve(rules, right, second, town, (tight * (1 - fair)) / (1 - fraction));
  if (rules.later) {
    const node = { poly, lane } as Cut & { p?: undefined };
    rules.later.push(
      () => (node.b = other() as Cut),
      () => (node.a = one() as Cut),
    );
    return node;
  }
  one();
  other();
}
