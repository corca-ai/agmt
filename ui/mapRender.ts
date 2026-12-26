import type {
  Building,
  Camera,
  Color,
  Form,
  Model,
  Place,
  Point,
  Poly,
  Rect,
  View,
} from "./types.ts";
import type { Group } from "./placeNames.ts";
import type { Focus, Paint, Resolve } from "./projectFocus.ts";
import type { Panel } from "./projectCode.ts";
import type { NameSprites } from "./nameSprites.ts";
import type { Item, Room, Written } from "./mapNames.ts";
import type { Shown } from "./streetPicker.ts";
import type { Lane, Lay, Trip, Trips } from "./traffic.ts";
import { chosenColor } from "./projectFocus.ts";
import { colors as changes } from "./review.ts";
import { places, placeStyle, nameOffsets } from "./placeNames.ts";
import { drawCranes } from "./cranes.ts";
import { massing, monumental, summit, covers, footing } from "./massing.ts";
import { roofColor } from "./cityMesh.ts";
import { area } from "./parcels.ts";
import { buildingHeights } from "./buildingHeights.ts";
import { roofline, trace } from "./roofline.ts";
import { streetPicker } from "./streetPicker.ts";
import { CLEAR, nameWriter, placedNames } from "./mapNames.ts";
import { smooth } from "./smooth.ts";
import { best, displayBudget } from "./prominence.ts";
import { cityCamera, facing } from "./cityCamera.ts";
import { plan } from "./traffic.ts";

// The city itself is drawn on the GPU (cityGpu.ts). This is everything
// about it that is worked out for a frame and not painted there: where each
// building stands on screen, what the pointer is over, which routes a
// selection lights, and the names, outlines and cranes, which are drawn
// here over the picture.

// Where a lot lies on the screen before the camera leans over it, and what
// a frame has worked out of what stands there.
export interface Box extends Rect {
  p: Place;
  // How far it has gone over into its page of code.
  fade: number;
  // The frames its place and its corners were worked out in.
  made?: number;
  stamp?: number;
  // How high the building stands in pixels, and whether it is large enough
  // on the screen to be shown in its own form and not as a plain prism.
  rise: number;
  form: Form;
  detailed: boolean;
  // Its middle and its corners as the camera sees them.
  cx: number;
  cy: number;
  points: Poly;
  // Where a crane stands on its roof.
  mast?: Point;
  // How much its name matters in this frame, and the colour a selection
  // gives it.
  score: number;
  color?: Color;
}
type Named = Place | Group;
// What asks for its name on the map: a place by its own box, so that a frame
// leaves no garbage for each of thousands, or a group of districts.
type Label = Pick<Box, "cx" | "cy" | "w" | "fade" | "score" | "color"> & {
  p: Named;
};
// A name that is up or on its way out.
interface Worn {
  // How far it has come in, from none to one.
  v: number;
  on: boolean;
  // How it was last written: on the roof, at the corner of the lot, or both
  // while one gives way to the other.
  items: Item[];
  // Where the middle of what it names was then.
  ax: number;
  ay: number;
  color?: Color;
  // Which of the places round the middle it has (`nameOffsets`).
  slot?: number;
  // Nothing for a group of districts, whose box is made anew every frame.
  box: Box | null;
}
// The names of a city, for the one that takes its place: those that are up,
// what they are painted with, and where the districts and the groups of them
// lay. Each place goes by what `called` says of it.
interface Kept {
  up: [string, Pick<Worn, "v" | "slot" | "color">][];
  sprite: NameSprites;
  spots: [string, Point][];
}
// How a building is lit.
interface Light {
  color: Color;
  alpha: number;
  // Whether it is the chosen one, which is lit as nothing else is.
  chosen?: boolean;
}
// Everything a frame of the city is drawn from.
export interface Scene {
  view: View;
  cam: Camera;
  // The width of the map in points.
  w: number;
  // How far the view has come from the whole city to its single files, and
  // how much of the code there is in place of the city.
  detail: number;
  symbols: number;
  // How much is left of what the selection does not touch.
  dim: number;
  lit: Map<Place, Light>;
  // Whether they are lit by the marks of a commit alone.
  marked: boolean;
  // How far the floor of a district has gone out for a file opened there.
  fades: Map<Place, number>;
  routes: [lanes: Lane[], opacity: number, place: Lay][];
  trips: Trip[];
  // How strongly the traffic of the idle city shows.
  idle: number;
  // How far the buildings have come to their heights.
  grow: number;
  names: Written;
}
// What is lit and gets an edge drawn round it, and how strongly.
interface Outline {
  p: Place;
  box: Box;
  color: Color;
  shine: number;
}
// What the names of a frame are placed by.
interface Look {
  w: number;
  h: number;
  z: number;
  detail: number;
  symbols: number;
  focus: Focus;
  // How many names there is room for.
  limit: number;
  moving: boolean;
  elapsed: number;
  // How strongly a name shows that the selection does not reach.
  hush: number;
}
// What draws the city (cityGpu.ts).
interface Painter {
  frame(scene: Scene): void;
  draw(time: number): void;
  stand(
    was: number[],
    tall: number[],
    left?: number,
    from?: ArrayLike<number> | null,
  ): void;
  readonly names: boolean;
  readonly fading: boolean;
}
// The routes of a selection, and what they were worked out for.
interface Planned {
  scale: number;
  bearing: number;
  hover: Place | null | undefined;
  limit: number;
  found: Trips;
}

// How much is left of the rest of the city while something is chosen, and in
// a review of the files it is not about.
const DIM = 0.58,
  REVIEWED = 0.5;
// How strongly a building is lit for what a commit did to its file, and for
// being found by a search.
const MARKED = 0.5,
  FOUND = 0.9;
