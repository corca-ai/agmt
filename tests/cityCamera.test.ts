import test from "node:test";
import assert from "node:assert/strict";
import { cityCamera, turn } from "../ui/cityCamera.ts";
import { near, nearPoint } from "./geometry.ts";

test("projected ground can be picked and dragged, and lies flat at code zoom", () => {
  const place = { x: 613, y: 328 };
  for (const z of [0.4, 2, 4, 8, 12, 14, 16, 100]) {
    const camera = cityCamera(z, 1400, 900),
      seen = camera.point(place.x, place.y);
    nearPoint(camera.inverse(seen.x, seen.y), place, 1e-8, "at zoom " + z);
    if (z >= 16) assert.deepEqual(seen, place);
  }
});

test("the city fades and flattens evenly on the way to the plan", () => {
  // Zoom nine is the middle of the fade, so what one side of it has lost
  // the other has left.
  for (const z of [6, 7, 8, 9, 10, 11, 12])
    near(
      cityCamera(z, 1200, 800).opacity + cityCamera(18 - z, 1200, 800).opacity,
      1,
      1e-12,
      "at zoom " + z,
    );
  assert.equal(cityCamera(9, 1200, 800).opacity, 0.5);
  // The buildings are gone before the ground begins to lie flat.
  assert.equal(cityCamera(12, 1200, 800).opacity, 0);
  assert.equal(cityCamera(12, 1200, 800).tilt, 1);
  assert.equal(cityCamera(14, 1200, 800).tilt, 0.5);
});

test("the camera turns about the middle of the window", (t) => {
  t.after(() => turn(0));
  const w = 800,
    h = 600,
    middle = { x: w / 2, y: h / 2 };
  const before = cityCamera(2, w, h);
  turn(Math.PI / 2);
  const after = cityCamera(2, w, h);
  turn(0);
  // What is under the middle of the window stays there.
  const ground = before.inverse(middle.x, middle.y);
  nearPoint(after.point(ground.x, ground.y), middle, 1e-6);
  // A quarter turn: what ran across the screen now runs along it, once
  // the ground is no longer pressed toward the top of the screen.
  const press = before.d / before.a;
  assert.ok(press > 0.4 && press < 0.8, String(press));
  near(before.a * after.a + (before.b * after.b) / press ** 2, 0, 1e-6);
  // Asked for by angle, the camera does not depend on where it was left.
  const asked = cityCamera(2, w, h, Math.PI / 2);
  for (const k of ["a", "b", "c", "d", "tx", "ty"] as const)
    near(asked[k], after[k], 1e-9, k);
});
