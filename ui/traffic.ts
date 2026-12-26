// The lights that run along the streets for what is selected: `plan` finds the
// ways they take in a view, and `lights` where they are at one moment.
import type { Color, Link, Place, Point, Poly, Street } from "./types.ts";
import type { Focus } from "./projectFocus.ts";
import { inColor, outColor, viaColor } from "./projectFocus.ts";
import { hex } from "./cityMesh.ts";
import { best } from "./prominence.ts";

type Project = (p: Point) => Point;
type Entrance = (p: Place) => Point;
// A straight piece of a trip: where it begins, which way it goes, how long
// it is, and how far along the trip that is.
export interface Section extends Point {
  u: number;
  v: number;
  len: number;
  start: number;
}
// A section that trips share, and how many of them.
export interface Lane extends Section {
  color: Color;
  count: number;
}
// How a trip that was laid out for one view lies in another.
export interface Lay extends Point {
  a: number;
  b: number;
  c: number;
  d: number;
}
export interface Trip {
  sections: Section[];
  length: number;
  color: Color;
  opacity: number;
  weight: number;
  phase?: number;
  // The part of its length that it shows lights on.
  from?: number;
  to?: number;
  place?: Lay;
}
export interface Trips extends Array<Trip> {
  lanes: Lane[];
}
// What the lights are written to.
interface Out {
  head(
    x: number,
    y: number,
    core: number,
    halo: number,
    inner: number,
    outer: number,
  ): void;
  readonly count: number;
}

// Offset each junction once for both adjoining sections. Average normals
// keep acute corners within the lane and collapse to zero on a U-turn.
function lanePath(points: Poly) {
  let nx = 0,
    ny = 0;
  return points.map(({ x, y }, i: number) => {
    const prevX = nx,
      prevY = ny;
    if (i + 1 < points.length) {
      const dx = points[i + 1].x - x,
        dy = points[i + 1].y - y;
      const shift = 0.78 / Math.max(2, Math.hypot(dx, dy));
      nx = -dy * shift;
      ny = dx * shift;
    }
    if (!i || i === points.length - 1) return { x, y };
    return { x: x + (prevX + nx) / 2, y: y + (prevY + ny) / 2 };
  });
}

// The lane from the entrance of `a` along the street route to that of `b`.
function lane(
  edge: Link,
  route: Street[],
  project: Project,
  entrance: Entrance,
) {
  let v: Point = edge.a.gate;
  const points = [entrance(edge.a), project(v)];
  for (const s of route) {
    v = s.a.x === v.x && s.a.y === v.y ? s.b : s.a;
    points.push(project(v));
  }
  points.push(entrance(edge.b));
  return lanePath(points);
}

// The routes of a selection and the lanes they share, without drawing them.
// The result holds for as long as the view and the selection do.
export function plan(
  focus: Focus,
  hover: Place | null | undefined,
  project: Project,
  entrance: Entrance,
  limit: number,
) {
  const chosen = best(focus.edges, limit, ([e]) => {
    const related =
      hover && hover !== focus.focus && (e.a === hover || e.b === hover);
    return (
      (related ? 1e6 : 0) +
      Math.log2(1 + e.weight) *
        Math.min(1, Math.sqrt(e.a.screen.w * e.b.screen.w) / 18) +
      0.001
    );
  });
  const trips = [] as unknown as Trips,
    lanes = new Map<string, Lane>();
  for (const [edge, color] of chosen) {
    const { a, b } = edge;
    const route = edge.route ?? a.outgoing.find((e: Link) => e.b === b)?.route;
    if (!route) continue;
    const path = lane(edge, route, project, entrance);
    // Through a chosen piece of road a route is blue up to it, white on it
    // and amber after. Section `i` of the path runs over `route[i - 2]`.
    const at = focus.via ? route.indexOf(focus.via) : -1,
      tone = (i: number) =>
        at < 0
          ? color
          : i - 2 < at
            ? inColor
            : i - 2 > at
              ? outColor
              : viaColor;
    let length = 0,
      turn: number | undefined;
    const sections: Section[] = [];
    for (let i = 1; i < path.length; i++) {
      const from = path[i - 1],
        to = path[i];
      const dx = to.x - from.x,
        dy = to.y - from.y,
        len = Math.hypot(dx, dy);
      if (!len) continue;
      const part = {
        x: from.x,
        y: from.y,
        u: dx / len,
        v: dy / len,
        len,
        start: length,
      };
      sections.push(part);
      if (i - 2 === at) turn = length + len / 2;
      length += len;
      const shade = tone(i);
      const key = [from.x, from.y, to.x, to.y, shade].join("/");
      const lane = lanes.get(key);
      if (lane) lane.count++;
      else lanes.set(key, { ...part, color: shade, count: 1 });
    }
    if (length <= 1) continue;
    const trip: Trip = {
      sections,
      length,
      color,
      opacity: 1,
      weight: edge.weight,
    };
    if (at < 0) trips.push(trip);
    else {
      // One line of lights in two colours: they turn from blue to amber in
      // the middle of the chosen piece, and keep their step across it.
      const phase: number = trips.length * 23.7;
      turn ??= length;
      trips.push(
        { ...trip, color: inColor, phase, to: turn },
        { ...trip, color: outColor, phase, from: turn },
      );
    }
  }
  trips.lanes = [...lanes.values()];
  return trips;
}

// The lights of a selection at one moment of the clock, handed to `out`
// one by one. A trip says where its sections lie on screen: `place` lays a
// point of them at x + a·px + c·py, y + b·px + d·py.
// `out.head(x, y, core, halo, inner, outer)` takes a point of the screen,
// the radii of the light and of the glow around it, and their two colours.
// A light is a point with a little glow and leaves nothing behind it.
// Returns how many of them lie on the ground; the rest are the same lights
// once more, fainter, to be shown over the buildings so that a trip can be
// followed while a tower stands in front of its street.
export function lights(out: Out, trips: Trip[], time: number) {
  function convoy(strength: number) {
    for (let i = 0; i < trips.length; i++) {
      const { length, sections, weight, color, opacity } = trips[i],
        { x = 0, y = 0, a = 1, b = 0, c = 0, d = 1 } = trips[i].place ?? {},
        from = trips[i].from ?? 0,
        to = trips[i].to ?? Infinity;
      const inner = hex(
          color === inColor ? "#d3eeff" : "#ffedcc",
          opacity * strength,
        ),
        outer = hex(color, opacity * strength * 0.3);
      const spacing =
        length /
        Math.max(
          1,
          Math.round(
            length /
              ((120 + 1.5 * trips.length) / Math.sqrt(Math.min(4, weight))),
          ),
        );
      let j = 0;
      for (
        let t = (time * 0.048 + (trips[i].phase ?? i * 23.7)) % spacing;
        t < length;
        t += spacing
      ) {
        if (t < from || t >= to) continue;
        while (j < sections.length - 1 && sections[j + 1].start <= t) j++;
        const s = sections[j],
          px = s.x + s.u * (t - s.start),
          py = s.y + s.v * (t - s.start);
        out.head(
          x + a * px + c * py,
          y + b * px + d * py,
          1.5,
          4.5,
          inner,
          outer,
        );
      }
    }
  }
  convoy(1);
  const below = out.count;
  convoy(0.5);
  return below;
}
