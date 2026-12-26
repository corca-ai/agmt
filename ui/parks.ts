import type { Poly, Tree } from "./types.ts";
import { area, bounds, clearance } from "./parcels.ts";

// Diameter squared / area is invariant under rotation and zoom. A square
// scores 2; a 4:1 rectangle scores 4.25. Acute wedges also score high.
export function stretch(poly: Poly) {
  let longest = 0;
  for (const a of poly)
    for (const b of poly)
      longest = Math.max(longest, (b.x - a.x) ** 2 + (b.y - a.y) ** 2);
  return longest / area(poly);
}

// Low, unlit crowns leave the two traffic colors reserved for dependencies.
export function planting(poly: Poly) {
  const box = bounds(poly),
    trees: Tree[] = [];
  let seed = 321;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const count = Math.min(180, Math.ceil(area(poly) / 68));
  for (let i = 0; i < count * 12 && trees.length < count; i++) {
    const p = {
      x: box.x + random() * box.w,
      y: box.y + random() * box.h,
      r: 1.5 + random() * 1.9,
    };
    if (
      clearance(poly, p) < p.r + 1 ||
      trees.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < (p.r + q.r) * 1.12)
    )
      continue;
    trees.push(p);
  }
  return trees;
}
