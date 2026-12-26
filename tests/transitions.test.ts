import test from "node:test";
import assert from "node:assert/strict";
import { projectRenderer } from "../ui/projectRender.ts";
import type { Change, Point } from "../ui/types.ts";
import { canvas, cityOf } from "./fixtures.ts";
import { distance, near } from "./geometry.ts";

type Renderer = ReturnType<typeof projectRenderer>;

// How long a change takes, and a frame of it, in milliseconds.
const CHANGE = 400,
  FRAME = 16;

function city() {
  const renderer = projectRenderer(
    canvas(),
    cityOf({
      files: ["a/one.ts", "a/two.ts", "b/three.ts", "b/four.ts"].map(
        (path, i) => ({ path, keys: [], lines: 40 + 30 * i }),
      ),
    }),
  );
  const frame = () =>
    renderer.render({ x: 400, y: 300, z: 1 }, 800, 600, null, null, FRAME);
  return { renderer, frame };
}
// The buildings come up from the ground, all from ten units away.
const flat = (renderer: Renderer) => renderer.shapes.map(() => 0),
  away = (renderer: Renderer) =>
    new Float32Array(2 * renderer.shapes.length).fill(10);

test("a change that takes over from another goes on at its pace", () => {
  const { renderer, frame } = city();
  frame();
  renderer.arrive(flat(renderer), away(renderer), CHANGE);
  // What is left of the change after a frame, and how much the frame did.
  let left = renderer.coming.left;
  const step = () => {
    frame();
    const done = left - renderer.coming.left;
    left = renderer.coming.left;
    return done;
  };
  const first = 1 - left + step();
  assert.ok(first < 0.02, `from rest it starts with ${first}`);
  let pace = 0;
  for (let i = 0; i < 11; i++) pace = step();
  // Half way, and at its fastest.
  assert.ok(left > 0.4 && left < 0.6, String(left));
  assert.ok(pace > 0.05, String(pace));
  // Other heights are asked for: the buildings do not stop and start
  // again, and they do not jump.
  renderer.stand(() => 3, false, CHANGE);
  near(renderer.coming.left, left, 1e-9, "what is left when it is taken over");
  const after = step();
  assert.ok(after > pace * 0.3 && after < pace * 1.3, `${pace}, then ${after}`);
  // They never go back, and they come to rest where they belong. This is
  // half as many frames again as a whole change takes.
  for (let i = 0; i < 40; i++) assert.ok(step() >= -1e-9, "they go back");
  assert.equal(left, 0);
  assert.equal(renderer.coming.force, 0);
});

test("without motion a change is over in its first frame", () => {
  const { renderer } = city(),
    tall = renderer.shapes.map((shape) => shape.height);
  renderer.arrive(flat(renderer), away(renderer), CHANGE);
  renderer.render({ x: 400, y: 300, z: 1 }, 800, 600, null, null, Infinity);
  assert.deepEqual(
    renderer.shapes.map((shape) => shape.height),
    tall,
  );
  assert.equal(renderer.coming.left, 0);
});

test("a painter that comes in the middle of a change is told the heights and places at its end", () => {
  const { renderer, frame } = city(),
    tall = renderer.shapes.map((shape) => shape.height),
    from = renderer.shapes.flatMap((_, i) => [10 + i, -5]),
    told: unknown[] = [];
  const painter = {
    frame() {},
    draw() {},
    stand: (...change: unknown[]) => void told.push(change),
  };
  renderer.arrive(flat(renderer), from, CHANGE);
  for (let t = 0; t < CHANGE / 2; t += FRAME) frame();
  renderer.attach(painter);
  assert.deepEqual(told, [[flat(renderer), tall, 1, from]]);
  // One that comes when nothing is on its way has the heights already.
  for (let t = 0; t < CHANGE; t += FRAME) frame();
  renderer.attach(painter);
  assert.equal(told.length, 1);
});

test("a crane comes over with its building", () => {
  const cranes: Point[] = [],
    renderer = projectRenderer(
      canvas({ translate: (x, y) => void cranes.push({ x, y }) }),
      cityOf({
        files: [
          {
            path: "a/one.ts",
            keys: [],
            lines: 90,
            change: { added: 90, deleted: 0 } as Change,
          },
          { path: "a/two.ts", keys: [], lines: 90 },
        ],
      }),
    );
  // Where the crane stands in a frame.
  const stands = (elapsed: number) => {
    cranes.length = 0;
    renderer.render({ x: 400, y: 300, z: 1 }, 800, 600, null, null, elapsed);
    assert.equal(cranes.length, 1);
    return cranes[0];
  };
  const height = renderer.shapes.map((shape) => shape.height),
    home = stands(FRAME);
  renderer.arrive(height, away(renderer), CHANGE);
  const moved = distance(stands(0), home);
  assert.ok(moved > 5, `it stands ${moved} from its place`);
  near(distance(stands(Infinity), home), 0, 1e-9);
});

test("the city that takes the place of another takes its pace too", () => {
  const { renderer, frame } = city();
  const from = away(renderer);
  frame();
  renderer.arrive(flat(renderer), from, CHANGE);
  for (let i = 0; i < 12; i++) frame();
  const { left, force } = renderer.coming;
  assert.ok(force > 0);
  const next = city();
  next.renderer.wear(renderer.names());
  next.frame();
  next.renderer.arrive(
    flat(next.renderer),
    from.map((v) => v * left),
    CHANGE,
    force,
  );
  next.frame();
  // In a frame it covers about what the city before it covered in one.
  const covered = (1 - next.renderer.coming.left) * left;
  frame();
  const before = left - renderer.coming.left;
  assert.ok(
    covered > before * 0.6 && covered < before * 1.4,
    `${before}, then ${covered}`,
  );
});

test("a city shown at once in the place of another does not have its names fly in", () => {
  const made = (folders: string[]) =>
    projectRenderer(
      canvas(),
      cityOf({
        files: folders.flatMap((folder, f) =>
          ["one", "two", "three"].map((name, i) => ({
            path: `${folder}/${name}.ts`,
            keys: [],
            lines: 40 + 30 * i + 200 * f,
          })),
        ),
      }),
    );
  // Where the names of the districts of the town are, by what they name.
  type Spots = Map<string, Point>;
  const spots = (renderer: Renderer): Spots => new Map(renderer.names().spots),
    apart = (a: Spots, b: Spots) =>
      Math.max(...[...home.keys()].map((k) => distance(a.get(k)!, b.get(k)!)));
  const town = ["a", "b"],
    home = spots(made(town)),
    grown = made([...town, "c", "d", "e", "f", "g", "h"]),
    there = spots(grown);
  // The districts of the town lie elsewhere in the city it grew into.
  assert.ok(apart(home, there) > 1);
  // Shown at once, its buildings stand where they belong from the first
  // frame, and so do the names of its districts.
  const sudden = made(town);
  sudden.wear(grown.names(), false);
  sudden.arrive(flat(sudden), null);
  near(apart(home, spots(sudden)), 0, 1e-9, "shown at once");
  assert.equal(sudden.coming.left, 0);
  // Following it as the buildings come over, the names set out from
  // where they lay.
  const followed = made(town);
  followed.wear(grown.names());
  followed.arrive(flat(followed), away(followed).fill(0));
  near(apart(there, spots(followed)), 0, 1e-9, "following");
});
