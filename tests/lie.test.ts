import test from "node:test";
import assert from "node:assert/strict";
import { lie } from "../ui/lie.ts";
import { area } from "../ui/parcels.ts";
import { distance, near, nearPoint, rectangle } from "./geometry.ts";

test("the land is bent without any place on it gaining or losing ground", () => {
  for (const size of [0.1, 1])
    for (const name of ["one", "two", "three"]) {
      const land = lie(name, size),
        what = `${name} of size ${size}`;
      let moved = 0;
      for (let i = -3; i <= 3; i++)
        for (let j = -3; j <= 3; j++) {
          const flat = rectangle(400 * i * size, 240 * j * size, 90 * size),
            bent = land.ring(flat, 2 * size);
          near(area(bent) / area(flat), 1, 1e-4, what);
          moved = Math.max(moved, distance(bent[0], flat[0]));
        }
      // And it is bent: an island and not a slab.
      assert.ok(moved > 100 * size, `${what} is moved by ${moved}`);
    }
});

test("the lie of the land hangs on the name of the repository alone", () => {
  const at = (name: string, size: number) =>
    lie(name, size).to({ x: 500 * size, y: 200 * size });
  assert.deepEqual(at("one", 1), at("one", 1));
  assert.notDeepEqual(at("one", 1), at("two", 1));
  // A repository that has grown has the same island, only larger.
  const small = at("one", 0.25);
  nearPoint({ x: small.x * 4, y: small.y * 4 }, at("one", 1), 1e-6);
  // The middle stays where it is.
  const middle = { x: 0, y: 0 };
  nearPoint(lie("one", 1).to(middle), middle, 1e-9);
});
