import type { Toned } from "./syntax.ts";
import type { Item, Place, Project, SourceFile, View } from "./types.ts";
import { smooth } from "./smooth.ts";
import { syntax } from "./syntax.ts";

// How the code of a file appears as the view nears it. From `columnZoom` on
// the names of its declarations move to the lines they stand in, at
// `foldedZoom` those lines are readable on a page of their own, and up to the
// zoom at which the whole file is read the bodies and then the lines between
// open up. This works out where that page and each of its lines are, and keeps
// what is under the pointer in its place on the way. The files are drawn in
// projectRender.ts, and their text by the page of the browser.

// What each line of a file is (2 a header, 1 a body, 0 neither), where a
// header is cut off when its body is folded, and how many of each there are
// up to a line.
export interface SourceIndex {
  kind: Uint8Array;
  cuts: Map<number, number>;
  headers: Uint32Array;
  bodies: Uint32Array;
}
// Where the lines of a file are at a zoom.
export interface SourceLayout {
  z: number;
  // How far the bodies are open, and the lines that belong to no declaration.
  body: number;
  context: number;
  // How large the letters are, and how high an open line is in pixels.
  scale: number;
  pitch: number;
  // Of the line with an index: where it begins, how much of its height it has,
  // and where its middle is. And which line is at a height.
  offset(i: number): number;
  weight(i: number): number;
  middle(i: number): number;
  rowAt(px: number): number;
  cuts: Map<number, number>;
  // Where each function opened in place of its call begins, by its path.
  slots: Map<string, number> | null;
  // The height without those functions and with them.
  sourceHeight: number;
  height: number;
}
export interface PanelBox {
  width: number;
  height: number;
  scale: number;
  firstY: number;
  pitch: number;
  layout: SourceLayout;
  top: number;
  left: number;
  // How far the names have come from the map to their lines, and how strongly
  // the text of the page shows.
  travel: number;
  opacity: number;
  // Whether the file is as near as it can be.
  atLimit: boolean;
}
// A file whose code is on the screen. The renderer adds the last two.
export interface Panel {
  p: Place;
  x: number;
  y: number;
  box: PanelBox;
  column?: View;
  accent?: string;
}
export interface Code {
  rows: string[];
  tones: Toned[][];
  // How much wider than a panel its longest line is.
  extraWidth: number;
}
// A line that shows on a page.
export interface CodeLine {
  line: number;
  text: string;
  // The column at which it ends while the body behind it is folded.
  cut: number | undefined;
  top: number;
  // How much of its height it has.
  weight: number;
  opacity: number;
}

export const maxZoom = 380;
// The first reveal follows the symbol column. Only expansion of bodies and
// surrounding lines depends on the full length of the file.
export const columnZoom = 28,
  foldedZoom = columnZoom * 2;
const alignedZoom = columnZoom + (foldedZoom - columnZoom) * 0.6;
const alignment = (z: number) =>
  smooth((z - columnZoom) / (alignedZoom - columnZoom));
// The file a place is in, or is.
const fileOf = (p: Place) => (p.level === 2 ? p.parent : p);
// Whether the view can be led into it: a folder has no code of its own.
const opens = (p: Place | null | undefined): p is Place =>
  (p?.level ?? -1) >= 1;
// The zoom a press on a file or a declaration leads to: first its folded
// code, then all of it.
export function nextCodeZoom(point: Place, z: number) {
  const file = fileOf(point);
  if (file.plain !== false || z >= foldedZoom * 0.9999) return codeZoom(point);
  // Stop within the folded phase, with enough space for a typical signature
  // and legible line spacing even when the file has many declarations.
  const { headers } = (file.sourceIndex ??= indexSource(file));
  const fitWidth = 560 / (2.35 * file.r);
  const fitRows = ((headers[file.lines] + 3) * 18 * 0.8) / (1.58 * file.r);
  return Math.min(
    file.readZoom * 0.46,
    Math.max(foldedZoom, fitWidth, fitRows),
  );
}
// The file is a single source plane in graph coordinates. Its height and
// declaration anchors are available before the source chunk arrives.
export function codeZoom(point: Place) {
  return fileOf(point).readZoom ?? maxZoom;
}

