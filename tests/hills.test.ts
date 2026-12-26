import test from "node:test";
import assert from "node:assert/strict";
import { hills } from "../ui/hills.ts";

test("the green land rises from the city and falls to the sea, never too steep to see over", () => {
  const foot = Array.from({ length: 60 }, (_, i) => ({ x: 7 * i, y: 0 })),
    shore = foot.map(({ x }) => ({ x, y: 90 + 30 * Math.sin(x / 60) })),
    land = hills(foot, shore, false, 1);
  assert.ok(Math.max(...land.h) > 5, "the land is flat");
  for (let i = 0; i < land.count; i++) {
    const first = i * land.across,
      last = first + land.across - 1;
    assert.equal(land.h[first], 0, "at the city");
    assert.equal(land.h[last], 0, "at the sea");
    for (let o = first + 1; o <= last; o++) {
      const run = Math.hypot(
          land.x[o] - land.x[o - 1],
          land.y[o] - land.y[o - 1],
        ),
        slope = Math.abs(land.h[o] - land.h[o - 1]) / run;
      // The camera sees a unit of ground as 0.54 up the screen and a unit of
      // height as 0.84. A slope over 0.54 / 0.84 would hide what is behind it.
      assert.ok(slope < 0.65, String(slope));
    }
  }
});
