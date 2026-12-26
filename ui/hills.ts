import type { Point, Poly } from "./types.ts";

// The green land between the city and the sea, as it rises and falls. It is
// scenery: nothing of the code is told by it. Where the strip is broad it
// stands up in wooded hills, and where the city comes down to the water
// there is only a flat edge of grass.
//
// A strip is a row of places at its foot, where the city ends, and a row of
// as many at its shore. Between each pair the land rises from the one and
// falls to the other. It is never steeper than the camera looks down, so no
// slope hides another and the hills can be painted like the flat ground.
const ACROSS = 6,
  // How high a hill stands for the breadth of the land it stands on.
  STEEP = 0.14,
  // Land narrower than this is flat.
  FLAT = 16;
// Rising and falling over the land with no measure of its own to be seen:
// between 0 and 1.
export function rolling(x: number, y: number, size: number) {
  const k = 1 / size;
  return (
    0.5 +
    0.22 * Math.sin((x * 0.0113 + y * 0.0071) * k + 0.4) +
    0.17 * Math.sin((y * 0.0157 - x * 0.0093) * k + 2.1) +
    0.11 * Math.sin((x * 0.0241 + y * 0.0287) * k + 4.4)
  );
}

// Heights over a strip: `ACROSS + 1` places for each pair, each with where
// it is, how high, and which way and how fast the land rises there. With `top`
// the foot is the middle of a small island and the land falls from there to the
// shore on every side.
export function hills(
  foot: Poly,
  shore: Poly,
  closed: boolean,
  size = 1,
  top = false,
) {
  const n = foot.length,
    wide = ACROSS + 1,
    x = new Float64Array(n * wide),
    y = new Float64Array(n * wide),
    h = new Float64Array(n * wide),
    gx = new Float64Array(n * wide),
    gy = new Float64Array(n * wide),
    steep = new Uint8Array(n);
  const breadth = foot.map((a: Point, i: number) =>
    Math.sqrt((shore[i].x - a.x) ** 2 + (shore[i].y - a.y) ** 2),
  );
  for (let i = 0; i < n; i++) {
    const a = foot[i],
      b = shore[i],
      // No higher than its neighbours have room for.
      room = Math.min(
        breadth[i],
        breadth[closed ? (i + n - 1) % n : Math.max(0, i - 1)],
        breadth[closed ? (i + 1) % n : Math.min(n - 1, i + 1)],
      ),
      high = STEEP * Math.max(0, room - FLAT * Math.min(1, 2 * size));
    steep[i] = top || high > 0 ? 1 : 0;
    for (let k = 0; k < wide; k++) {
      const t = k / ACROSS,
        o = i * wide + k;
      x[o] = a.x + (b.x - a.x) * t;
      y[o] = a.y + (b.y - a.y) * t;
      h[o] = top
        ? 1.8 * STEEP * breadth[i] * (1 - t * t)
        : high &&
          high *
            4 *
            t *
            (1 - t) *
            (0.3 + 0.85 * rolling(x[o], y[o], 0.55 * size));
    }
  }
  for (let i = 0; i < n; i++) {
    const p = closed ? (i + n - 1) % n : Math.max(0, i - 1),
      q = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    // Flat land has no slope.
    if (!steep[p] && !steep[i] && !steep[q]) continue;
    for (let k = 0; k < wide; k++) {
      const o = i * wide + k,
        l = p * wide + k,
        r = q * wide + k,
        u = i * wide + Math.max(0, k - 1),
        v = i * wide + Math.min(ACROSS, k + 1);
      // The slope that goes with what the land rises by along and across.
      const ax = x[r] - x[l],
        ay = y[r] - y[l],
        ah = h[r] - h[l],
        bx = x[v] - x[u],
        by = y[v] - y[u],
        bh = h[v] - h[u],
        det = ax * by - ay * bx;
      if (Math.abs(det) < 1e-6) continue;
      const sx = (ah * by - bh * ay) / det,
        sy = (bh * ax - ah * bx) / det,
        s = Math.sqrt(sx * sx + sy * sy),
        most = s > 0.8 ? 0.8 / s : 1;
      gx[o] = sx * most;
      gy[o] = sy * most;
    }
  }
  return {
    across: wide,
    count: n,
    x,
    y,
    h,
    gx,
    gy,
    // How high a tree stands that was planted at the `i`-th pair, so far
    // across.
    height(i: number, t: number) {
      const at = Math.min(1, Math.max(0, t)) * ACROSS,
        k = Math.min(ACROSS - 1, Math.floor(at)),
        o = i * wide + k;
      return h[o] + (h[o + 1] - h[o]) * (at - k);
    },
  };
}
