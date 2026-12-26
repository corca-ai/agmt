import type { Model, Place, View } from "./types.ts";
import { cityCamera } from "./cityCamera.ts";
import { columnZoom, foldedZoom } from "./projectCode.ts";

// Where the camera may go: panning, zooming, the view of the whole island,
// and how fast it gets from one view to another. A view is the place of the
// middle of the city on the screen and the zoom; `w` and `h` are the size of
// the window.

// A building with its height.
interface Tall {
  p: Place;
  height: number;
}

// How far from its middle the files of a city reach. The city is laid out in a
// box and bent afterwards, so that hundreds of files may stand outside the box.
// Someone who reads one of them must not be moved away from it.
const reaches = new WeakMap<Model, { x: number; y: number }>();
function reachOf(model: Model) {
  let reach = reaches.get(model);
  if (!reach) {
    reach = { x: model.halfWidth, y: model.halfHeight };
    for (const { x, y, r } of model.files?.values() ?? []) {
      reach.x = Math.max(reach.x, Math.abs(x) + r);
      reach.y = Math.max(reach.y, Math.abs(y) + r);
    }
    reaches.set(model, reach);
  }
  return reach;
}

// A view moved back so that the middle of the window stays over the city.
export function constrain(view: View, w: number, h: number, model: Model) {
  const reach = reachOf(model),
    dx = reach.x * 1.4 * view.z,
    dy = reach.y * view.z;
  return {
    x: w / 2 + Math.max(-dx, Math.min(dx, view.x - w / 2)),
    y: h / 2 + Math.max(-dy, Math.min(dy, view.y - h / 2)),
    z: view.z,
  };
}

// Moves the view by a distance on the screen.
export function pan(
  view: View,
  dx: number,
  dy: number,
  w: number,
  h: number,
  model: Model,
) {
  const delta = cityCamera(view.z, w, h).vector(dx, dy);
  return constrain(
    { x: view.x + delta.x, y: view.y + delta.y, z: view.z },
    w,
    h,
    model,
  );
}

// Zooms to `z` and keeps the place on the ground at `x` and `y` where it is,
// even as the city flattens on the way into the code.
// `fit` is the view of the whole (`overview`), or only its scale.
export function zoom(
  view: View,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  model: Model,
  fit: View | number,
) {
  const home = typeof fit === "number" ? { x: w / 2, y: h / 2, z: fit } : fit;
  if (z <= home.z) return { ...home };
  const from = cityCamera(view.z, w, h).inverse(x, y);
  const to = cityCamera(z, w, h).inverse(x, y);
  const ratio = z / view.z;
  return constrain(
    {
      x: to.x + (view.x - from.x) * ratio,
      y: to.y + (view.y - from.y) * ratio,
      z,
    },
    w,
    h,
    model,
  );
}

// How near the edge of the window the island may come.
const EDGE = 16;
// The view of the whole island: as large as it goes into the window, and
// in the middle of it. What is fitted is the land as the camera sees it,
// its edge with the capes and the banks that look out to sea, and the
// roofs of what stands on it (`tall`: the buildings, each with its place
// and its height). A box round the city turned with the camera has
// corners far out over the sea, and leaves a fifth of the window empty or
// more; and the shallows round the island need not all be seen.
export function overview(
  model: Model,
  w: number,
  h: number,
  tall: Tall[] = [],
) {
  const cam = cityCamera(1, w, h);
  let l = Infinity,
    r = -Infinity,
    t = Infinity,
    b = -Infinity;
  const take = (x: number, y: number, up = 0) => {
    const sx = cam.a * x + cam.c * y,
      sy = cam.b * x + cam.d * y;
    l = Math.min(l, sx);
    r = Math.max(r, sx);
    t = Math.min(t, sy - up);
    b = Math.max(b, sy);
  };
  for (const q of model.perimeter ?? []) take(q.x, q.y);
  // The small islands off the coast may lie past the edge of the window.
  for (const strip of model.coast ?? [])
    if (!strip.islet) for (const q of strip.line ?? []) take(q.x, q.y);
  for (const region of model.regions ?? [])
    for (const q of region.water?.shore ?? []) take(q.x, q.y);
  if (l === Infinity) {
    // A project that is not laid out as an island: the box it lies in.
    const x = 1.4 * model.halfWidth,
      y = model.halfHeight;
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) take(sx * x, sy * y);
  }
  // A building stands up the screen by its height.
  for (const { p, height } of tall)
    if (p.center) take(p.center.x, p.center.y, height * cam.tilt);
  const z = Math.min(
    Math.max(1, w - 2 * EDGE) / Math.max(r - l, 1e-9),
    Math.max(1, h - 2 * EDGE) / Math.max(b - t, 1e-9),
  );
  // The place on the ground that is seen at the middle of what was fitted
  // goes to the middle of the window.
  const middle = cam.vector((l + r) / 2, (t + b) / 2);
  return { x: w / 2 - middle.x * z, y: h / 2 - middle.y * z, z };
}

// How far of the way to `goal` the camera gets in a frame of `elapsed`
// milliseconds, from 0 to 1. It slows down as it arrives, and it has a
// highest speed, measured in how many times larger or smaller things get:
// one burst of the wheel or a double-click must not jump over the steps
// between the city and the code. The camera is faster far from the zooms of
// the city, slower among the lines of code, and slowest while the outline
// of a file unfolds.
export function travelShare(view: View, goal: View, elapsed: number) {
  const ratio = goal.z / view.z;
  const outside = Math.max(0, -Math.log(view.z), Math.log(view.z / 13));
  const phase = (view.z - columnZoom) / (foldedZoom - columnZoom);
  const unfolding = Math.max(0, 1 - Math.abs(phase - 0.5) * 1.4);
  const speed =
    (0.006 + 0.008 * (1 - Math.exp(-outside * 2))) /
    (1 + 2 * Math.min(1, Math.max(0, (view.z - 36) / 70)) + 8 * unfolding);
  const step = Math.min(
    1 - Math.exp(-elapsed / 72),
    (speed * elapsed) / Math.abs(Math.log(ratio)),
  );
  // The zoom grows by the same factor in the same time, and the view moves
  // in step with it.
  return Math.abs(ratio - 1) < 1e-6 ? step : (ratio ** step - 1) / (ratio - 1);
}

// What a turn of the wheel asks for: a zoom by `factor`, or a move. Chromium
// and Firefox tell of a pinch on a trackpad as a turn of the wheel with the
// Control key, so `controlDown` says whether the key is really held. With
// Shift some systems turn the wheel sideways.
export function graphWheel(
  event: Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY"> &
    Partial<Pick<WheelEvent, "shiftKey" | "ctrlKey">>,
  width: number,
  height: number,
  controlDown = false,
) {
  const { deltaMode, deltaX, deltaY, shiftKey, ctrlKey } = event;
  const unit = (size: number) =>
    deltaMode === 1 ? 16 : deltaMode === 2 ? size : 1;
  const pinch = ctrlKey && !controlDown;
  if (shiftKey || pinch) {
    const delta = (deltaY || deltaX) * unit(height);
    return {
      factor: Math.exp(
        -Math.max(-0.7, Math.min(0.7, delta * (pinch ? 0.012 : 0.0025))),
      ),
    };
  }
  return { dx: deltaX * unit(width), dy: deltaY * unit(height) };
}