// Index the original lines once. Nested declarations take precedence over
// their enclosing body. Prefix counts give constant-time line coordinates.
function indexSource(file: Place): SourceIndex {
  const n = file.lines,
    kind = new Uint8Array(n),
    cuts = new Map<number, number>();
  // But for the file itself, which is no line of it and all of them.
  const declarations = (file.outline ?? []).filter(
    (o: Item) =>
      o.kind !== "file" &&
      (o.key ||
        o.classKey ||
        o.symbolKey ||
        o.kind === "impl" ||
        o.kind === "method"),
  );
  for (const o of declarations) {
    const [first, last, col] = o.signature ?? [o.line, o.line];
    if (!Number.isFinite(first) || !Number.isFinite(last)) continue;
    kind.fill(2, first - 1, last);
    if (col != null) cuts.set(last, Math.max(cuts.get(last) ?? 0, col));
    if (o.key || o.kind === "value" || o.kind === "type") {
      for (let i = last; i < o.end && i < n; i++) if (!kind[i]) kind[i] = 1;
    } else if (o.end > last && o.end <= n) kind[o.end - 1] = 1;
  }
  for (const p of file.children)
    if (!p.whole && Number.isFinite(p.line)) kind[p.line - 1] = 2;
  const headers = new Uint32Array(n + 1),
    bodies = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) {
    headers[i + 1] = headers[i] + Number(kind[i] === 2);
    bodies[i + 1] = bodies[i] + Number(kind[i] === 1);
  }
  return { kind, cuts, headers, bodies };
}

// Where the lines of a file are at a zoom. At full size a line is 18 pixels
// high. A page has 1.58 times the radius of its file for its height and 2.35
// times for its width.
export function sourceLayout(file: Place, z: number): SourceLayout {
  if (file.layout?.z === z) return file.layout;
  const { kind, cuts, headers, bodies } = (file.sourceIndex ??=
    indexSource(file));
  const n = file.lines,
    zoom = z / file.readZoom;
  const body = headers[n] ? smooth((zoom - 0.48) / 0.28) : 1;
  const context = headers[n] ? smooth((zoom - 0.76) / 0.24) : 1;
  const total =
    headers[n] + bodies[n] * body + (n - headers[n] - bodies[n]) * context;
  // The folded type size is based on declarations, never on a changing
  // row count. Otherwise revealing bodies can shrink the text while zooming in.
  const foldedRows = headers[n] || n;
  const capacity = (1.58 * file.r) / (18 * (foldedRows + 3));
  const scale = Math.max(zoom, Math.min(0.8, capacity * z));
  const pitch = 18 * scale;
  const weight = (i: number) =>
    kind[i] === 2 ? 1 : kind[i] === 1 ? body : context;
  // Keep the original file origin fixed. An invocation adds space only
  // after its call expression, in evaluation order.
  const inserts: { end: number; extra: number }[] = [];
  const opened = file.invocations?.size ? [...file.invocations] : null,
    slots = opened && new Map<string, number>();
  let extra = 0;
  if (opened)
    for (const [id, { end, height }] of opened.sort(
      ([a], [b]) => Number(a.slice(2)) - Number(b.slice(2)),
    )) {
      slots!.set(id, baseOffset(end) + extra);
      extra += height * scale * body;
      inserts.push({ end, extra });
    }
  function offset(i: number) {
    let low = 0,
      high = inserts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (inserts[mid].end <= i) low = mid + 1;
      else high = mid;
    }
    return baseOffset(i) + (low ? inserts[low - 1].extra : 0);
  }
  function baseOffset(i: number) {
    return (
      pitch *
      (headers[i] + bodies[i] * body + (i - headers[i] - bodies[i]) * context)
    );
  }
  function rowAt(px: number) {
    let low = 0,
      high = n;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (offset(mid + 1) <= px) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  const middle = (i: number) => offset(i) + (weight(i) * pitch) / 2;
  return (file.layout = {
    z,
    body,
    context,
    scale,
    pitch,
    offset,
    weight,
    middle,
    rowAt,
    cuts,
    slots,
    sourceHeight: pitch * total,
    height: pitch * total + extra,
  });
}

// How high a declaration stands on the map at a zoom: in the column of the
// symbols at first, and in its own line once the file is open.
export function sourceY(p: Place, z: number) {
  if (p.level !== 2 || !Number.isFinite(p.line) || z <= columnZoom) return p.y;
  const file = p.parent;
  const layout = sourceLayout(file, z);
  const t = alignment(z);
  const y = file.y + (layout.middle(p.line - 1) - layout.sourceHeight / 2) / z;
  return p.y + t * (y - p.y);
}

