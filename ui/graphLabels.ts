import type { Color, Place } from "./types.ts";
import { shade } from "./projectFocus.ts";
import { smooth } from "./smooth.ts";

// Writes the names of the symbols on the map and moves them into the code: each
// comes and goes softly, keeps the place it was given, and turns into the name
// in its line as the page of its file opens. Which names are shown and where is
// decided in projectRender.ts.

// Where a place is on the screen.
export interface Spot {
  sx: number;
  sy: number;
}
interface Name {
  p: Place;
  // Which of the positions round its anchor it has.
  slot: number;
  alpha: number;
  color: Color;
  font: string;
  // How far it has come in, from none to one.
  visibility: number;
  left: number;
  y: number;
  // Where the symbol itself was when the name was last placed.
  anchor: Spot;
  // Its place among the names of its frame, which decides between equals.
  order: number;
}

// How strongly a name shows. `rank` is its place among those on the screen, from
// 0 for the most important to 1; `layer` is how far the symbols have come in, and
// `compression` how far this one has. The most important names are readable
// first, and before there is room for all.
export function labelStrength(
  rank: number,
  layer: number,
  compression: number,
  zoom: number,
) {
  const reveal = smooth(1.8 * layer - 0.8 * rank);
  const space = Math.sqrt(compression * (1 + zoom / 7));
  const legibility = smooth(1 - 3 * rank + 4 * space);
  return reveal * legibility;
}
// The part of the names that are more important than each. Equals share a rank.
export function rankedNames(points: Place[], scores: Map<Place, number>) {
  const sorted = [...points].sort((a, b) => scores.get(b)! - scores.get(a)!);
  const ranks = new Map<Place, number>();
  let first = 0;
  for (const [i, p] of sorted.entries()) {
    if (i && scores.get(p) !== scores.get(sorted[i - 1])) first = i;
    ranks.set(p, first / sorted.length);
  }
  return ranks;
}

// Keep placement history separate from world coordinates and ranking.
// Only opacity is animated. Text tracks its anchor without camera lag.
export function graphLabels(ctx: CanvasRenderingContext2D) {
  let previous = new Map<Place, Name>(),
    initialized = false,
    animating = false;
  function begin(elapsed: number, project: (p: Place) => Spot, lightStep = 1) {
    // A name takes 145 milliseconds to come or go.
    const step = initialized ? Math.min(1, elapsed / 145) : 1;
    initialized = true;
    animating = false;
    const next = new Map<Place, Name>();
    function draw(item: Name) {
      const { p, left, y, font, color, alpha, visibility } = item;
      const box = p.level === 2 ? p.card : null;
      if (box?.opacity === 1) return;
      const travel = box?.travel ?? 0;
      const token = p.tokenMetrics;
      ctx.font = font;
      ctx.globalAlpha = alpha * visibility;
      if (box?.travel) {
        const clearance = Math.min(
          y - box.top - 30 * box.scale,
          box.top + box.height - y,
          left - box.left,
          box.left + box.width - left,
        );
        // Names whose rows are outside the folded page should recede
        // before they cross the file boundary, not fly into adjacent files.
        const row = box.firstY + box.layout.middle(p.line - 1);
        const outside =
          row < box.top + 30 * box.scale || row > box.top + box.height;
        ctx.globalAlpha *= outside
          ? 1 - smooth(travel / 0.55)
          : 1 - smooth((travel - 0.55) / 0.45) * (1 - smooth(clearance / 8));
      }
      ctx.strokeStyle = "#1c1c1c";
      ctx.lineWidth = 3;
      ctx.fillStyle = color;
      if (!travel || !token) {
        ctx.globalAlpha *= 1 - (box?.opacity ?? 0);
        ctx.strokeText(p.name, left, y);
        ctx.fillText(p.name, left, y);
        return;
      }
      // Both typefaces follow one bounding box, so switching to the code
      // font never displaces the leading edge or changes the name's width.
      ctx.save();
      ctx.translate(left, y);
      const start = ctx.measureText(p.name).width;
      const width = start + (token.width * box!.scale - start) * travel;
      const scale = 1 + (box!.scale - 1) * travel;
      if (travel > 0.72) ctx.font = "400 12px " + token.font;
      ctx.scale(width / ctx.measureText(p.name).width, scale);
      ctx.strokeText(p.name, 0, 0);
      ctx.fillText(p.name, 0, 0);
      ctx.restore();
    }
    function place(
      rect: { p: Place },
      left: number,
      y: number,
      slot: number,
      alpha: number,
      color: Color,
    ) {
      const { p } = rect,
        old = previous.get(p);
      const visibility = Math.max(
        smooth(((p.card?.travel ?? 0) - 0.85) / 0.15),
        Math.min(1, (old?.visibility ?? 0) + step),
      );
      const item: Name = {
        p,
        slot,
        alpha:
          old && lightStep < 1
            ? old.alpha + (alpha - old.alpha) * lightStep
            : alpha,
        color: shade(old?.color, color, lightStep),
        font: ctx.font,
        visibility,
        left,
        y,
        anchor: project(p),
        order: next.size,
      };
      next.set(p, item);
      if (visibility < 1) animating = true;
      draw(item);
    }
    function finish() {
      for (const [p, item] of previous) {
        if (next.has(p)) continue;
        // Release the old slot only once its text has faded away.
        animating = true;
        item.visibility -= step;
        if (item.visibility <= 0) continue;
        const anchor = project(p);
        item.left += anchor.sx - item.anchor.sx;
        item.y += anchor.sy - item.anchor.sy;
        item.anchor = anchor;
        next.set(p, item);
        draw(item);
      }
      previous = next;
    }
    return {
      place,
      finish,
      prior: (p: Place) => previous.get(p),
      order: (p: Place) => previous.get(p)?.order ?? Infinity,
    };
  }
  return {
    begin,
    get animating() {
      return animating;
    },
  };
}
