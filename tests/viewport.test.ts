import test from "node:test";
import assert from "node:assert/strict";
import { cityCamera } from "../ui/cityCamera.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import type { Model, Point } from "../ui/types.ts";
import { graphWheel, overview, pan, zoom } from "../ui/viewport.ts";
import { canvas, chainCity } from "./fixtures.ts";
import { near, nearPoint } from "./geometry.ts";

test("the overview fills the window with the island and nothing of it is cut", () => {
  // How near the edge of the window the island may come, in pixels.
  const margin = 16;
  const model = chainCity(),
    tall = projectRenderer(canvas(), model).shapes;
  // The land: the edge of the city, its capes, and the banks that look
  // out to sea. The islets off the coast are scenery and may be cut.
  const land: Point[] = [
    ...model.perimeter,
    ...model.coast.flatMap((strip) => (strip.islet ? [] : strip.line)),
    ...model.regions.flatMap((r) => r.water?.shore ?? []),
  ];
  assert.ok(land.length > model.perimeter.length);
  for (const [w, h] of [
    [1000, 600],
    [480, 820],
    [1600, 550],
    [1366, 1024],
  ]) {
    const window = `${w} by ${h}`,
      view = overview(model, w, h, tall),
      camera = cityCamera(view.z, w, h);
    // Where a place on the map is in the window, as the city is drawn.
    const seen = (q: Point, up = 0) => {
      const s = camera.point(view.x + q.x * view.z, view.y + q.y * view.z);
      return { x: s.x, y: s.y - up * view.z };
    };
    const spots = [
      ...land.map((q) => seen(q)),
      ...tall.map(({ p, height }) => seen(p.center, height)),
    ];
    // What is left free on each side of the window.
    const left = Math.min(...spots.map((s) => s.x)),
      right = w - Math.max(...spots.map((s) => s.x)),
      top = Math.min(...spots.map((s) => s.y)),
      bottom = h - Math.max(...spots.map((s) => s.y));
    // All of it lies inside the margin, and in the middle of the window.
    for (const free of [left, right, top, bottom])
      assert.ok(free >= margin - 0.01, `${free} free in ${window}`);
    near(left, right, 1e-6, window);
    near(top, bottom, 1e-6, window);
    // One of the two directions is used up.
    near(Math.min(left, top), margin, 1e-6, window);
  }
});

test("zooming holds what is under the pointer, and dragging moves the city with it", () => {
  const model = { halfWidth: 1100, halfHeight: 880 } as Model,
    w = 1400,
    h = 900,
    closer = 1.2;
  for (const z of [0.6, 2, 8, 30])
    for (const x of [120, 700, 1360]) {
      const cursor = { x, y: 390 },
        what = `${x} at zoom ${z}`,
        view = { x: 700, y: 450, z },
        camera = cityCamera(z, w, h),
        ground = camera.inverse(cursor.x, cursor.y);
      const next = zoom(view, x, cursor.y, z * closer, w, h, model, 0.3);
      nearPoint(
        cityCamera(next.z, w, h).point(
          next.x + closer * (ground.x - view.x),
          next.y + closer * (ground.y - view.y),
        ),
        cursor,
        1e-6,
        "zoomed: " + what,
      );
      const moved = pan(view, -13, 28, w, h, model);
      nearPoint(
        camera.point(ground.x + moved.x - view.x, ground.y + moved.y - view.y),
        { x: cursor.x - 13, y: cursor.y + 28 },
        1e-6,
        "moved: " + what,
      );
    }
});

test("wheel scrolls at fixed zoom unless shifted or pinching", () => {
  const input = (changes = {}, controlDown = false) =>
    graphWheel(
      { deltaMode: 0, deltaX: 0, deltaY: 60, ...changes },
      1200,
      800,
      controlDown,
    );
  assert.deepEqual(input({ deltaX: -12 }), { dx: -12, dy: 60 });
  // Some browsers count in lines, of 16 pixels, or in whole windows.
  assert.deepEqual(input({ deltaMode: 1, deltaY: 3 }), { dx: 0, dy: 48 });
  assert.deepEqual(input({ deltaMode: 2, deltaY: -1 }), { dx: 0, dy: -800 });
  // A pinch comes as a wheel with Control that nobody is holding down.
  assert.deepEqual(input({ ctrlKey: true }, true), { dx: 0, dy: 60 });
  assert.ok(input({ ctrlKey: true, deltaY: -10 }).factor! > 1);
  assert.ok(input({ shiftKey: true }).factor! < 1);
  // With Shift some systems turn the wheel sideways.
  assert.deepEqual(
    input({ shiftKey: true, deltaX: 60, deltaY: 0 }),
    input({ shiftKey: true }),
  );
});

test("the map cannot be pushed out of sight, and zooming out ends where all of it is seen", () => {
  const model = { halfWidth: 1100, halfHeight: 880 } as Model,
    [w, h] = [1400, 900];
  // However far it is pushed, the middle of the window is still on the city.
  for (const [dx, dy] of [
    [1e6, 0],
    [-1e6, 1e6],
    [0, -1e6],
  ]) {
    const { x, y, z } = pan({ x: 700, y: 450, z: 2 }, dx, dy, w, h, model);
    assert.ok(Math.abs(w / 2 - x) <= 1.4 * model.halfWidth * z, `${x}`);
    assert.ok(Math.abs(h / 2 - y) <= model.halfHeight * z, `${y}`);
  }
  // A file may stand outside the box the city was laid out in. Its code stays
  // where it is when it is scrolled.
  const file = { x: -1200, y: 1000, r: 20 },
    wide = { ...model, files: new Map([["a.ts", file]]) } as unknown as Model,
    reading = { x: w / 2 + 1200 * 1.4 * 500, y: h / 2 - 1000 * 500, z: 500 };
  const scrolled = pan(reading, 0, -40, w, h, wide);
  near(scrolled.x, reading.x, 1e-6);
  near(scrolled.y, reading.y - 40, 1e-6);
  const home = { x: 650, y: 470, z: 0.4 };
  assert.deepEqual(
    zoom({ x: 0, y: 0, z: 0.5 }, 9, 9, 0.3, w, h, model, home),
    home,
  );
});

test("one turn of the wheel zooms by no more than twice, however hard", () => {
  const turned = (deltaY: number) =>
    graphWheel({ deltaMode: 0, deltaX: 0, deltaY, ctrlKey: true }, 1200, 800)
      .factor!;
  assert.equal(turned(-5000), turned(-500));
  assert.ok(turned(-5000) > 1.5 && turned(-5000) < 2.1, `${turned(-5000)}`);
  near(turned(5000) * turned(-5000), 1, 1e-9);
});
