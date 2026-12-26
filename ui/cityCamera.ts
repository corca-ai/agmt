import { smooth } from "./smooth.ts";

// How the ground of the map is seen: from the side while it is a city, and
// from straight above once the view is near enough for the code.
//
// The zooms at which that changes: the symbols of the files begin to show, the
// last of the buildings has gone, and the ground lies flat.
export const symbolZoom = 8;
export const cityEnd = 12;
const flatZoom = 16;

// The view of one camera that looks down from the side: the ground is turned
// by `yaw` and then foreshortened by `squash` toward the top of the screen,
// the direction in which buildings rise. Any other view would lean: a ground
// squeezed along a slanted line under walls that stand upright turns every
// box into a sheared one. `size` keeps a lot as large on screen as the map
// has always drawn it. The view does not depend on the shape of the window.
// The ground is turned by half a right angle: the lines that part it lie
// round the two axes of the map, and half way between those is as far as
// a line on the ground gets from the upright, the way the buildings stand.
// A channel that runs up the screen beside them reads as one more wall.
const yaw = (45 * Math.PI) / 180,
  squash = 0.54,
  size = 0.945;
// The city can be walked round: `turned` is how far the camera has gone
// from where it first stood. There is one map on a page and everything on
// it is seen by the one camera, so the angle is kept here and not handed
// from caller to caller.
let turned = 0;
export function turn(angle: number) {
  turned = Math.atan2(Math.sin(angle), Math.cos(angle));
}
export const facing = () => turned;
// A city fades into its code as the view nears, at zooms chosen for lots
// of the size a large city has. A village fills the window at a zoom not
// far short of those, and would be gone almost as soon as anyone leaned
// in: it is given this many times more zoom before it fades.
let reach = 1;
export function near(times: number) {
  reach = Math.max(1, times);
}
// A zoom as the fade into code takes it.
export const depth = (z: number) => z / reach;

// Axonometric projection of the entire ground plane, including the streets.
// The projection turns about the middle of the window, and holds until the
// last facade has faded.
export function cityCamera(z: number, w: number, h: number, angle = turned) {
  const deep = depth(z),
    opacity = 1 - smooth((deep - 6) / (cityEnd - 6)),
    tilt = 1 - smooth((deep - cityEnd) / (flatZoom - cityEnd));
  const scale = 1 - (1 - size) * tilt,
    press = 1 - (1 - squash) * tilt,
    cos = scale * Math.cos((yaw + angle) * tilt),
    sin = scale * Math.sin((yaw + angle) * tilt);
  // The matrix of the ground: across the screen a x + c y, and down it
  // b x + d y.
  const a = cos,
    b = sin * press,
    c = -sin,
    d = cos * press;
  const det = a * d - b * c,
    tx = (w - a * w - c * h) / 2,
    ty = (h - b * w - d * h) / 2;
  // A way on the screen as one on the ground, and below a point as a point.
  const vector = (x: number, y: number) => ({
    x: (d * x - c * y) / det,
    y: (a * y - b * x) / det,
  });
  return {
    a,
    b,
    c,
    d,
    tx,
    ty,
    tilt,
    opacity,
    vector,
    point: (x: number, y: number) => ({
      x: a * x + c * y + tx,
      y: b * x + d * y + ty,
    }),
    inverse: (x: number, y: number) => vector(x - tx, y - ty),
  };
}
