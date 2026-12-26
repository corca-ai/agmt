import test from "node:test";
import assert from "node:assert/strict";
import { area, bearing, frame, partition, rectangle } from "../ui/parcels.ts";
import { near, outside } from "./geometry.ts";

test("a plot is divided at the share of its area that was asked for", () => {
  const poly = [
    { x: 3, y: -4 },
    { x: 61, y: 2 },
    { x: 80, y: 37 },
    { x: 44, y: 71 },
    { x: -9, y: 40 },
  ];
  for (const [turn, vertical, ratio] of [
    [0, true, 0.5],
    [0.4, false, 0.137],
    [-0.9, true, 0.92],
    [1.3, false, 0.003],
  ] as [number, boolean, number][]) {
    const [first, second] = partition(poly, frame(poly, turn), vertical, ratio);
    near(area(first) / area(poly), ratio, 1e-10, "the first part");
    near((area(first) + area(second)) / area(poly), 1, 1e-10, "both parts");
  }
});

test("a turned plot lies the way its sides run, whichever corner is told first", () => {
  const quarter = Math.PI / 2;
  // A rectangle with a corner cut off.
  const ring = [
    { x: 0, y: 0 },
    { x: 8, y: 0 },
    { x: 8, y: 3 },
    { x: 6, y: 5 },
    { x: 0, y: 5 },
  ];
  for (const angle of [0, 0.3, -0.3, 0.7]) {
    const turned = ring.map(({ x, y }) => ({
      x: x * Math.cos(angle) - y * Math.sin(angle),
      y: x * Math.sin(angle) + y * Math.cos(angle),
    }));
    for (let from = 0; from < ring.length; from++) {
      const way = bearing([...turned.slice(from), ...turned.slice(0, from)]),
        what = `turned by ${angle}, from corner ${from}`;
      // Of the four ways that are a quarter turn apart it is the nearest to
      // that of the page.
      const quarters = Math.round((way - angle) / quarter);
      near(way - angle, quarters * quarter, 1e-9, what);
      assert.ok(Math.abs(way) <= quarter / 2 + 1e-9, what);
    }
  }
});

test("a building keeps to its plot where bent land has curved the plot like a bow", () => {
  // An arc a sixth of a circle long, as the land bends a long narrow lot.
  const side = (radius: number) =>
      Array.from({ length: 9 }, (_, i) => {
        const angle = -Math.PI / 12 + (Math.PI / 6) * (i / 8);
        return {
          x: radius * Math.cos(angle) - 100,
          y: radius * Math.sin(angle),
        };
      }),
    plot = [...side(100), ...side(97).reverse()];
  // A line up and down through the ends of the bow leaves it between them.
  for (const way of [0, 0.1, -0.1])
    for (const v of rectangle(plot, 0.3, way)!)
      assert.ok(
        outside(plot, v) < 0.02,
        `turned by ${way}, ${v.x}, ${v.y} is ${outside(plot, v)} off the plot`,
      );
});
