import type { Place, Rect } from "./types.ts";
import type { Lettering, NameSprites, Sprite } from "./nameSprites.ts";
import { batch } from "./cityMesh.ts";
import { nameSprites } from "./nameSprites.ts";

// How the names of the map are kept apart from each other, and how they are
// written once their places are known. Which names there are and where each
// would like to stand is decided in mapRender.ts.

// The room a name has been given.
export interface Room extends Rect {
  // Nothing where the name is that of a group of districts.
  p: Place | null;
  // How much room is kept free around it.
  near: number;
}
// The room round a name of a selection that no other name may enter, in
// pixels up and down; to the sides it is twice as much.
export const CLEAR = 24;

// The names already placed in a frame, filed under the squares they touch, so
// that a new one is weighed against its neighbours and not against every name
// on the page.
export function placedNames() {
  // The side of a square in pixels, and more squares than a window is high.
  const SIDE = 64,
    COLUMN = 4096;
  const taken = new Map<number, Room[]>();
  return {
    // Whether a name would lie on another. `apart` says that it also has to
    // stay out of the room kept free around that one.
    crowded(label: Room, apart: boolean) {
      const x0 = Math.floor((label.x - 2 * CLEAR) / SIDE),
        x1 = Math.floor((label.x + label.w + 2 * CLEAR) / SIDE),
        y0 = Math.floor((label.y - CLEAR) / SIDE),
        y1 = Math.floor((label.y + label.h + CLEAR) / SIDE);
      for (let cy = y0; cy <= y1; cy++)
        for (let cx = x0; cx <= x1; cx++) {
          const list = taken.get(cx * COLUMN + cy);
          if (!list) continue;
          for (const b of list) {
            const gap = apart ? b.near : 0;
            if (
              b.x - 2 * gap < label.x + label.w &&
              b.x + b.w + 2 * gap > label.x &&
              b.y - gap < label.y + label.h &&
              b.y + b.h + gap > label.y
            )
              return true;
          }
        }
      return false;
    },
    keep(label: Room) {
      const x1 = Math.floor((label.x + label.w) / SIDE),
        y1 = Math.floor((label.y + label.h) / SIDE);
      for (let cy = Math.floor(label.y / SIDE); cy <= y1; cy++)
        for (let cx = Math.floor(label.x / SIDE); cx <= x1; cx++) {
          const key = cx * COLUMN + cy,
            list = taken.get(key);
          if (list) list.push(label);
          else taken.set(key, [label]);
        }
    },
  };
}

// A name as it is written in a frame.
export interface Item extends Lettering {
  // How much larger than its sprite it is shown.
  stretch: number;
  // How near the camera the building under it stands, or less than nothing
  // for a name that nothing can stand in front of.
  near: number;
  x: number;
  y: number;
  // How strongly it shows where it has its place, and how strongly in this
  // frame, in which it may be on its way in or out.
  alpha: number;
  strength: number;
  sprite?: Sprite | null;
}
// The names of a frame in rows, and the sheet they are cut from, for the GPU
// to draw (cityNames.ts).
export type Written = ReturnType<typeof batch> & {
  sheet?: HTMLCanvasElement;
  fresh?: NameSprites["fresh"];
};
// Letters of one size and kind, and how wide the names set in them are.
interface Face {
  font: string;
  spacing: string;
  widths: Map<string, number>;
}
export function nameWriter(ctx: CanvasRenderingContext2D) {
  let sprite = nameSprites();
  const written: Written = batch(12);
  // Setting a font and measuring a name are the dearest things a frame asks
  // of the canvas, and the same names are asked for frame after frame.
  const faces = new Map<number, Face>();
  let measured = 0;
  // The letters of a size in pixels, which goes in halves. `spaced` are the
  // capitals of a piece of ground.
  function face(size: number, bold: boolean, spaced: boolean) {
    const key = 4 * 2 * size + (bold ? 2 : 0) + (spaced ? 1 : 0);
    let found = faces.get(key);
    if (!found)
      faces.set(
        key,
        (found = {
          font: `${bold ? 600 : 500} ${size.toFixed(1)}px system-ui`,
          spacing: spaced ? (size * 0.11).toFixed(2) + "px" : "0px",
          widths: new Map(),
        }),
      );
    return found;
  }
  function measure({ font, spacing, widths }: Face, name: string) {
    let width = widths.get(name);
    if (width === undefined) {
      if (++measured > 20000) {
        faces.clear();
        measured = 0;
      }
      ctx.font = font;
      ctx.letterSpacing = spacing;
      widths.set(name, (width = ctx.measureText(name).width));
    }
    return width;
  }
  // The names of this frame.
  const writing: Item[] = [];
  function direct(item: Item) {
    const { x, y } = item;
    ctx.globalAlpha = item.strength;
    ctx.font = item.font;
    ctx.letterSpacing = item.spacing;
    ctx.lineWidth = item.line;
    ctx.strokeStyle = "#101820e6";
    ctx.fillStyle = item.fill;
    ctx.strokeText(item.name, x, y);
    ctx.fillText(item.name, x, y);
  }
  // Writes the names of the frame: for the GPU where it draws them, and else
  // here. They are all painted on the sheet before the first is copied from
  // it, so that the sheet is not changed between copies.
  function paint(forGpu: boolean) {
    const ratio = ctx.getTransform?.()?.a || 1;
    for (const item of writing) item.sprite = sprite(item, ratio);
    // A sheet that filled up on the way was wiped: ask once more for the
    // names that were on it, and draw directly what still does not fit.
    for (const item of writing)
      if (item.sprite && !sprite.holds(item.sprite))
        item.sprite = sprite(item, ratio);
    for (const item of writing)
      if (item.sprite && !sprite.holds(item.sprite)) item.sprite = null;
    written.clear();
    written.sheet = sprite.sheet;
    written.fresh = sprite.fresh;
    // Whole device pixels, or the copy would soften the letters.
    const whole = (v: number) => Math.round(v * ratio) / ratio;
    for (const item of writing) {
      const { x, y, sprite: from, stretch: k } = item;
      if (!from) direct(item);
      else if (forGpu) {
        // The GPU lays the piece on the page. A name on its way from one size
        // to the next is stretched, and lies between the pixels.
        const left = x - from.margin * k,
          top = y - (from.height * k) / 2;
        written.name(
          k === 1 ? whole(left) : left,
          k === 1 ? whole(top) : top,
          from.width * k,
          from.height * k,
          from.x,
          from.y,
          from.w,
          from.h,
          item.strength,
          item.near,
        );
      } else {
        ctx.globalAlpha = item.strength;
        ctx.drawImage(
          from.sheet,
          from.x,
          from.y,
          from.w,
          from.h,
          whole(x - from.margin),
          whole(y - from.height / 2),
          from.width,
          from.height,
        );
      }
    }
    writing.length = 0;
  }
  return {
    written,
    face,
    measure,
    // Has a name written in this frame, as strongly as `strength` says.
    write(item: Item, strength: number) {
      item.strength = strength;
      writing.push(item);
    },
    paint,
    // What the names are painted with. The city that takes the place of this
    // one goes on with it, and with the names that are on its sheet.
    get sprite() {
      return sprite;
    },
    set sprite(other) {
      sprite = other;
    },
  };
}
