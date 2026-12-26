import test from "node:test";
import assert from "node:assert/strict";
import {
  inColor,
  outColor,
  projectFocus,
  viaColor,
} from "../ui/projectFocus.ts";
import { passage } from "../ui/streets.ts";
import { plan, type Lay, type Section, type Trip } from "../ui/traffic.ts";
import type { Box } from "../ui/mapRender.ts";
import type { Model, Place, Point } from "../ui/types.ts";
import { fiveFileCity, lightsAfter, same } from "./fixtures.ts";
import { distance, nearPoint } from "./geometry.ts";

const trip = (sections: Section[], place?: Lay): Trip => ({
  sections,
  length: sections.reduce((sum, s) => sum + s.len, 0),
  color: outColor,
  opacity: 1,
  weight: 1,
  place,
});
// Where the one light of a short trip is once it has come this far.
function lightOf(short: Trip, travelled: number) {
  const { heads, ground } = lightsAfter(travelled, [short]);
  // On the ground, and once more to be shown over the buildings.
  assert.equal(ground, 1);
  assert.equal(heads.length, 2);
  assert.deepEqual(heads[0], heads[1]);
  const [x, y] = heads[0];
  return { x, y };
}

test("a vehicle is one light on its own section, at turns and at departure", () => {
  const bent = trip([
    { x: 0, y: 0, u: 1, v: 0, start: 0, len: 5 },
    { x: 5, y: 0, u: 0, v: 1, start: 5, len: 1 },
    { x: 5, y: 1, u: 1, v: 0, start: 6, len: 6 },
  ]);
  nearPoint(lightOf(bent, 1), { x: 1, y: 0 }, 1e-9, "at departure");
  nearPoint(lightOf(bent, 7), { x: 6, y: 1 }, 1e-9, "after both turns");
  nearPoint(lightOf(bent, 11), { x: 10, y: 1 }, 1e-9, "near the end");
});

test("a trip laid out for one view is shown turned and scaled in another", () => {
  const straight = [{ x: 0, y: 0, u: 1, v: 0, start: 0, len: 12 }];
  nearPoint(lightOf(trip(straight), 7), { x: 7, y: 0 }, 1e-9);
  // A quarter turn about a corner at (100, 50), at twice the size.
  const place = { x: 100, y: 50, a: 0, b: 2, c: -2, d: 0 };
  nearPoint(lightOf(trip(straight, place), 7), { x: 100, y: 64 }, 1e-9);
});

// The trips of a selection, on the map itself instead of on a screen.
function tripsOf(model: Model, chosen: Place) {
  for (const p of model.files.values())
    p.screen = { ...p.tile, p } as Partial<Box> as Box;
  return plan(
    projectFocus()(chosen, 1),
    null,
    (v) => v,
    (p) => p.center,
    10,
  );
}
const endOf = (s: Section) => ({ x: s.x + s.len * s.u, y: s.y + s.len * s.v });

test("traffic runs along the streets without a gap, blue toward the chosen file and amber away from it", () => {
  const model = fiveFileCity(),
    file = model.files.get("app/a.ts")!,
    trips = tripsOf(model, file);
  // The files it depends on and is depended on by, one of them both ways.
  assert.deepEqual(trips.map((t) => t.color).sort(), [
    inColor,
    inColor,
    outColor,
    outColor,
  ]);
  for (const trip of trips) {
    for (const [i, section] of trip.sections.entries()) {
      assert.ok(section.len > 0);
      if (i) nearPoint(endOf(trip.sections[i - 1]), section, 1e-8, "a gap");
    }
    const incoming = trip.color === inColor;
    nearPoint(
      incoming ? endOf(trip.sections.at(-1)!) : trip.sections[0],
      file.center,
      1e-6,
      "the end at the chosen file",
    );
    // How far from the chosen file the light nearest to it on the trip is.
    const away = (travelled: number) => {
      const { heads, ground } = lightsAfter(travelled, [trip]),
        [x, y] = heads.slice(0, ground).at(incoming ? -1 : 0)!;
      return distance({ x, y }, file.center);
    };
    if (incoming) {
      // The last light arrives when each has come as far as from one light
      // to the next. They are about 121.5 apart, and evenly.
      const spacing =
        trip.length / Math.max(1, Math.round(trip.length / 121.5));
      assert.ok(away(spacing - 1) < away(spacing - 2), "it comes nearer");
    } else assert.ok(away(2) > away(1), "it goes away");
  }
});

