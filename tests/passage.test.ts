import test from "node:test";
import assert from "node:assert/strict";
import {
  bothColor,
  inColor,
  outColor,
  projectFocus,
} from "../ui/projectFocus.ts";
import { passage } from "../ui/streets.ts";
import type { Link, Model } from "../ui/types.ts";
import { fiveFileCity, same } from "./fixtures.ts";

// The piece of road that the most dependencies share.
const busiest = (model: Model) => model.streets.at(-1)!;

test("a piece of road opens into the dependencies routed over it", () => {
  const model = fiveFileCity(),
    segment = busiest(model),
    road = passage(model, segment);
  const over = model.levels[1].links.filter((e) => e.route!.includes(segment));
  assert.ok(over.length > 1);
  same(road.road!.arcs, over);
  assert.equal(road.mass, segment.load);
  same(passage(model, segment), road);
  // Each side lists a file once, with the number it sends or receives here,
  // the largest first.
  for (const [side, end] of [
    [road.incoming, "a"],
    [road.outgoing, "b"],
  ] as [Link[], "a" | "b"][]) {
    const files = Map.groupBy(over, (link) => link[end].id);
    assert.deepEqual(
      new Map(side.map((arc) => [arc[end].id, arc.weight])),
      new Map([...files].map(([id, links]) => [id, links.length])),
    );
    assert.equal(side.length, files.size);
    const weights = side.map((arc) => arc.weight);
    assert.deepEqual(
      weights,
      weights.toSorted((a, b) => b - a),
    );
  }
  for (const arc of road.incoming) same(arc.b, road);
  for (const arc of road.outgoing) same(arc.a, road);
});

test("what comes into a chosen road is blue and what leaves it is amber", () => {
  const model = fiveFileCity(),
    road = passage(model, busiest(model)),
    focus = projectFocus()(road, 1);
  same(focus.focus, road);
  assert.equal(focus.via, road.road!.street);
  same([...focus.edges.keys()], road.road!.arcs);
  const sources = new Set(road.road!.arcs.map((e: Link) => e.a)),
    targets = new Set(road.road!.arcs.map((e: Link) => e.b));
  for (const [p, color] of focus.near)
    assert.equal(
      color,
      sources.has(p) && targets.has(p)
        ? bothColor
        : sources.has(p)
          ? inColor
          : outColor,
      p.id,
    );
  assert.equal(focus.near.size, sources.union(targets).size);
  // Nothing of a road reaches the symbols inside the files.
  assert.equal(projectFocus()(road, 2).edges.size, 0);
});

test("a road that the next commit has as well opens into the files of that commit", () => {
  const plan = {},
    before = fiveFileCity(plan),
    segment = busiest(before);
  passage(before, segment);
  const after = fiveFileCity(plan);
  assert.ok(after.same);
  assert.equal(busiest(after), segment);
  for (const { a, b } of passage(after, segment).road!.arcs) {
    same(after.files.get(a.id), a);
    same(after.files.get(b.id), b);
  }
});