// A name fainter than this is not written.
const FAINT = 0.05;
// What the height of a building stands for: the files that depend on it, a
// floor more for every doubling.
export const fanIn = (p: Place) => Math.log2(1 + p.incoming.length);
// Dimensions are in map units. Zoom scales the footprint and the roof together.
const STOREY = 2.6;
function stature(p: Place, floors: number) {
  // Height follows the number of files and never falls as it grows. The two ends
  // are pulled apart: files with a handful of floors stay low, the highest
  // rise further and may stand taller on their lot.
  const high = smooth((floors - 2) / 5);
  const low = smooth(floors / 3);
  // A house is a house: its height is a part of its own width, a low
  // roof over one floor where the measure is small and taller than wide
  // only where it is large enough to make a tower of it. A file is a
  // house only if the files that are not have more depending on them, so
  // houses stand below the city's buildings as their numbers do.
  if (p.village)
    return floors ? footing(p) * (0.36 + 0.2 * low + 0.78 * high) : 0;
  // A file is a building, however little is measured of it: one storey,
  // lower than anything the measure raises, where it measures nothing.
  if (!floors)
    return p.absent ? 0 : Math.min(STOREY, 0.28 * Math.sqrt(area(p.tile.poly)));
  return (
    (0.62 + 0.38 * low) *
    (1 + 1.5 * high) *
    Math.min(floors * 9.5, Math.sqrt(area(p.tile.poly)) * (2.2 + 1 * high))
  );
}
function buildingShape(p: Place): Building {
  const height = stature(p, fanIn(p));
  return {
    p,
    height,
    form: massing(p, height),
  };
}

// Every frame of every renderer has its own number: what was worked out for
// a point in one frame is not taken for that of another, of this map or the
// one before.
let stamp = 0;
// Whether a place is large enough on the screen to be named for itself.
const roomy = (width: number, height: number) => width >= 18 && height >= 9;
// What a file is to a frame, as bits of one number.
const ABSENT = 1,
  CRANE = 2,
  // A review is about it.
  CHANGED = 4,
  // It stands on a page of code of its own in this frame.
  PAGED = 8,
  // A selection or a mark lights it in this frame.
  LIT = 16;

// The buildings of a city, one to a file and in an order that never changes.
// Its mesh can be made from them before there is a canvas to draw on.
export function buildingsOf(model: Model): Building[] {
  const files = model.levels[1].points;
  // Each landmark is told which monument it is before any building is made.
  monumental(files.map((p) => ({ p, height: stature(p, fanIn(p)) })));
  return files.map(buildingShape);
}

