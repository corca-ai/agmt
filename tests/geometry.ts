import assert from "node:assert/strict";
import type { Point, Poly } from "../ui/types.ts";

export const rectangle = (x: number, y: number, w: number, h = w): Poly => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

// How many times as long as it is wide a rectangle is, whichever way it is
// turned.
export function slenderness([a, b, c]: Poly) {
  const sides = [distance(a, b), distance(b, c)];
  return Math.max(...sides) / Math.min(...sides);
}

export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y);

// Whether a point lies inside a ring, convex or not.
export function inside(ring: Poly, q: Point) {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i],
      b = ring[j];
    if (
      a.y > q.y !== b.y > q.y &&
      q.x < a.x + ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y)
    )
      within = !within;
  }
  return within;
}

// How far a point lies outside a ring, nought for one inside it.
export function outside(ring: Poly, p: Point) {
  if (inside(ring, p)) return 0;
  return Math.min(
    ...ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length],
        dx = b.x - a.x,
        dy = b.y - a.y,
        t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1),
        on = Math.max(0, Math.min(1, t));
      return Math.hypot(a.x + dx * on - p.x, a.y + dy * on - p.y);
    }),
  );
}

// Whether some side of one convex ring has all of some places beyond it.
export const parted = (ring: Poly, other: Point[]) =>
  ring.some((v, i) => {
    const w = ring[(i + 1) % ring.length];
    return other.every(
      (q) => (w.x - v.x) * (q.y - v.y) - (w.y - v.y) * (q.x - v.x) <= 1e-6,
    );
  });

// Fails with both numbers unless they are less than `within` apart.
export function near(actual: number, wanted: number, within: number, of = "") {
  assert.ok(
    Math.abs(actual - wanted) < within,
    `${of && of + ": "}${actual} is not within ${within} of ${wanted}`,
  );
}

// The same for two places.
export function nearPoint(
  actual: Point,
  wanted: Point,
  within: number,
  of = "",
) {
  assert.ok(
    distance(actual, wanted) < within,
    `${of && of + ": "}(${actual.x}, ${actual.y}) is not within ${within} of (${wanted.x}, ${wanted.y})`,
  );
}
