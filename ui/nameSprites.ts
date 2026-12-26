import type { Color, Rect } from "./types.ts";

// A name as it is to be set.
export interface Lettering {
  name: string;
  font: string;
  spacing: string;
  size: number;
  width: number;
  // The width of the dark edge round the letters.
  line: number;
  fill: Color;
}
// The piece of the sheet a name was painted on, in pixels of the sheet, and
// its size on the page.
export interface Sprite extends Rect {
  // How often the sheet had been wiped when it was painted.
  age: number;
  sheet: HTMLCanvasElement;
  // The room left round the letters for their edge.
  margin: number;
  width: number;
  height: number;
}
export interface NameSprites {
  (item: Lettering, scale: number): Sprite | null;
  holds(made: Sprite): boolean;
  fresh(): Rect | null;
  readonly sheet: HTMLCanvasElement | undefined;
}

// Text with an edge costs more than anything else a frame draws, and a name
// seldom changes. Each one is painted once into a shared sheet and copied from
// there afterwards. A full sheet is wiped and filled again from what is on
// screen. Outside a browser there is no sheet and names are drawn directly.
// The GPU draws the names from its own copy of the sheet (cityNames.ts).
export function nameSprites(side = 2048): NameSprites {
  let sheet: HTMLCanvasElement,
    g: CanvasRenderingContext2D,
    ratio = 0,
    x = 0,
    y = 0,
    shelf = 0,
    age = 0,
    // The part of the sheet painted since it was last asked about.
    fresh: Rect | null = null;
  const found = new Map<string, Sprite>();
  const whole = () => (fresh = { x: 0, y: 0, w: side, h: side });
  // The names stand in rows from the top of the sheet: `x` and `y` are where the
  // next one goes, and `shelf` is how high the row is.
  function sprite(item: Lettering, scale: number): Sprite | null {
    if (typeof document === "undefined") return null;
    if (!sheet || ratio !== scale) {
      sheet ??= document.createElement("canvas");
      sheet.width = sheet.height = side;
      g = sheet.getContext("2d")!;
      ratio = scale;
      found.clear();
      x = y = shelf = 0;
      age++;
      whole();
    }
    const key = [item.font, item.spacing, item.line, item.fill, item.name].join(
      "\n",
    );
    const known = found.get(key);
    if (known) return known;
    const margin = Math.ceil(item.line / 2 + 2),
      width = item.width + 2 * margin,
      height = Math.ceil(item.size * 1.5) + 2 * margin;
    const w = Math.ceil(width * ratio),
      h = Math.ceil(height * ratio);
    if (w > side || h > side) return null;
    if (x + w > side) {
      x = 0;
      y += shelf;
      shelf = 0;
    }
    if (y + h > side) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, side, side);
      found.clear();
      x = y = shelf = 0;
      // What was handed out before this is no longer on the sheet.
      age++;
      whole();
    }
    g.setTransform(ratio, 0, 0, ratio, x, y);
    g.font = item.font;
    g.letterSpacing = item.spacing;
    g.textBaseline = "middle";
    g.lineJoin = "round";
    g.lineWidth = item.line;
    g.strokeStyle = "#101820e6";
    g.fillStyle = item.fill;
    g.strokeText(item.name, margin, height / 2);
    g.fillText(item.name, margin, height / 2);
    const made: Sprite = {
      age,
      sheet,
      x,
      y,
      w,
      h,
      margin,
      width: w / ratio,
      height: h / ratio,
    };
    found.set(key, made);
    if (!fresh) fresh = { x, y, w, h };
    else {
      const right = Math.max(fresh.x + fresh.w, x + w),
        bottom = Math.max(fresh.y + fresh.h, y + h);
      fresh.x = Math.min(fresh.x, x);
      fresh.y = Math.min(fresh.y, y);
      fresh.w = right - fresh.x;
      fresh.h = bottom - fresh.y;
    }
    // A pixel between two names keeps one out of the edge of the other.
    x += w + 1;
    shelf = Math.max(shelf, h + 1);
    return made;
  }
  // Whether a sprite handed out earlier is still what the sheet holds.
  sprite.holds = (made: Sprite) => made.age === age;
  // The sheet, and the part of it painted since this was last asked, for the
  // GPU to keep its copy the same.
  Object.defineProperty(sprite, "sheet", { get: () => sheet });
  sprite.fresh = () => {
    const part = fresh;
    fresh = null;
    return part;
  };
  return sprite as NameSprites;
}