// Lines closer than this many pixels are thinned out (`visibleRows`).
const CLOSEST = 0.2;
// The lines of a file that lie on its page. Their `top` is in pixels at full
// size, from below the head of the page, which is 30 pixels high.
//
// Every line is made of several elements, and a file of two hundred thousand
// lines can lie on its page as a whole. Where many lines share a pixel only every
// second, fourth or eighth is made, and so on: always by a power of two, so that
// most of those that are made stay while the zoom changes.
export function visibleRows(
  box: Pick<PanelBox, "layout" | "firstY" | "top" | "height" | "scale">,
  code: Pick<Code, "rows">,
) {
  const { layout, firstY, top, height, scale } = box;
  const result: CodeLine[] = [];
  const step = 2 ** Math.max(0, Math.ceil(Math.log2(CLOSEST / layout.pitch)));
  const start = layout.rowAt(Math.max(0, top - firstY));
  const end = top + height - firstY;
  for (let i = start; i < code.rows.length && layout.offset(i) < end;) {
    if (i % step) {
      i += step - (i % step);
      continue;
    }
    const y = layout.offset(i),
      weight = layout.weight(i);
    if (weight > 0.2) {
      const row = code.rows[i],
        cut = layout.cuts.get(i + 1);
      result.push({
        line: i + 1,
        text: row,
        cut,
        top: (firstY - top + y) / scale - 30,
        weight,
        opacity: smooth((weight - 0.2) / 0.7),
      });
    }
    i = weight ? i + 1 : Math.max(i + 1, layout.rowAt(y));
  }
  return result;
}

// During the handoff the name moves away from the pointer. Re-hitting
// the map between wheel events would replace that line with its file center.
export function transitionAnchor(
  view: View,
  target: Place | null | undefined,
  previous: Place | null | undefined,
  picked: Place | null | undefined,
  w: number,
  h: number,
) {
  if (view.z < columnZoom * 0.9999 || view.z >= foldedZoom) return target;
  const file = target && fileOf(target);
  for (const p of [previous, picked]) {
    if (p?.level !== 2 || !Number.isFinite(p.line)) continue;
    if (file?.level === 1 && file !== p.parent && target?.level === 2) continue;
    const x = view.x + p.parent.x * 1.4 * view.z,
      y = view.y + sourceY(p, view.z) * view.z;
    if (x < 0 || x > w || y < 0 || y > h) continue;
    const centered = Math.abs(x - w / 2) < 2 && Math.abs(y - h / 2) < 2;
    if (
      centered ||
      (file === p.parent &&
        (target?.level === 1 || (p === previous && view.z > columnZoom)))
    )
      return p;
  }
  return target;
}

// Pull the file onto the center axis as labels move into the source.
// Once reading, preserve the center line and its fractional pixel offset.
export function centerCode(
  view: View,
  goal: View,
  anchor: Place | null | undefined,
  w: number,
  h: number,
) {
  if (!opens(anchor) || goal.z < columnZoom) return goal;
  const file = fileOf(anchor);
  const start = alignment(view.z),
    end = alignment(goal.z);
  const pinned = {
    x: view.x + file.x * 1.4 * (view.z - goal.z),
    y:
      view.y +
      sourceY(anchor, view.z) * view.z -
      sourceY(anchor, goal.z) * goal.z,
    z: goal.z,
  };
  if (end < start) return pinned;
  const t = start === 1 ? 1 : (end - start) / (1 - start);
  const x = w / 2 - file.x * 1.4 * goal.z;
  let y = h / 2 - sourceY(anchor, goal.z) * goal.z;
  if (start === 1) y += view.y + sourceY(anchor, view.z) * view.z - h / 2;
  // Once alignment starts, pointer drift must not pan the file a
  // second time underneath the name sliding toward its declaration.
  const base = view.z >= columnZoom ? pinned : goal;
  return {
    x: base.x + (x - base.x) * t,
    y: base.y + (y - base.y) * t,
    z: goal.z,
  };
}

