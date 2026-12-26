import test from "node:test";
import assert from "node:assert/strict";
import { nameOffsets, placeStyle, places } from "../ui/placeNames.ts";
import type { Place } from "../ui/types.ts";
import { rectangle } from "./geometry.ts";

test("a group inside another is named smaller, and with its parent where the name is there twice", () => {
  const folders = ["a", "b"].flatMap((root) =>
    ["public/x", "public/y", "private/x", "private/y"].map(
      (leaf) =>
        ({
          id: `${root}/${leaf}/`,
          center: { x: 1, y: 2 },
          plot: { poly: rectangle(0, 0, 2) },
        }) as Place,
    ),
  );
  const { regions } = places(folders),
    named = (name: string) => regions.find((g) => g.name === name)!;
  // There is a `public` in each of the two, so its name says which.
  const child = named("a/public"),
    parent = named("a");
  assert.equal(child.depth, 1);
  assert.equal(parent.depth, 0);
  assert.deepEqual(child.center, { x: 1, y: 2 });
  const sizeOf = ({ size, depth }: typeof child) =>
    placeStyle(size, 100, 900, true, depth).size;
  assert.ok(sizeOf(parent) > sizeOf(child));
});

test("a region fades into view and gives way to finer labels when it fills the map", () => {
  const alpha = (z: number) => placeStyle(10000, z, 900, true).opacity;
  assert.equal(alpha(0.1), 0);
  assert.ok(alpha(0.8) > 0 && alpha(0.8) < 1, String(alpha(0.8)));
  assert.equal(alpha(2), 1);
  assert.equal(alpha(12), 0);
});

test("a name tries the roof, its far edge, then a line up or down, and keeps the place it has", () => {
  assert.deepEqual(nameOffsets(17, -30), [
    [0, 0],
    [1, -30],
    [2, -17],
    [3, 17],
  ]);
  const order = (crown: number | null, kept?: number) =>
    nameOffsets(17, crown, kept).map(([place]) => place);
  // Ground names and lots have no roof edge to stand above.
  assert.deepEqual(order(null), [0, 2, 3]);
  // The place a name already has comes first; the rest keep their order.
  assert.deepEqual(order(-30, 2), [2, 0, 1, 3]);
  // A place that no longer exists falls back to the usual order.
  assert.deepEqual(order(null, 1), [0, 2, 3]);
});

test("a group is named only where it says more than the districts in it and the city around it", () => {
  const regionsOf = (...folders: [id: string, side: number][]) =>
    places(
      folders.map(
        ([id, side]) =>
          ({
            id,
            center: { x: 0, y: 0 },
            plot: { poly: rectangle(0, 0, side) },
          }) as Place,
      ),
    ).regions.map((g) => g.id);
  // `a` holds two districts, `b` one, and `src` nearly the whole city.
  assert.deepEqual(
    regionsOf(["src/a/x/", 2], ["src/a/y/", 2], ["src/b/z/", 2], ["c/", 1]),
    ["src/a/"],
  );
  // `a/in` is nearly all of `a`, whose name is enough.
  assert.deepEqual(
    regionsOf(["a/in/x/", 3], ["a/in/y/", 3], ["a/z/", 1], ["b/", 4]),
    ["a/"],
  );
});
