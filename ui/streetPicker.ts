import type { Camera, Model } from "./types.ts";
import { passage } from "./streets.ts";

// The view of a frame: where the corner of the map lies on the screen, the
// zoom, and how far the view has come to single files.
export interface Shown {
  ox: number;
  oy: number;
  z: number;
  detail: number;
}

// Finds the street under the pointer.
export function streetPicker(model: Model) {
  // The two ends of every street on the ground as the camera now sees it, in
  // the order of `model.streets`, and the class of each: how many routes it
  // carries, in doublings from 0 to 11, with 12 more for a major street and 24
  // more for one that few routes use.
  let pickAspect: string, picks: Float64Array, classes: Uint8Array;
  function pickable(cam: Camera) {
    const aspect = cam.a + "," + cam.b;
    if (pickAspect === aspect) return picks;
    pickAspect = aspect;
    picks = new Float64Array(model.streets.length * 4);
    classes = new Uint8Array(model.streets.length);
    model.streets.forEach(({ a, b, load, major }, k: number) => {
      picks[4 * k] = cam.a * a.x + cam.c * a.y;
      picks[4 * k + 1] = cam.b * a.x + cam.d * a.y;
      picks[4 * k + 2] = cam.a * b.x + cam.c * b.y;
      picks[4 * k + 3] = cam.b * b.x + cam.d * b.y;
      classes[k] =
        Math.min(11, Math.floor(Math.log2(1 + load)) + (major ? 1 : 0)) +
        (major ? 12 : 0) +
        (!major && load < 4 ? 24 : 0);
    });
    return picks;
  }
  // The street a point of the screen lies on: within a few pixels of its
  // line, a little more for a wide one. Streets too faint to be drawn at
  // this distance cannot be picked either.
  return function streetAt(x: number, y: number, cam: Camera, shown: Shown) {
    if (cam.opacity < 0.5) return;
    const { ox, oy, z, detail } = shown,
      flat = pickable(cam),
      qx = (x - ox) / z,
      qy = (y - oy) / z;
    let found = -1,
      nearest = 1;
    for (let k = 0; k < classes.length; k++) {
      const c = classes[k],
        i = c % 12,
        major = c % 24 >= 12;
      if (!detail && ((i < 2 && !major) || c >= 24)) continue;
      const line = (0.32 + i * 0.26) * (1 + 0.38 * detail) * (major ? 1.25 : 1),
        reach = Math.max(4, line / 2 + 3) / z;
      const ax = flat[4 * k],
        ay = flat[4 * k + 1],
        bx = flat[4 * k + 2],
        by = flat[4 * k + 3];
      if (
        qx < Math.min(ax, bx) - reach ||
        qx > Math.max(ax, bx) + reach ||
        qy < Math.min(ay, by) - reach ||
        qy > Math.max(ay, by) + reach
      )
        continue;
      const dx = bx - ax,
        dy = by - ay,
        t = Math.max(
          0,
          Math.min(
            1,
            ((qx - ax) * dx + (qy - ay) * dy) / (dx * dx + dy * dy || 1),
          ),
        ),
        d = Math.hypot(qx - ax - dx * t, qy - ay - dy * t) / reach;
      if (d < nearest) {
        nearest = d;
        found = k;
      }
    }
    return found < 0 ? undefined : passage(model, model.streets[found]);
  };
}