export function tileRenderer(
  ctx: CanvasRenderingContext2D,
  model: Model,
  shapes = buildingsOf(model),
) {
  const [folders, files] = model.levels;
  let gpu: Painter | null = null,
    scene: Scene | null = null;
  const streetAt = streetPicker(model);
  let shown: Shown | undefined;
  const { regions, districts } = places(folders.points);
  // Anchor district names once in map space, away from nearby crane masts.
  for (const [p, d] of districts) {
    if (!d.standalone) continue;
    const span = Math.sqrt(d.size);
    const close = model.cranes.some(
      (q: Place) =>
        Math.hypot(q.center.x - p.center.x, q.center.y - p.center.y) <
        Math.min(125, span * 0.12),
    );
    if (close) d.lift = span * 0.09;
  }
  const count = shapes.length,
    // The place of a file among them.
    slots = new Map(shapes.map(({ p }, k: number) => [p, k]));
  // Most of a large city is out of sight or too small for a name, and a
  // frame asks of such a place only where it lies. That is kept in plain
  // rows, one number to a place, and a box of its own is worked out only
  // when something is drawn, named or pointed at there.
  const rows = (list: Place[]) => {
    const row = (of: (tile: Place["tile"]) => number) =>
      Float64Array.from(list, (p) => of(p.tile));
    return {
      left0: row((t) => t.x),
      top0: row((t) => t.y),
      wide: row((t) => t.w),
      deep: row((t) => t.h),
    };
  };
  const { left0, top0, wide, deep } = rows(shapes.map(({ p }) => p)),
    ground = rows(folders.points),
    // Whether a group of districts already says the name of a district.
    named = folders.points.map((p) => districts.get(p)!.sameName),
    traits = new Uint8Array(
      shapes.map(
        ({ p }) =>
          (p.absent ? ABSENT : 0) |
          (p.crane ? CRANE : 0) |
          (model.reviewed && p.diff ? CHANGED : 0),
      ),
    ),
    // The buildings back to front, and where in that order each stands.
    ordered = new Uint32Array(count),
    order = new Uint32Array(count),
    // Those the pointer may find in the last frame, back to front, and
    // those tall enough on screen to stand in front of a name.
    pointed = new Uint32Array(count),
    screening = new Uint32Array(count);
  let pointable = 0,
    raised = 0;
  let arranged: number | undefined;
  const keys = new Float64Array(count),
    sorted = new Float64Array(count);
  // Puts the buildings in order from back to front as the camera sees them.
  function arrange() {
    if (arranged === facing()) return;
    arranged = facing();
    const c = cityCamera(1, 0, 0);
    let low = Infinity,
      high = -Infinity;
    for (let k = 0; k < count; k++) {
      const { center } = shapes[k].p,
        key = c.b * center.x + c.d * center.y;
      keys[k] = key;
      if (key < low) low = key;
      if (key > high) high = key;
    }
    // How far back a building stands and which one it is, as one whole
    // number, so that the row can be sorted without a function to compare
    // two of them: a city that is turned is put in order again for every
    // frame.
    const places = 2 ** Math.ceil(Math.log2(count + 1)),
      steps = (2 ** 52 / places - 1) / (high - low || 1);
    for (let k = 0; k < count; k++)
      sorted[k] = Math.floor((keys[k] - low) * steps) * places + k;
    sorted.sort();
    for (let i = 0; i < count; i++) {
      const k = sorted[i] % places;
      ordered[i] = k;
      order[k] = i;
    }
  }
  arrange();
  const heights = buildingHeights(shapes),
    { tall, drifts } = heights;
  // The buildings come to other heights as they stand, each in the form
  // it has: `floors` says how many floors a file has now. Nothing is made
  // again, so this is done as often as a hand moves along the commits.
  function stand(floors: (p: Place) => number, atOnce?: boolean, ms?: number) {
    const to = shapes.map(({ p }) => stature(p, floors(p))),
      set = heights.stand(to, atOnce, ms);
    if (set) gpu?.stand(set.was, to, set.left);
  }
  // The names that are up, by what they name, for the city that takes
  // the place of this one: a name that is up there too stays up.
  const called = (p: Named) =>
    p.id === undefined ? undefined : (p.level ?? "region") + "\0" + p.id;
  function namesUp() {
    const up: Kept["up"] = [];
    for (const [p, state] of worn)
      if (state.on && called(p) !== undefined)
        up.push([
          called(p)!,
          { v: state.v, slot: state.slot, color: state.color },
        ]);
    // Where the districts and the groups of them lie by now, on their
    // way or not.
    const far = heights.away(),
      spots: Kept["spots"] = [];
    for (const p of [...regions, ...folders.points]) {
      if (called(p) === undefined || !p.center) continue;
      const d = drifts.get(p);
      spots.push([
        called(p)!,
        {
          x: p.center.x + (d ? d.x * far : 0),
          y: p.center.y + (d ? d.y * far : 0),
        },
      ]);
    }
    // With the sheet they are painted on, which the next city goes on
    // painting on.
    return { up, sprite: writer.sprite, spots };
  }
  // `carried` says that the buildings come over from where they stood
  // (`arrive`). Where they do not, because this city is shown at once in
  // the place of one far from it in time, the names do not either: a name
  // travels with what it names and never by itself. The first town shown
  // after the last city would have its names come in from the open sea,
  // from where they lay on an island twenty times as wide.
  function wear(kept: Kept, carried = true) {
    const known = new Map(kept.up),
      spots = new Map(carried ? kept.spots : []);
    writer.sprite = kept.sprite;
    for (const p of [...regions, ...folders.points, ...files.points]) {
      const state = known.get(called(p)!);
      if (state)
        worn.set(p, {
          ...state,
          on: true,
          items: [],
          ax: 0,
          ay: 0,
          box: null,
        });
      const spot = p.center && spots.get(called(p)!);
      if (!spot) continue;
      const x = spot.x - p.center.x,
        y = spot.y - p.center.y;
      if (x || y) drifts.set(p, { x, y });
    }
  }
  // What a commit did, shown on the buildings while nothing is chosen.
  let marks = new Map<Place, Color>(),
    // Whether they are what a search found instead.
    sought = false;
  // The districts the pointer may find in the last frame.
  const hits: Place[] = [],
    singled: number[] = [],
    names: Room[] = [];
  const writer = nameWriter(ctx);
  let craneHits: (Rect & { p: Place })[] = [];
  // What is lit now and what is still fading: highlighted buildings with
  // their last colour, selections whose routes are on the way out, and the
  // names on screen.
  const glow = new Map<Place, Color>(),
    routes = new Map<Place, Focus>(),
    planned = new WeakMap<Focus, Planned>();
  let litNow: Map<Place, Light> | null = null,
    pinnedNow = false;
  let worn = new Map<Named, Worn>(),
    wornZoom: number | undefined,
    fading = false;
  let cam: Camera,
    trips: Trip[] = [];
  // The view of the last frame and the pages that lay open in it.
  const seen = { x: 0, y: 0, z: 1 };
  let pages = new Map<Place, Panel>(),
    travels = new Map<Place, number>();
  function contains(b: Rect, x: number, y: number) {
    return x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h;
  }
  // What is still on its way from where it lay in the city before carries its
  // name and its crane with it: a place on screen that belongs to `p`, as far
  // from where it will be as `p` still is.
  function carried(p: Named, { x, y }: Point): Point {
    const left = heights.away(),
      drift = left ? drifts.get(p) : undefined;
    if (!drift) return { x, y };
    return {
      x: x + (cam.a * drift.x + cam.c * drift.y) * left,
      y: y + (cam.b * drift.x + cam.d * drift.y) * left,
    };
  }
  // Where a lot lies on screen before the camera leans over it.
  function bounds(p: Place): Box {
    const t = p.tile,
      b = (p.screen ??= { p } as Box),
      panel = pages.get(p),
      plane = panel?.column ?? seen;
    b.x = plane.x + t.x * plane.z;
    b.y = plane.y + t.y * plane.z;
    b.w = t.w * plane.z;
    b.h = t.h * plane.z;
    // All paint, hit testing and label placement share this one boundary.
    const card = panel?.box;
    b.fade = travels.get(p) ?? card?.travel ?? 0;
    if (card) {
      b.x += (card.left - b.x) * card.travel;
      b.y += (card.top - b.y) * card.travel;
      b.w += (card.width - b.w) * card.travel;
      b.h += (card.height - b.h) * card.travel;
    }
    return b;
  }
  // The same of a building, with how it stands there. It is worked out
  // when it is first asked for in a frame.
  function boxOf(k: number): Box {
    const shape = shapes[k],
      b = (shape.p.screen ??= { p: shape.p } as Box);
    if (b.made === stamp) return b;
    bounds(shape.p);
    b.made = stamp;
    b.rise = cam.opacity > 0 ? tall[k] * seen.z : 0;
    b.form = shape.form;
    // A setback a few pixels wide or tall is noise: keep the plain prism.
    b.detailed = Math.min(b.w, b.h) >= 8 && b.rise >= 6;
    return b;
  }
  // The corners of a footprint on screen. They are worked out once a frame
  // and only for a building that is drawn, named or pointed at.
  function geometry(b: Box) {
    if (b.stamp === stamp) return;
    b.stamp = stamp;
    const { tile, center } = b.p;
    const sx = b.w / tile.w,
      sy = b.h / tile.h;
    const x = b.x + (center.x - tile.x) * sx,
      y = b.y + (center.y - tile.y) * sy;
    b.cx = cam.a * x + cam.c * y + cam.tx;
    b.cy = cam.b * x + cam.d * y + cam.ty;
    if (!b.points || b.points.length !== tile.poly.length)
      b.points = tile.poly.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < tile.poly.length; i++) {
      const v = tile.poly[i],
        q = b.points[i];
      const x = b.x + (v.x - tile.x) * sx,
        y = b.y + (v.y - tile.y) * sy;
      q.x = cam.a * x + cam.c * y + cam.tx;
      q.y = cam.b * x + cam.d * y + cam.ty;
    }
  }
  // Whether a point may lie on a building, from the rectangle around its
  // footprint alone. Rules most buildings out before their corners are known.
  function near(b: Box, x: number, y: number) {
    return about(b.x, b.y, b.w, b.h, b.rise || 0, x, y);
  }
  function about(
    left: number,
    top: number,
    w: number,
    h: number,
    rise: number,
    x: number,
    y: number,
  ) {
    const cx = cam.a * (left + w / 2) + cam.c * (top + h / 2) + cam.tx;
    if (Math.abs(x - cx) > (Math.abs(cam.a) * w + Math.abs(cam.c) * h) / 2)
      return false;
    const cy = cam.b * (left + w / 2) + cam.d * (top + h / 2) + cam.ty,
      ry = (Math.abs(cam.b) * w + Math.abs(cam.d) * h) / 2;
    return y <= cy + ry && y >= cy - ry - rise;
  }
  // The same of a building, told by its place in the rows.
  function nearby(k: number, x: number, y: number) {
    if (traits[k] & PAGED) return near(boxOf(k), x, y);
    const { z } = seen;
    return about(
      seen.x + left0[k] * z,
      seen.y + top0[k] * z,
      wide[k] * z,
      deep[k] * z,
      cam.opacity > 0 ? tall[k] * z : 0,
      x,
      y,
    );
  }
  // The buildings that may stand in front of a name, filed under each 64 px
  // column of the window they reach. They are filed when the first name of
  // a frame is held against them.
  let columns: number[][] | null = null;
  function filed(w: number) {
    const found = Array.from(
        { length: Math.ceil(w / 64) + 1 },
        (): number[] => [],
      ),
      { z } = seen;
    for (let i = 0; i < raised; i++) {
      const k = screening[i],
        b = traits[k] & PAGED ? boxOf(k) : null,
        x = b ? b.x : seen.x + left0[k] * z,
        y = b ? b.y : seen.y + top0[k] * z,
        width = b ? b.w : wide[k] * z,
        height = b ? b.h : deep[k] * z;
      const cx = cam.a * (x + width / 2) + cam.c * (y + height / 2) + cam.tx,
        rx = (Math.abs(cam.a) * width + Math.abs(cam.c) * height) / 2;
      const last = Math.min(found.length - 1, Math.floor((cx + rx) / 64));
      for (let c = Math.max(0, Math.floor((cx - rx) / 64)); c <= last; c++)
        found[c].push(k);
    }
    return found;
  }
  // Whether the pointer is on a building or on its lot, which is paved, and lit
  // with it, where the building does not fill it.
  function pointsAt(b: Box, x: number, y: number, rise: number) {
    geometry(b);
    const { points, cx, cy } = b;
    return (
      covers(b.detailed ? b.form : null, points, cx, cy, x, y, rise) ||
      covers(null, points, cx, cy, x, y, 0)
    );
  }
  // A building that sinks because its file is gone from the commit shown is
  // drawn until the city of that commit is there, but it is no longer found.
  function hit(x: number, y: number) {
    for (const b of craneHits) if (!b.p.absent && contains(b, x, y)) return b.p;
    for (const b of names)
      if (b.p && !b.p.absent && contains(b, x, y)) return b.p;
    if (!cam) return;
    // A building that stands in front of one a chosen thing has lit is
    // drawn back to a trace, and the lit one is what the pointer finds
    // through it.
    if (pinnedNow && litNow?.size && cam.opacity >= 0.5)
      for (let i = pointable - 1; i >= 0; i--) {
        const k = pointed[i];
        if (!(traits[k] & LIT) || shapes[k].p.absent || !nearby(k, x, y))
          continue;
        const b = boxOf(k);
        if ((litNow.get(b.p)?.alpha ?? 0) <= 0.5) continue;
        if (pointsAt(b, x, y, b.rise)) return b.p;
      }
    for (let i = pointable - 1; i >= 0; i--) {
      const k = pointed[i];
      if (shapes[k].p.absent || !nearby(k, x, y)) continue;
      const b = boxOf(k);
      if (pointsAt(b, x, y, cam.opacity >= 0.5 ? b.rise : 0)) return b.p;
    }
    // Buildings stand in front of the streets, and the streets lie on the
    // districts: a street is tried once, before the first district.
    const street = shown && streetAt(x, y, cam, shown);
    if (street) return street;
    for (let i = hits.length - 1; i >= 0; i--) {
      const b = bounds(hits[i]);
      if (!near(b, x, y)) continue;
      geometry(b);
      if (covers(null, b.points, b.cx, b.cy, x, y, 0)) return b.p;
    }
  }
  // The buildings that are lit in this frame, and whether that is only by the
  // marks of a commit.
  function lightUp(focus: Focus, paint: Paint) {
    // A highlight rises and falls over the transition. A building that has
    // just lost it keeps its colour while the strength runs out.
    if (focus.focus && !focus.via) glow.set(focus.focus, chosenColor);
    for (const [p, color] of focus.near)
      if (p !== focus.focus) glow.set(p, color);
    const lit = new Map<Place, Light>();
    for (const [p, color] of glow) {
      const on = p === focus.focus || focus.near.has(p);
      const alpha = paint("glow", p, null, on ? 1 : 0).alpha;
      if (!on && alpha < 0.02) glow.delete(p);
      // The chosen building is lit as nothing else is.
      else lit.set(p, { color, alpha, chosen: color === chosenColor });
    }
    // The marks of a commit give way to whatever is chosen or pointed at.
    let marked = false;
    if (marks.size) {
      const quiet = !focus.focus && !focus.near.size;
      marked = !lit.size;
      for (const [p, color] of marks) {
        const alpha = paint(
          "mark",
          p,
          null,
          quiet ? (sought ? FOUND : MARKED) : 0,
        ).alpha;
        if (alpha >= 0.02 && !lit.has(p)) lit.set(p, { color, alpha });
      }
    }
    return { lit, marked };
  }
  // Puts away what the frame before had of its own for a building, and notes
  // what this one has.
  function note(
    pageByFile: Map<Place, Panel>,
    lit: Map<Place, Light>,
    focus: Focus,
  ) {
    for (const k of singled) traits[k] &= ~(PAGED | LIT);
    singled.length = 0;
    const single = (p: Place, trait: number) => {
      const k = slots.get(p);
      if (k === undefined) return;
      traits[k] |= trait;
      singled.push(k);
    };
    for (const p of pageByFile.keys()) single(p, PAGED);
    for (const p of lit.keys()) single(p, LIT);
    for (const p of focus.near.keys()) single(p, LIT);
    if (focus.focus) single(focus.focus, LIT);
  }
  // The routes of the selections that show, as lanes on the ground, with the
  // trips along them left in `trips`. `limit` is how many a selection has at
  // the most.
  //
  // Routes and the trips along them are laid out for the nearest of a
  // few steps of zoom and of turn, with the view's corner at the origin,
  // and moved, scaled and turned to the view from there: a pan works
  // nothing out again, and a zoom or a turn only when it passes a step.
  function layRoutes(
    focus: Focus,
    hover: Place | null | undefined,
    view: View,
    paint: Paint,
    limit: number,
  ) {
    const { z } = view;
    const scale = 2 ** (Math.round(Math.log2(z) * 3) / 3),
      bearing = (Math.round(facing() * (12 / Math.PI)) * Math.PI) / 12,
      flat = cityCamera(1, 0, 0, bearing),
      origin = cam.point(view.x, view.y);
    const det = (flat.a * flat.d - flat.b * flat.c) * (scale / z);
    const place = {
      x: origin.x,
      y: origin.y,
      a: (cam.a * flat.d - cam.c * flat.b) / det,
      b: (cam.b * flat.d - cam.d * flat.b) / det,
      c: (cam.c * flat.a - cam.a * flat.c) / det,
      d: (cam.d * flat.a - cam.b * flat.c) / det,
    };
    const laid = (v: Point) => ({
      x: (flat.a * v.x + flat.c * v.y) * scale,
      y: (flat.b * v.x + flat.d * v.y) * scale,
    });
    const entrance = (p: Place) =>
      laid({
        x: p.center.x + p.scale * (p.gate.x - p.center.x),
        y: p.center.y + p.scale * (p.gate.y - p.center.y),
      });
    // Routes of the last selection stay while they fade, under the new ones.
    if (focus.focus) routes.set(focus.focus, focus);
    trips = [];
    const lanes: Scene["routes"] = [];
    for (const [point, shown] of routes) {
      const on = shown === focus;
      const opacity = paint("route", point, null, on ? 1 : 0).alpha;
      if (!on && opacity < 0.02) {
        routes.delete(point);
        continue;
      }
      if (!shown.focus || opacity <= 0 || cam.opacity <= 0) continue;
      // A highlight that is only rising or falling does not work them out
      // again either.
      const related = on ? hover : null;
      let memo = planned.get(shown);
      if (
        !memo ||
        memo.scale !== scale ||
        memo.bearing !== bearing ||
        memo.hover !== related ||
        memo.limit !== limit
      ) {
        // A route is weighed by how large its ends are on screen.
        for (const { a, b } of shown.edges.keys())
          for (const p of [a, b])
            if (slots.has(p)) boxOf(slots.get(p)!);
            else bounds(p);
        const found = plan(shown, related, laid, entrance, limit);
        memo = { scale, bearing, hover: related, limit, found };
        planned.set(shown, memo);
      }
      const found = memo.found;
      for (const trip of found) {
        trip.opacity = opacity;
        trip.place = place;
        trips.push(trip);
      }
      lanes.push([found.lanes, opacity, place]);
    }
    return lanes;
  }
  // The edges of what is lit, over the picture of the city.
  function drawOutlines(
    outlines: Outline[],
    focus: Focus,
    paint: Paint,
    symbols: number,
  ) {
    for (const { p, box: b, color, shine } of outlines) {
      geometry(b);
      const style = paint("tile", p, color);
      ctx.save();
      const alpha = shine * (1 - symbols * 0.75) * (1 - b.fade);
      ctx.strokeStyle = style.color;
      ctx.lineWidth = p === focus.focus ? 1.9 : 1.25;
      ctx.fillStyle = color;
      function outline(y: number, opacity: number) {
        if (!opacity) return;
        if (y) {
          // A raised building is lit whole in its own layer and needs no
          // drawn edge. Only one of a few pixels keeps a hairline, so that
          // it can still be found from far away.
          const small = 1 - smooth((Math.sqrt(b.w * b.h) - 9) / 12);
          if (small <= 0) return;
          ctx.globalAlpha = alpha * opacity * small * 0.8;
          ctx.lineWidth = 1;
          roofline(ctx, b, b.form, y, b.detailed);
          ctx.stroke();
          return;
        }
        ctx.globalAlpha = alpha * opacity;
        trace(ctx, b.points);
        ctx.stroke();
        ctx.globalAlpha *= p.level ? 0.2 : 0.045;
        ctx.fill();
      }
      if (b.rise) outline(b.rise, cam.opacity);
      // A file's lot is lit in the building layer too, so its flat outline
      // belongs to the code view only. Districts have no other mark.
      outline(0, b.rise || p.level ? 1 - cam.opacity : 1);
      ctx.restore();
    }
  }
  // Whether a point of the screen lies on a building that stands in front of
  // that of a file.
  function behind(p: Place, x: number, y: number, w: number) {
    const column = (columns ??= filed(w))[Math.floor(x / 64)];
    if (!column) return false;
    const own = order[slots.get(p)!];
    for (const k of column) {
      if (order[k] <= own || !nearby(k, x, y)) continue;
      const q = boxOf(k);
      geometry(q);
      if (
        covers(q.detailed ? q.form : null, q.points, q.cx, q.cy, x, y, q.rise)
      )
        return true;
    }
    return false;
  }
  // The letters of a name: what it says once it is cut to the room it has, and
  // how that is set. Nothing where too little of it would be left. `bold` is
  // the name of a group or of a district in none, `room` the width of what it
  // names on the screen, and `least` the width it is given however small that
  // is.
  function letters(
    p: Named,
    style: ReturnType<typeof placeStyle> | null,
    bold: boolean,
    room: number,
    least: number,
    detail: number,
    zooming: boolean,
  ) {
    // A district or a group of them is a piece of ground, and its name is
    // set like one on a map: spaced capitals in a quiet blue-grey. A file
    // is a thing standing on that ground and keeps its own spelling,
    // brighter. Capitals are cut to the height the lower case had.
    const ground = !p.level;
    // Half-pixel steps, so that a zoom does not ask for a new sprite of
    // every name on every frame. Between two steps the GPU stretches the
    // piece it has, so the name grows evenly while the camera moves and
    // is its own sharp size again when it rests.
    const exact = ground ? (style?.size ?? 14) * 0.8 : 11 + 1.5 * detail,
      size = Math.round(2 * exact) / 2,
      stretch = gpu?.names && zooming ? exact / size : 1;
    const face = writer.face(size, bold, ground);
    const limit = Math.min(
      225,
      Math.max(least, Math.min(190, room * 1.1 + 20)),
    );
    let name = ground ? p.name?.toUpperCase() : p.name;
    const measured = writer.measure(face, name) * stretch;
    if (measured > limit) {
      if (p.level === undefined) return null;
      const n = Math.floor(((name.length - 1) * limit) / measured);
      if (n < 5) return null;
      name = name.slice(0, n) + "…";
    }
    const width = writer.measure(face, name) * stretch;
    const { font, spacing } = face;
    return { name, font, spacing, size, stretch, width, ground };
  }
  // Places the names of a frame and writes them.
  //
  // Names hold their place. While the camera only pans, a name that is up
  // keeps its slot until its building leaves the view; while it zooms, a
  // newcomer has to outrank it clearly. Either way a name fades and does
  // not pop, over the same time as the highlight it may belong to.
  function drawNames(
    labels: Label[],
    { w, h, z, detail, symbols, focus, limit, moving, elapsed, hush }: Look,
  ) {
    const step = Math.min(1, elapsed / 260);
    const zooming = wornZoom !== undefined && wornZoom !== z;
    wornZoom = z;
    const next = new Map<Named, Worn>(),
      viewport = Math.sqrt(w * h);
    fading = false;
    const { crowded, keep } = placedNames();
    for (const label of best(labels, limit * 3, (entry) =>
      !worn.get(entry.p)?.on
        ? entry.score
        : zooming
          ? entry.score * 1.3
          : entry.score + 1e4,
    )) {
      const { p, color } = label;
      // A group of districts has a middle and no ground of its own.
      const b = p.level === undefined ? null : (label as Box);
      const old = worn.get(p),
        changed = b && model.reviewed ? b.p.diff : undefined;
      // A name that a selection takes up or lets go changes its colour, its
      // strength and sometimes its length. That is a new name: it rises
      // from nothing while the old one fades out in the same place.
      const turned = old?.on && old.color !== color;
      if (turned) {
        worn.delete(p);
        worn.set({} as Named, old);
      }
      const visibility = Math.min(1, (turned ? 0 : (old?.v ?? 0)) + step);
      const district = b && districts.get(b.p),
        bold = !b || !!district?.standalone;
      const style =
        p.level === undefined
          ? placeStyle(p.size, z, viewport, true, p.depth)
          : district
            ? placeStyle(district.size, z, viewport, bold)
            : null;
      const shine =
        (1 - label.fade) *
        // A file's name waits for the zoom at which files are read,
        // unless a selection reaches the file.
        (p.level
          ? color || changed
            ? 1
            : detail
          : (color ? 1 : style!.opacity) * cam.opacity) *
        (1 - 0.5 * symbols) *
        (color || changed ? 1 : hush);
      // Most of what asks for a name far out is too small to show one, and
      // is not worth looking for a place.
      if (shine < FAINT) continue;
      if (b) geometry(b);
      const pos = carried(p, {
        x: label.cx,
        y: label.cy - (district?.lift ?? 0) * z,
      });
      const set = letters(
        p,
        style,
        bold,
        label.w,
        color ? (p === focus.focus ? 225 : 150) : changed ? 130 : 0,
        detail,
        zooming,
      );
      if (!set) continue;
      const { name, font, spacing, size, stretch, width, ground } = set;
      // Keep names attached to their own surface during the fade.
      const top = b ? b.points.reduce((a, c) => (c.y < a.y ? c : a)) : pos;
      const corner = { x: top.x + 4, y: top.y + 11 };
      // False when the place is taken and another one is worth a try.
      function drawName(
        x: number,
        y: number,
        labelOpacity: number,
        guard: boolean,
      ) {
        if (labelOpacity <= 0 || names.length >= limit) return true;
        const half = size * 0.58 + 3;
        const room: Room = {
          p: b && b.p,
          x: x - 5,
          y: y - half,
          w: width + 10,
          h: 2 * half,
          near: color ? CLEAR : 0,
        };
        if (
          // While the camera moves, a name that is up may slide off the
          // edge with its building. At rest every name is whole.
          (!(old?.on && moving) &&
            (x < 4 || x + width > w - 4 || y < half || y > h - half)) ||
          craneHits.some(
            (b) =>
              x < b.x + b.w &&
              x + width > b.x &&
              room.y < b.y + b.h &&
              room.y + room.h > b.y,
          ) ||
          // A name the selection does not reach also keeps clear of the
          // ones it does, so that those stand in a little room of their own.
          crowded(room, !color)
        )
          return false;
        // A name whose middle, or both of whose ends, lie on a building
        // nearer the camera would read as that building's name.
        if (
          guard &&
          (behind(p as Place, x + width / 2, y, w) ||
            (behind(p as Place, x + width * 0.15, y, w) &&
              behind(p as Place, x + width * 0.85, y, w)))
        )
          return false;
        const alpha = shine * labelOpacity;
        if (alpha < FAINT) return true;
        names.push(room);
        keep(room);
        const item: Item = {
          name,
          font,
          spacing,
          size,
          width: width / stretch,
          stretch,
          // How near the camera the building under the name stands, for the
          // GPU to tell what is in front of it. A name on the ground, or
          // one a selection has asked for, is in front of everything.
          near: guard && !color && cam.opacity >= 0.5 ? front : -1,
          line: Math.max(3.5, size * 0.22),
          // In a review the name of a file that is not as it was is
          // written in the colour of what was done to it, unless a
          // selection has its own colour for it.
          fill:
            color ??
            (changed
              ? changes[changed.status]
              : p.level
                ? "#dde6ee"
                : bold
                  ? "#a9bdd1"
                  : "#91a6bb"),
          x,
          y,
          alpha,
          strength: 0,
        };
        let state = next.get(p);
        if (!state) {
          state = {
            v: visibility,
            on: true,
            items: [],
            ax: label.cx,
            ay: label.cy,
            color,
            box: b,
          };
          next.set(p, state);
        }
        state.items.push(item);
        if (visibility < 1) fading = true;
        writer.write(item, alpha * visibility);
        return true;
      }
      const roofWeight = smooth((cam.opacity - 0.25) * 2);
      // Where the first place is taken or hidden, try the next before giving
      // the name up.
      const rise = b?.rise ?? 0,
        roofY = pos.y - rise;
      const lifted = !ground && rise > 0;
      const guard = lifted && raised > 0;
      // The nearest corner of the lot, and the roof over it.
      let front = -1;
      if (guard) {
        for (const q of b!.points) front = Math.max(front, q.y);
        front += rise;
      }
      let slot = -1;
      for (const [k, dy] of nameOffsets(
        size * 1.16 + 4,
        lifted ? top.y - pos.y - size * 0.58 - 4 : null,
        old?.on ? old.slot : 0,
      ))
        if (drawName(pos.x - width / 2, roofY + dy, roofWeight, guard)) {
          slot = k;
          break;
        }
      // The name of a building that is chosen is shown even when hidden.
      if (slot < 0 && color && guard)
        drawName(pos.x - width / 2, roofY, roofWeight, false);
      if (next.has(p)) next.get(p)!.slot = Math.max(0, slot);
      if (b) drawName(corner.x, corner.y, 1 - roofWeight, false);
      if (names.length >= limit) break;
    }
    // Names that lost their slot follow their building while they fade.
    for (const [p, state] of worn) {
      if (next.has(p)) continue;
      const v = state.v - step;
      if (v <= 0) continue;
      // A building keeps its box whether or not it is named in this frame:
      // the small ones a selection named are not, once it has let them go.
      const own = state.box,
        box = own ?? labels.find((label) => label.p === p);
      if (!box) continue;
      if (own) {
        if (own.p.level) boxOf(slots.get(own.p)!);
        else bounds(own.p);
        geometry(own);
      }
      const dx = box.cx - state.ax,
        dy = box.cy - state.ay;
      for (const item of state.items) {
        item.x += dx;
        item.y += dy;
        writer.write(item, item.alpha * v);
      }
      next.set(p, {
        v,
        on: false,
        items: state.items,
        ax: box.cx,
        ay: box.cy,
        box: state.box,
      });
      fading = true;
    }
    writer.paint(!!gpu?.names);
    if (ctx.letterSpacing !== "0px") ctx.letterSpacing = "0px";
    worn = next;
  }
  function draw(
    view: View,
    w: number,
    h: number,
    target: Place | null | undefined,
    resolve: Resolve,
    paint: Paint,
    symbols: number,
    hover: Place | null | undefined,
    pageByFile: Map<Place, Panel>,
    folderTravel: Map<Place, number>,
    moving: boolean,
    elapsed = Infinity,
    pinned = false,
  ) {
    hits.length = names.length = 0;
    stamp++;
    const { z } = view;
    cam = cityCamera(z, w, h);
    arrange();
    const grow = heights.advance(
      elapsed === Infinity ? Infinity : Math.min(elapsed, 100),
    );
    seen.x = view.x;
    seen.y = view.y;
    seen.z = z;
    pages = pageByFile;
    travels = folderTravel;
    const detail = smooth(Math.log2(z / 0.75) / 2.25);
    const at = cam.point(view.x, view.y);
    shown = { ox: at.x, oy: at.y, z, detail };
    const budget = displayBudget(w, h);
    const focus = resolve(target, 1);
    const { lit, marked } = lightUp(focus, paint);
    note(pageByFile, lit, focus);
    litNow = lit;
    pinnedNow = pinned;
    const roofs = new Map<Place, Box>();
    const labels: Label[] = [],
      outlines: Outline[] = [];
    const project = (v: Point) => cam.point(view.x + v.x * z, view.y + v.y * z);
    // Screen bounds of a projected rectangle, allowing for raised roofs.
    function outside(
      x: number,
      y: number,
      width: number,
      height: number,
      rise = 0,
    ) {
      const cx = cam.a * (x + width / 2) + cam.c * (y + height / 2) + cam.tx,
        cy = cam.b * (x + width / 2) + cam.d * (y + height / 2) + cam.ty,
        rx = (Math.abs(cam.a) * width + Math.abs(cam.c) * height) / 2,
        ry = (Math.abs(cam.b) * width + Math.abs(cam.d) * height) / 2;
      return (
        cx + rx < -4 ||
        cx - rx > w + 4 ||
        cy - ry - rise > h + 4 ||
        cy + ry < -4
      );
    }
    const viewport = Math.sqrt(w * h);
    for (const g of regions) {
      const style = placeStyle(g.size, z, viewport, true, g.depth);
      if (style.opacity * cam.opacity < FAINT) continue;
      const pos = project(g.center);
      if (pos.x < 0 || pos.x > w || pos.y < 0 || pos.y > h) continue;
      labels.push({
        p: g,
        cx: pos.x,
        cy: pos.y,
        w: Math.sqrt(g.size) * z,
        fade: 0,
        score: Math.sqrt(g.size) * z * 3 * style.opacity,
      });
    }
    // `k` is the place of `p` among the districts or the files, of which the
    // first are the most depended on.
    function decorate(p: Place, box: Box, k: number) {
      const shine = lit.size ? lit.get(p) : undefined;
      if (shine && box.fade < 1)
        outlines.push({ p, box, color: shine.color, shine: shine.alpha });
      // What a selection reaches is named however small it is on screen.
      const color = p === focus.focus ? chosenColor : focus.near.get(p);
      // What a review is about is named before the rest of the city, and
      // from farther off.
      const changed = model.reviewed && !!p.diff;
      if (
        color
          ? box.w < 2 || box.h < 2
          : changed
            ? box.w < 7 || box.h < 4
            : !roomy(box.w, box.h)
      )
        return;
      const score =
        Math.sqrt(box.w * box.h) *
          (0.4 + (1 - Math.sqrt(k / model.levels[p.level].points.length))) *
          (p.level ? detail : 1 - 0.96 * detail) +
        (changed ? 5e4 + Math.sqrt(box.w * box.h) : 0);
      if (!color && !p.level && named[k]) return;
      // The names of a selection are placed before every other name, the
      // chosen building's first, and the others give way to them.
      if (score > 0 || color) {
        box.score = score + (color ? (p === focus.focus ? 2e5 : 1e5) : 0);
        box.color = color;
        labels.push(box);
      }
    }
    for (let k = 0; k < folders.points.length; k++) {
      const width = ground.wide[k] * z,
        height = ground.deep[k] * z;
      if (
        width < 1 ||
        height < 1 ||
        outside(
          view.x + ground.left0[k] * z,
          view.y + ground.top0[k] * z,
          width,
          height,
        )
      )
        continue;
      const p = folders.points[k];
      if (folderTravel.get(p) === 1) continue;
      hits.push(p);
      if (
        roomy(width, height) ||
        lit.has(p) ||
        focus.near.has(p) ||
        p === focus.focus
      )
        decorate(p, bounds(p), k);
    }
    const lanes = layRoutes(
      focus,
      hover,
      view,
      paint,
      Math.max(6, budget.edges),
    );
    // The idle city keeps its traffic, so the direction of dependency
    // shows before anything is chosen. A selection pushes it back.
    const idle =
      cam.opacity > 0
        ? paint("idle", model, null, focus.focus ? 0.22 : 1).alpha
        : 0;
    ctx.save();
    // What a selection does not touch steps back: its buildings to about
    // seven tenths of their tone and its names to a little over half.
    const dim = paint(
        "dim",
        model,
        null,
        target || (sought && marks.size) ? DIM : model.reviewed ? REVIEWED : 1,
      ).alpha,
      hush = 1 - Math.min(1, (1 - dim) / (1 - DIM)) * 0.45;
    const solid = cam.opacity > 0,
      screens = cam.opacity >= 0.5,
      // How far a lot reaches on screen, across and up, for each of its
      // two sides.
      acrossW = Math.abs(cam.a),
      acrossH = Math.abs(cam.c),
      upW = Math.abs(cam.b),
      upH = Math.abs(cam.d);
    pointable = raised = 0;
    columns = null;
    for (let i = 0; i < count; i++) {
      const k = ordered[i],
        trait = traits[k];
      // A lot whose file is not there at this commit is ground.
      if (trait & ABSENT) continue;
      let b: Box | null = null,
        width = wide[k] * z,
        height = deep[k] * z,
        x = view.x + left0[k] * z,
        y = view.y + top0[k] * z;
      if (trait & PAGED) {
        b = boxOf(k);
        if (b.fade === 1) continue;
        ({ x, y, w: width, h: height } = b);
      }
      if (width * height < 0.65) continue;
      const rise = solid ? tall[k] * z : 0,
        cx = cam.a * (x + width / 2) + cam.c * (y + height / 2) + cam.tx,
        rx = (acrossW * width + acrossH * height) / 2;
      if (cx + rx < -4 || cx - rx > w + 4) continue;
      const cy = cam.b * (x + width / 2) + cam.d * (y + height / 2) + cam.ty,
        ry = (upW * width + upH * height) / 2;
      if (cy - ry - rise > h + 4 || cy + ry < -4) continue;
      // Keep the footprint fixed for picking, street entrances and symbols.
      // Only the elevated shell fades. It never changes height to become a
      // tile: as the city goes, the footprint is left, flat and faint.
      if (cam.opacity < 1) {
        const shape = shapes[k];
        geometry((b ??= boxOf(k)));
        ctx.globalAlpha =
          (1 - b.fade) * (1 - cam.opacity) * (0.3 - 0.13 * symbols);
        ctx.fillStyle = shape.roof ??= roofColor(shape);
        trace(ctx, b.points);
        ctx.fill();
      }
      if (solid) {
        if (rise >= 8 && screens && !(b && b.fade >= 0.5))
          screening[raised++] = k;
        if (trait & CRANE) {
          geometry((b ??= boxOf(k)));
          b.mast = carried(b.p, summit(shapes[k].form, b.points, b.cx, b.cy));
          roofs.set(b.p, b);
        }
      }
      if (width >= 2 && height >= 2) pointed[pointable++] = k;
      // Nothing is said of a building that is not lit, is no part of a
      // review and is too small, or too far off, for a name.
      if (trait & (LIT | CHANGED) || (detail > 0 && roomy(width, height))) {
        b ??= boxOf(k);
        decorate(b.p, b, k);
      }
    }
    scene = {
      view,
      cam,
      w,
      detail,
      symbols,
      dim,
      lit,
      marked,
      fades: folderTravel,
      routes: lanes,
      trips,
      idle,
      grow,
      names: writer.written,
    };
    gpu?.frame(scene);
    drawOutlines(outlines, focus, paint, symbols);
    const candidates = model.cranes
      .filter((p: Place) => roofs.has(p))
      .map((p: Place) => ({ p, b: roofs.get(p)! }));
    if (focus.focus?.crane)
      candidates.sort(
        (a, b) => Number(b.p === focus.focus) - Number(a.p === focus.focus),
      );
    craneHits = drawCranes(ctx, candidates, z, cam.opacity, focus.focus);
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    drawNames(labels, {
      w,
      h,
      z,
      detail,
      symbols,
      focus,
      limit: budget.labels,
      moving,
      elapsed,
      hush,
    });
    ctx.restore();
  }
  return {
    draw,
    hit,
    // The buildings, in the order the GPU is to have them.
    shapes,
    attach(painter: Pick<Painter, "frame" | "draw"> & Partial<Painter>) {
      gpu = painter as Painter;
      // A painter that comes in the middle of a change, as one does that takes
      // the place of a lost one, was given the buildings as high as they were
      // at that moment, and each in its place. They would stay so.
      const way = heights.way;
      if (way) gpu.stand(way.was, way.to, way.left, heights.came);
      if (scene) gpu.frame(scene);
    },
    arrive: heights.arrive,
    stand,
    names: namesUp,
    wear,
    // Where each building is on its way from, and how much of the way
    // it still has to come.
    get coming() {
      return {
        from: heights.came,
        left: heights.away(),
        force: heights.moving(),
      };
    },
    // `found` says that they are what a search found and not what a
    // commit did: they are lit more strongly and the rest steps back.
    mark(next: Map<Place, Color>, found = false) {
      marks = next;
      sought = found;
    },
    // Paint the city as it stands at this moment of the clock.
    paint(time: number) {
      gpu?.draw(time);
    },
    // Whether anything in the city moves by itself.
    get lively() {
      return !!gpu && !!cam && cam.opacity > 0;
    },
    get trips() {
      return trips;
    },
    get animating() {
      return fading || heights.changing || !!gpu?.fading;
    },
  };
}