// Interpolate around the declaration, compensating for its move from
// source-order spacing to real line spacing during semantic zoom.
export function cameraStep(
  view: View,
  goal: View,
  t: number,
  anchor: Place | null | undefined,
) {
  const z = view.z + (goal.z - view.z) * t;
  // Finish centering by the first frame of actual code even if a large
  // pinch takes the target far beyond the label-to-code transition.
  let pan = t;
  if (opens(anchor) && view.z < alignedZoom && goal.z > view.z) {
    if (view.z >= columnZoom) {
      const remaining = alignment(goal.z) - alignment(view.z);
      if (remaining > 1e-8)
        pan = (alignment(z) - alignment(view.z)) / remaining;
    } else if (goal.z > alignedZoom)
      pan = Math.min(1, (z - view.z) / (alignedZoom - view.z));
  }
  if (!opens(anchor))
    return {
      x: view.x + (goal.x - view.x) * t,
      y: view.y + (goal.y - view.y) * t,
      z,
    };
  const file = fileOf(anchor);
  const screenY = (v: View) => v.y + v.z * sourceY(anchor, v.z);
  const screenX = (v: View) => v.x + v.z * file.x * 1.4;
  return {
    x: (1 - pan) * screenX(view) + pan * screenX(goal) - z * file.x * 1.4,
    y: (1 - pan) * screenY(view) + pan * screenY(goal) - z * sourceY(anchor, z),
    z,
  };
}

// Project both endpoints around the same screen-space anchor. The zoom
// between them controls interpolation only, never the size of either end.
export function transitionViews(view: View, anchor: Place | null | undefined) {
  if (!opens(anchor) || view.z <= columnZoom || view.z >= foldedZoom) return;
  const file = fileOf(anchor);
  const sx = view.x + file.x * 1.4 * view.z;
  const sy = view.y + sourceY(anchor, view.z) * view.z;
  const at = (z: number) => ({
    x: sx - file.x * 1.4 * z,
    y: sy - sourceY(anchor, z) * z,
    z,
  });
  return { file, column: at(columnZoom), code: at(foldedZoom) };
}

// The page of a file in a window, or nothing while it is too far off or out of
// sight. At full size a page is 936 pixels wide, enough for 114 letters.
// `phase` is the zoom of the view itself, which differs from that of `view`
// during the handoff.
export function filePanel(
  file: Place,
  view: View,
  w: number,
  h: number,
  phase = view.z,
): Panel | undefined {
  const { x, y, z } = view;
  const zoom = z / file.readZoom;
  if (z <= columnZoom) return;
  const fullWidth = 936 + extraWidth(file);
  const cx = x + file.x * z * 1.4,
    cy = y + file.y * z;
  // Skip distant files before allocating a layout for the current frame.
  const reach = file.r * z;
  if (
    cx > w + 1.2 * reach ||
    cx + fullWidth * Math.max(1, zoom) < 0 ||
    cy > h + reach ||
    (cy + reach < 0 && !file.invocations?.size)
  )
    return;
  const layout = sourceLayout(file, z);
  const { scale, pitch } = layout;
  // Crop long signatures in narrow files instead of shrinking the type.
  const baseWidth = Math.min(936 * scale, 2.35 * reach);
  const firstY = cy - layout.sourceHeight / 2;
  const left = cx - baseWidth / 2;
  // When the gutter leaves the screen, reveal the rest of wide lines.
  const width =
    baseWidth + Math.min(Math.max(0, -left), fullWidth * scale - baseWidth);
  const top = Math.max(36, firstY - 36 * scale);
  // Leave the selection controls below the text, including on short screens.
  const bottom = Math.min(
    h - Math.min(108, h * 0.18),
    firstY + layout.height + 8 * scale,
  );
  if (left > w - 16 || left + width < 16 || bottom - top < 36 * scale) return;
  // Mount early for text measurement. Move names first, then expose the
  // syntax around them once both renderers agree on the same position.
  const exposure =
    smooth((bottom - top - 36 * scale) / (8 * scale)) *
    smooth(Math.min(w - left, left + width) / 36);
  const box = {
    width,
    height: bottom - top,
    scale,
    firstY,
    pitch,
    layout,
    top,
    left,
    // Even on a clipped edge the DOM must not appear until the canvas
    // boundary has reached the same four sides.
    travel: alignment(phase) * smooth(2 * exposure),
    opacity:
      smooth((phase - alignedZoom) / (foldedZoom - alignedZoom)) *
      smooth(2 * exposure - 1),
    atLimit: zoom >= 0.9999,
  };
  return { p: file, x: left + width / 2, y: (top + bottom) / 2, box };
}

