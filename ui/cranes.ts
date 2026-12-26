// Cranes stand on the files that change most.
import type { Place, Point, Poly } from "./types.ts";
import { smooth } from "./smooth.ts";

// A building as the page has it on the screen this frame.
interface Roof {
  p: Place;
  b: { cx: number; cy: number; rise: number; fade: number; mast?: Point };
}

// The files with the most lines added and deleted in the window, thirty at least.
// The more files changed the more cranes there are, but far fewer than one each
// and never more than eighteen, so that a crane goes on meaning something.
export function hotspots(files: Place[]) {
  const score = (p: Place) => p.change!.added + p.change!.deleted;
  const changed = files.filter((p: Place) => p.change && score(p) > 0);
  const limit = Math.min(18, Math.ceil(Math.sqrt(changed.length) * 0.75));
  return changed
    .filter((p: Place) => score(p) >= 30)
    .sort(
      (a: Place, b: Place) =>
        score(b) - score(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .slice(0, limit);
}

// Keep the silhouette legible at city scale. The same projected geometry
// drives the jib, suspension, trolley and pointer targets at every zoom.
export function drawCranes(
  ctx: CanvasRenderingContext2D,
  roofs: Roof[],
  z: number,
  opacity: number,
  focus?: Place | null,
) {
  const hits = [],
    placed: Poly = [];
  for (const { p, b } of roofs) {
    // The mast stands on the highest roof of the lot.
    const x = b.mast?.x ?? b.cx,
      y = (b.mast?.y ?? b.cy) - b.rise;
    let seed = 0;
    for (const c of p.id) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) >>> 0;
    const side = seed & 1 ? 1 : -1;
    const slope = ((seed % 101) / 100 - 0.5) * 0.72;
    const scale = 0.2 + Math.min(0.95, z * 0.125);
    const detail = smooth((scale - 0.24) / 0.36);
    let alpha = opacity * (1 - b.fade);
    for (const q of placed)
      alpha *= smooth(
        (Math.max(Math.abs(x - q.x), Math.abs(y - q.y)) / scale - 53) / 41,
      );
    if (alpha < 0.04) continue;
    placed.push({ x, y });
    const top = -67 - (seed % 9);
    const jib = (u: number) => top + slope * u;
    if (alpha > 0.45) {
      const pad = Math.max(4, 5 * scale);
      hits.push({
        p,
        x: x - pad,
        y: y + (top - 17) * scale,
        w: 2 * pad,
        h: (17 - top) * scale,
      });
      for (let i = -26; i < 78; i += 13) {
        const a = x + side * i * scale,
          c = x + side * (i + 13) * scale;
        hits.push({
          p,
          x: Math.min(a, c) - 1,
          y: y + scale * (jib(i + 6.5) - 2) - pad,
          w: 13 * scale + 2,
          h: 2 * pad,
        });
      }
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(side * scale, scale);
    const fade = alpha * (focus && focus !== p ? 0.64 : 1);
    ctx.globalAlpha = fade;
    function line(color: string, width: number, ...v: number[]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(v[0], v[1]);
      for (let i = 2; i < v.length; i += 2) ctx.lineTo(v[i], v[i + 1]);
      ctx.stroke();
    }
    function rect(color: string, x: number, y: number, w: number, h: number) {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    }
    // Weathered ochre under the moon: still the only warm steel in the
    // city, but no brighter than the roofs around it.
    const dark = "#2a241c",
      shade = "#4b3d2a",
      metal = "#7c6846",
      sun = "#a08c68";
    const thick = 1 / scale;
    ctx.lineJoin = "round";
    // Contact shadow, steel shoe and rear mast.
    line("#10192365", 7, -3, 1, 6 * side, 3);
    rect("#30383c", -5, -3, 10, 4);
    rect("#6e7274", -5, -3, 10, 1);
    line("#20212ac9", 5.4, 1, 0, 1, top);
    line(shade, 1.8, 3.2, 0, 3.2, top);
    line(metal, 1.4, -2.2, 0, -2.2, top);
    line(metal, 1.2, 1, 0, 1, top);
    ctx.globalAlpha = fade * detail;
    if (detail > 0)
      for (let i = 0; i < 11; i++) {
        const a = (top * i) / 11,
          c = (top * (i + 1)) / 11;
        line(sun, 0.78, -2, a, 1, c, 3, a - 1);
        line(shade, 0.76, 1, a, -2, c);
        line(metal, 0.9, -2, a, 3, a);
      }
    ctx.globalAlpha = fade;
    line(sun, 0.8, -2.4, 0, -2.4, top);
    const apex = top - 19;
    line(dark, 2, -3, top, 0, apex, 4, top);
    line(metal, 1.3, -3, top, 0, apex, 4, top);
    line(
      "#8d836f",
      Math.max(0.74, thick * 0.6),
      -23,
      jib(-23) - 3,
      0,
      apex,
      63,
      jib(63) - 3,
    );
    line("#77736a", 0.85, 0, apex, 35, jib(35) - 3);
    // Triangular jib with a shaded return face.
    line("#18222cac", 5, -26, jib(-26) - 1, 77, jib(77) - 1);
    line(shade, 2.2, -26, jib(-26), 77, jib(77));
    line(metal, 1.55, -26, jib(-26) - 1, 77, jib(77) - 1);
    line(sun, 1.3, -26, jib(-26) - 4, 77, jib(77) - 4);
    ctx.globalAlpha = fade * detail;
    if (detail > 0)
      for (let i = -26; i < 75; i += 6)
        line(
          metal,
          0.92,
          i,
          jib(i) - 1,
          i + 3,
          jib(i + 3) - 4,
          i + 6,
          jib(i + 6) - 1,
        );
    ctx.globalAlpha = fade;
    for (let i = -25; i < -14; i += 3) {
      rect("#5d5b54", i, jib(i), 3, 7);
      rect("#716b5f", i, jib(i), 2.4, 5.6);
    }
    rect(dark, -5, top + 1, 11, 3);
    rect(metal, 2, top + 1, 6, 7);
    rect("#314754", 3, top + 2, 5, 4);
    rect("#858b87", 2, top, 7, 1.4);
    const u = 40 + (seed % 25),
      v = jib(u),
      drop = 21 + (seed % 14);
    rect(dark, u - 3, v, 6, 2);
    line("#322e28", Math.max(1, thick * 0.76), u, v, u, v + drop);
    line("#817c70", 0.74, u + 1, v, u + 1, v + drop);
    rect(metal, u - 1.4, v + drop, 3.7, 4);
    line(
      dark,
      1,
      u,
      v + drop + 4,
      u,
      v + drop + 6,
      u + 2,
      v + drop + 7,
      u + 3,
      v + drop + 5,
    );
    if (detail < 1) {
      ctx.globalAlpha = fade * (1 - detail);
      line("#84704a", 1.25 * thick, 0, 0, 0, top);
      line("#8d774e", 1.15 * thick, -26, jib(-26) - 2, 77, jib(77) - 2);
    }
    ctx.restore();
  }
  return hits;
}
