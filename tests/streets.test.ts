import test from "node:test";
import assert from "node:assert/strict";

import type { Point, Street } from "../ui/types.ts";
import { fiveFileCity, sixFolderCity } from "./fixtures.ts";
import { outside } from "./geometry.ts";

const coords = (v: Point) => [v.x, v.y];

test("a route runs from gate to gate without a gap and counts once on each street", () => {
  const model = fiveFileCity(),
    loads = new Map<Street, number>();
  for (const link of model.levels[1].links) {
    const what = `${link.a.id} to ${link.b.id}`;
    // A road on the border of a district is one road, for the files along
    // it as much as for what passes between districts.
    if (link.a.parent !== link.b.parent)
      assert.ok(
        link.route!.some((s) => s.major),
        what,
      );
    let at = link.a.gate;
    for (const s of link.route!) {
      assert.ok(s.length > 0, what);
      assert.equal(s.length, Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y));
      if (at.x === s.a.x && at.y === s.a.y) at = s.b;
      else {
        assert.deepEqual(coords(at), coords(s.b), what);
        at = s.a;
      }
      loads.set(s, (loads.get(s) ?? 0) + 1);
    }
    assert.deepEqual(coords(at), coords(link.b.gate), what);
  }
  assert.equal(model.streets.length, loads.size);
  for (const s of model.streets) assert.equal(s.load, loads.get(s));
});

test("no route doubles back, and two files that depend on each other across districts share one road", () => {
  const routes = new Map<string, Street[]>();
  let pairs = 0;
  for (const { a, b, route } of sixFolderCity().levels[1].links) {
    const what = a.id + ">" + b.id;
    // A piece is travelled once: a route has no loop in it, and never goes
    // over a piece and straight back.
    assert.equal(new Set(route).size, route!.length, what);
    if (a.parent === b.parent) continue;
    routes.set(what, route!);
    const back = routes.get(b.id + ">" + a.id);
    if (!back) continue;
    pairs++;
    assert.deepEqual(back.toReversed(), route, what);
  }
  assert.ok(pairs > 10, `${pairs} pairs`);
});

test("streets do not lie over one another", () => {
  const { streets } = sixFolderCity();
  for (const [i, s] of streets.entries()) {
    const ux = (s.b.x - s.a.x) / s.length,
      uy = (s.b.y - s.a.y) / s.length;
    // How far a point lies beside the line of the street, and along it.
    const beside = (p: Point) => (p.x - s.a.x) * uy - (p.y - s.a.y) * ux,
      along = (p: Point) => (p.x - s.a.x) * ux + (p.y - s.a.y) * uy;
    for (const t of streets.slice(i + 1)) {
      if (Math.abs(beside(t.a)) > 1e-6 || Math.abs(beside(t.b)) > 1e-6)
        continue;
      const [from, to] = [along(t.a), along(t.b)].sort((a, b) => a - b),
        shared = Math.min(s.length, to) - Math.max(0, from);
      assert.ok(shared < 1e-6, `${s.index} and ${t.index} share ${shared}`);
    }
  }
});

test("traffic inside a district and traffic between districts meet on one road along the border", () => {
  const within = new Set<Street>(),
    between = new Set<Street>();
  for (const { a, b, route } of sixFolderCity().levels[1].links)
    for (const s of route!)
      if (s.major) (a.parent === b.parent ? within : between).add(s);
  assert.ok(!within.isDisjointFrom(between));
});

test("streets are the ground between the blocks, and no building stands in one", () => {
  const model = sixFolderCity(),
    files = model.levels[1].points;
  // A twentieth of the size of a lot is less than any street is wide.
  const little = 0.05 * model.lot;
  assert.ok(model.islands.length > 1);
  // Two blocks have a street between them wherever they come near.
  for (const a of model.islands)
    for (const b of model.islands)
      if (a !== b)
        for (const v of a.ring)
          assert.ok(outside(b.ring, v) > little, "two blocks touch");
  // The land is bent, so a straight wall may lean a hair over a kerb.
  for (const p of files)
    assert.ok(
      model.islands.some(({ ring }) =>
        p.tile.poly.every((v) => outside(ring, v) < little),
      ),
      p.id,
    );
});