// How far along some sections the point of them nearest to a place is.
function along(sections: Section[], q: Point) {
  let nearest = Infinity,
    where = 0;
  for (const s of sections) {
    const on = (q.x - s.x) * s.u + (q.y - s.y) * s.v,
      t = Math.max(0, Math.min(s.len, on)),
      away = distance(q, { x: s.x + s.u * t, y: s.y + s.v * t });
    if (away < nearest) {
      nearest = away;
      where = s.start + t;
    }
  }
  return where;
}

test("a route through a chosen road turns from blue to amber on it", () => {
  const model = fiveFileCity(),
    // The piece of road that the most dependencies share.
    road = passage(model, model.streets.at(-1)!),
    trips = tripsOf(model, road);
  // The chosen piece is white for every route over it. Routes keep to their
  // own side of the road, so it may be more than one lane.
  const white = trips.lanes.filter((lane) => lane.color === viaColor);
  assert.equal(
    white.reduce((n, lane) => n + lane.count, 0),
    road.road!.arcs.length,
  );
  const shade = (s: Section) =>
    trips.lanes.find(
      (lane) =>
        lane.x === s.x && lane.y === s.y && lane.u === s.u && lane.v === s.v,
    )!.color;
  // Each route is two trips over the same sections, one up to the turn and
  // one from there on.
  assert.ok(road.road!.arcs.length > 0);
  assert.equal(trips.length, 2 * road.road!.arcs.length);
  for (let i = 0; i < trips.length; i += 2) {
    const [before, after] = [trips[i], trips[i + 1]],
      { sections } = before,
      turn = before.to!;
    assert.equal(before.color, inColor);
    assert.equal(after.color, outColor);
    assert.equal(sections, after.sections);
    assert.equal(turn, after.from);
    assert.equal(before.phase, after.phase);
    // The turn is in the middle of the route's white lane, with blue lanes
    // before it and amber ones after.
    const middle = sections.findIndex(
      (s) => Math.abs(s.start + s.len / 2 - turn) < 1e-9,
    );
    assert.ok(middle >= 0, "the turn is in the middle of no section");
    assert.deepEqual(
      sections.map(shade),
      sections.map((_, j) =>
        j < middle ? inColor : j > middle ? outColor : viaColor,
      ),
    );
    // Lights are drawn only on their own side of the turn.
    for (const travelled of [0, 7, 31, 90]) {
      for (const [x, y] of lightsAfter(travelled, [before]).heads)
        assert.ok(along(sections, { x, y }) < turn + 1e-6, "blue after it");
      for (const [x, y] of lightsAfter(travelled, [after]).heads)
        assert.ok(along(sections, { x, y }) > turn - 1e-6, "amber before it");
    }
  }
});

test("where there is no room for every route, those of what is pointed at come first, then those of large files", () => {
  const model = fiveFileCity(),
    file = model.files.get("app/a.ts")!,
    focus = projectFocus()(file, 1),
    others = [...focus.edges.keys()].map((e) => (e.a === file ? e.b : e.a)),
    routes = (hover: Place | null, sizeOf: (p: Place) => number) => {
      for (const p of model.files.values())
        p.screen = { p, w: sizeOf(p) } as Partial<Box> as Box;
      const trips = plan(
          focus,
          hover,
          (v) => v,
          (p) => p.center,
          1,
        ),
        [trip] = trips,
        ends = [trip.sections[0], endOf(trip.sections.at(-1)!)];
      assert.equal(trips.length, 1);
      return others.filter((p) =>
        ends.some((end) => distance(end, p.center) < 1e-6),
      );
    };
  for (const p of new Set(others)) {
    same([...new Set(routes(p, () => 10))], [p], "pointed at");
    same(
      [...new Set(routes(null, (q) => (q === p ? 18 : 1)))],
      [p],
      "the largest",
    );
  }
});