// The view in which a file that stands elsewhere by now has its page where the
// page was: the lines keep their size and the first of them its place.
export function samePage({ p, box }: Panel, view: View, file: Place): View {
  const z = (view.z * file.readZoom) / p.readZoom;
  return {
    x: view.x + 1.4 * (p.x * view.z - file.x * z),
    y: box.firstY + sourceLayout(file, z).sourceHeight / 2 - file.y * z,
    z,
  };
}

// Keep the line under the pointer stable even inside a long method.
export function lineAnchor<T extends Place | null | undefined>(
  target: T,
  panels: Panel[],
  x: number,
  y: number,
): T {
  if (!target) return target;
  const file = fileOf(target);
  const box = panels.find((panel) => panel.p === file)?.box;
  if (
    !box ||
    box.opacity < 0.5 ||
    x < box.left ||
    x > box.left + box.width ||
    y < Math.max(box.firstY, box.top + 29 * box.scale) ||
    y > box.top + box.height
  )
    return target;
  const index = box.layout.rowAt(y - box.firstY);
  if (index >= file.lines) return target;
  // The reading line can belong to a different declaration than the
  // pointer hit. Use its own column position when zooming back out.
  let owner: Place | undefined;
  for (const child of file.children) {
    if (child.line > index + 1) break;
    owner = child;
  }
  // Of a declaration it has what an anchor is asked for.
  return {
    level: 2,
    parent: file,
    line: index + 1,
    y: owner?.y ?? target.y,
  } as T & Place;
}

// The declaration, or the file, that lies under a point of a page. The names
// begin 54 pixels from its left edge and a letter is 7.23 wide.
export function panelHit(panel: Panel, x: number, y: number) {
  const { box, p: file } = panel;
  if (
    x < box.left ||
    x > box.left + box.width ||
    y < box.top ||
    y > box.top + box.height
  )
    return null;
  if (y < box.top + 29 * box.scale) return file;
  const line = 1 + box.layout.rowAt(y - box.firstY);
  let hit = file;
  for (const p of file.children) {
    if (p.line > line) break;
    if (p.line <= line && line < p.line + p.lines) {
      if (
        p.line === line &&
        hit.line === line &&
        x < box.left + (54 + 7.23 * (p.column - 1)) * box.scale
      )
        continue;
      hit = p;
    }
  }
  return hit;
}

// How much wider than a page the longest line is of a file and of the functions
// opened in it.
function extraWidth(file: Place) {
  let extra = file.extraWidth ?? 0;
  for (const { width } of file.invocations?.values() ?? [])
    extra = Math.max(extra, width - 936);
  return extra;
}

// Tells a file how much room a function takes that was opened in place of its
// call, and says whether that is news.
export function sizeInvocation(
  file: Place,
  id: string,
  end: number,
  height: number,
  width = 0,
) {
  const sizes = (file.invocations ??= new Map());
  const old = sizes.get(id);
  if ((old?.height ?? 0) === height && (old?.width ?? 0) === width)
    return false;
  if (height) sizes.set(id, { end, height, width });
  else sizes.delete(id);
  file.layout = null;
  return true;
}

// The text of a file, cut into lines and coloured once.
const files = new WeakMap<SourceFile, Code>();
export async function fileSource(
  project: Project,
  point: { id: string; extraWidth?: number },
): Promise<Code> {
  const file = project.byPath.get(point.id);
  if (!file || file.unavailable)
    throw new Error("The source of " + point.id + " is not available");
  if (file.source == null) await project.load!(file);
  if (!files.has(file)) {
    const rows = file.source!.split("\n");
    // A newline at the end begins no further line.
    if (!rows.at(-1)) rows.pop();
    // A tab takes up to four columns, and a letter of Chinese, Japanese or
    // Korean nearly two.
    const columns = rows.reduce(
      (max, row) =>
        Math.max(
          max,
          row.replace(/[\t\u1100-\uffff]/g, (c) => (c === "\t" ? "    " : "  "))
            .length,
        ),
      0,
    );
    files.set(file, {
      rows,
      tones: syntax(file.path, file.source!),
      extraWidth: Math.max(0, 80 + columns * 7.5 - 936),
    });
  }
  // The same file is another place in the city of another commit, and that
  // place has to be told as well.
  const code = files.get(file)!;
  point.extraWidth = code.extraWidth;
  return code;
}
