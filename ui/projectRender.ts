import type {
  Building,
  Camera,
  Color,
  Link,
  Model,
  Place,
  View,
} from "./types.ts";
import type { Focus, Paint } from "./projectFocus.ts";
import type { Panel } from "./projectCode.ts";
import type { Spot } from "./graphLabels.ts";
import { cityCamera, depth, symbolZoom } from "./cityCamera.ts";
import { tileRenderer } from "./mapRender.ts";
import { projectFocus, focusTransition } from "./projectFocus.ts";
import { graphLabels, labelStrength, rankedNames } from "./graphLabels.ts";
import {
  best,
  displayBudget,
  selectVisible,
  stableVisibility,
} from "./prominence.ts";
import {
  columnZoom,
  filePanel,
  panelHit,
  sourceY,
  transitionViews,
} from "./projectCode.ts";
import { smooth } from "./smooth.ts";

// Draws the map's own canvas, over the picture of the city: the city's names
// and outlines first (mapRender.ts), then, as the view nears, the symbols of
// its files, the links between them and their names, down to the empty page
// the code of a file is shown on. The code itself is text on the page of the
// browser. It also says what lies under the pointer.

// The symbols of one file, by their place in the list of all, and the
// ground they take.
interface Group {
  at: number[];
  // How far outside the window they may lie and still belong to a file that
  // is partly inside it.
  pad: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}
// The room a name takes on the screen: its left, right, top and bottom.
interface Room {
  l: number;
  r: number;
  t: number;
  b: number;
}
interface Label extends Room {
  p: Place;
}
// The chosen symbol, kept where it is while the others draw together.
interface Pin extends Spot {
  size: number;
  point: Place;
}

const nodeColor = (
  p: Place,
  focus: Place | undefined,
  near: Map<Place, Color>,
) =>
  p === focus ? "#ffffff" : (near.get(p) ?? (p.degree ? "#afb9c3" : "#62666a"));
// How large a symbol is drawn: as large as the ground it has, up to a size that
// grows a little with the number of its links and with the zoom.
const radius = (p: Place, z: number) =>
  Math.max(
    1.3,
    Math.min(
      p.r * z * 0.77,
      (p.level === 0 ? 3.5 : 2) +
        Math.log2(1 + p.degree) * 0.7 +
        Math.min(3, z / 12),
    ),
  );
const tau = 2 * Math.PI;
// How strongly the symbols show at a zoom. They come in over one doubling.
export function symbolOpacity(z: number) {
  return smooth(Math.log2(depth(z) / symbolZoom));
}
// The symbols of a city, by the file they are in, with the ground each
// group of them takes. A large city has tens of thousands, of which a
// window shows those of a few files: a frame asks the files first.
function groups(points: Place[]) {
  const found = new Map<Place, Group>();
  for (let i = 0; i < points.length; i++) {
    const { parent, x, y } = points[i];
    let group = found.get(parent);
    if (!group)
      found.set(
        parent,
        (group = {
          at: [],
          pad: (parent?.r ?? 0) * 2,
          left: Infinity,
          right: -Infinity,
          top: Infinity,
          bottom: -Infinity,
        }),
      );
    group.at.push(i);
    group.left = Math.min(group.left, x * 1.4);
    group.right = Math.max(group.right, x * 1.4);
    group.top = Math.min(group.top, y);
    group.bottom = Math.max(group.bottom, y);
  }
  return [...found.values()];
}
// Puts a line between two symbols in the path, and says whether it is an arc:
// one within a file runs to the left of the column its symbols stand in.
function edge(ctx: CanvasRenderingContext2D, a: Place, b: Place) {
  ctx.moveTo(a.sx, a.sy);
  if (a.level === 2 && a.parent === b.parent) {
    const bend = Math.min(100, 12 + Math.abs(a.sy - b.sy) * 0.38);
    ctx.bezierCurveTo(a.sx - bend, a.sy, b.sx - bend, b.sy, b.sx, b.sy);
    return true;
  }
  ctx.lineTo(b.sx, b.sy);
  return false;
}
// Whether there is room for a name among the pages of code, the symbols
// `nodes` and the names already placed, `taken`, which grows as they are. The
// symbols are filed under bands of the screen 32 pixels high, so that a name is
// weighed only against those beside it.
function roomForNames(panels: Panel[], nodes: Place[], taken: Label[]) {
  // Reserve the readable code area before trying alternate label positions.
  const cards = panels
    .filter((p) => p.box.travel > 0.96)
    .map(({ p, x, y, box }) => {
      const half = box.height / 2;
      return {
        l: x - box.width / 2,
        r: x + box.width / 2,
        t: y - half,
        b: y + half,
      };
    });
  const rows = new Map<number, Place[]>();
  for (const p of nodes) {
    if (p.k < 0.1 || p.size < 2 || p.card?.travel) continue;
    const band = Math.floor(p.sy / 32);
    if (!rows.has(band)) rows.set(band, []);
    rows.get(band)!.push(p);
  }
  // Whether a name lies on no symbol but its own.
  function clearOfNodes(rect: Label) {
    for (
      let row = Math.floor((rect.t - 18) / 32);
      row <= Math.floor((rect.b + 18) / 32);
      row++
    ) {
      for (const p of rows.get(row) ?? []) {
        if (p === rect.p) continue;
        if (
          rect.l < p.sx + p.size &&
          rect.r > p.sx - p.size &&
          rect.t < p.sy + p.size &&
          rect.b > p.sy - p.size
        )
          return false;
      }
    }
    return true;
  }
  // Whether a name lies on no page of code and on no other name. One that was
  // there before (`settled`) keeps its place with a little less space round
  // it than a new one needs.
  function available(rect: Room, settled: boolean) {
    const inset = settled ? 1.5 : 0;
    const overlaps = (q: Room) =>
      rect.l + inset < q.r &&
      rect.r - inset > q.l &&
      rect.t + inset < q.b &&
      rect.b - inset > q.t;
    return !cards.some(overlaps) && !taken.some(overlaps);
  }
  return { available, clearOfNodes };
}
// Every frame has its own number, for a symbol to know whether it was
// placed in it.
let stamp = 0;

// `shapes` are its buildings (`buildingsOf`), where they have been made.
export function projectRenderer(
  ctx: CanvasRenderingContext2D,
  model: Model,
  shapes?: Building[],
) {
  const tiles = tileRenderer(ctx, model, shapes);
  const drawn = new Set<Place>();
  const visibility = stableVisibility();
  const names = graphLabels(ctx);
  const resolve = projectFocus();
  const lighting = focusTransition();
  // The files whose code shows in the last frame, the symbols and names in it
  // that the pointer may find, and the selection as the symbols have it.
  let pin: Pin | null | undefined,
    codeFocus: Focus | null | undefined,
    symbols: Group[] | undefined;
  // The symbols that may be on screen, in the order of their level: those
  // of every file whose own reach on the ground around it, or what its
  // symbols cover through the camera, meets the window.
  function around(
    points: Place[],
    { x, y, z }: View,
    w: number,
    h: number,
    camera: Camera,
  ) {
    const { a, b, c, d, tx, ty } = camera,
      at: number[] = [];
    for (const g of (symbols ??= groups(points))) {
      const left = x + g.left * z,
        right = x + g.right * z,
        top = y + g.top * z,
        bottom = y + g.bottom * z,
        pad = g.pad * z + 1;
      if (right < -pad || left > w + pad || bottom < -pad || top > h + pad) {
        const mx = (left + right) / 2,
          my = (top + bottom) / 2,
          rx = (right - left) / 2,
          ry = (bottom - top) / 2,
          sx = a * mx + c * my + tx,
          sy = b * mx + d * my + ty,
          px = Math.abs(a) * rx + Math.abs(c) * ry + 13,
          py = Math.abs(b) * rx + Math.abs(d) * ry + 13;
        if (sx + px < 0 || sx - px > w || sy + py < 0 || sy - py > h) continue;
      }
      for (const i of g.at) at.push(i);
    }
    return Array.from(Uint32Array.from(at).sort(), (i) => points[i]);
  }
  let panels: Panel[] = [],
    hits: Place[] = [],
    labels: Label[] = [];
  function hit(x: number, y: number) {
    for (const panel of panels) {
      if (panel.box.opacity < 0.35) continue;
      const hit = panelHit(panel, x, y);
      if (hit) return hit;
    }
    if (pin && Math.hypot(pin.sx - x, pin.sy - y) < 5) return pin.point;
    const label = labels.find(
      (b) => x >= b.l && x <= b.r && y >= b.t && y <= b.b,
    );
    if (label) return label.p;
    let nearest = null,
      min = Infinity;
    for (const p of hits) {
      const d = (p.sx - x) ** 2 + (p.sy - y) ** 2;
      if (d < min && d < Math.max(p.size + 3, p.k < 0.08 ? 3 : 7) ** 2) {
        min = d;
        nearest = p;
      }
    }
    return nearest ?? tiles.hit(x, y);
  }
  // The files whose code shows at this zoom, each on its page, left in `panels`,
  // and how far the floor of a district has gone out for the page
  // that has gone farthest there.
  function openPages(view: View, w: number, h: number, anchor: Place | null) {
    const { z } = view;
    const pageByFile = new Map<Place, Panel>(),
      folderTravel = new Map<Place, number>();
    if (z > columnZoom) {
      const planes = transitionViews(view, anchor);
      for (const file of model.files.values()) {
        if (file.absent) continue;
        const moving = planes?.file === file;
        const panel: Panel | undefined = filePanel(
          file,
          moving ? planes.code : view,
          w,
          h,
          z,
        );
        if (!panel) continue;
        if (moving) panel.column = planes.column;
        pageByFile.set(file, panel);
        panels.push(panel);
        folderTravel.set(
          file.parent,
          Math.max(folderTravel.get(file.parent) ?? 0, panel.box.travel),
        );
      }
    }
    return { pageByFile, folderTravel };
  }
  // The empty pages, under the code that arrives on them as part of the page.
  // Those of what is chosen, or pointed at, have a paler edge.
  function drawPages(ancestors: Set<Place>) {
    for (const { p, box: b } of panels) {
      if (!b.travel || b.opacity === 1) continue;
      ctx.save();
      const { x, y, w, h } = p.screen;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 4 * b.scale * b.travel);
      ctx.fillStyle = "#1c1c1c";
      ctx.globalAlpha = b.travel;
      ctx.fill();
      ctx.strokeStyle = ancestors.has(p) ? "#89929a" : "#454545";
      ctx.lineWidth = b.scale;
      ctx.stroke();
      // Establish the gutter before the line numbers and syntax arrive.
      ctx.globalAlpha = smooth((b.travel - 0.92) / 0.08);
      ctx.strokeStyle = "#303030";
      const gutter = x + 44 * b.scale,
        header = b.top + 30 * b.scale;
      ctx.beginPath();
      ctx.moveTo(x, header);
      ctx.lineTo(x + w, header);
      if (gutter < x + w) {
        ctx.moveTo(gutter, header);
        ctx.lineTo(gutter, b.top + b.height);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  // The links between the symbols in general, as quiet lines.
  function drawLinks(
    links: Link[],
    presence: Map<Place, number>,
    alpha: number,
  ) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#41474d";
    for (const { a, b } of links) {
      // Fade a link with the less visible endpoint.
      ctx.globalAlpha =
        alpha *
        Math.min(presence.get(a)!, presence.get(b)!) *
        (1 - Math.max(a.card?.travel ?? 0, b.card?.travel ?? 0));
      ctx.beginPath();
      if (Math.max(a.k, b.k) < 0.16) continue;
      if (a === b) {
        ctx.moveTo(a.sx + 7, a.sy - 6);
        ctx.arc(a.sx, a.sy - 6, 7, 0, tau);
        ctx.stroke();
        continue;
      }
      edge(ctx, a, b);
      ctx.stroke();
    }
  }
  // The links of what is chosen, each with an arrow to what is depended on.
  function drawSelected(
    { edges, reciprocal }: Focus,
    included: Set<Place>,
    paint: Paint,
    alpha: number,
  ) {
    for (const [arc, color] of edges) {
      if (!included.has(arc.a) || !included.has(arc.b)) continue;
      const edgeStyle = paint("edge", arc, color);
      ctx.strokeStyle = ctx.fillStyle = edgeStyle.color;
      // Only a link with a code panel endpoint transfers to the text overlay.
      ctx.globalAlpha =
        alpha *
        edgeStyle.alpha *
        (1 - Math.max(arc.a.card?.opacity ?? 0, arc.b.card?.opacity ?? 0));
      if (!ctx.globalAlpha) continue;
      const { weight, inheritance } = arc;
      const a = arc.a;
      const b = arc.b;
      const dx = b.sx - a.sx,
        dy = b.sy - a.sy,
        len = Math.hypot(dx, dy);
      ctx.lineWidth = Math.min(2.6, 1.1 + 0.34 * Math.log2(weight));
      ctx.beginPath();
      if (!len) {
        ctx.arc(a.sx, a.sy - 6, 7, 0, tau);
        ctx.stroke();
        continue;
      }
      let u = dx / len,
        v = dy / len;
      if (reciprocal.has(arc)) {
        // Offset each direction to the left of its own travel vector.
        const bend = Math.min(18, len * 0.22);
        const cx = (a.sx + b.sx) / 2 - v * bend,
          cy = (a.sy + b.sy) / 2 + u * bend;
        ctx.moveTo(a.sx, a.sy);
        ctx.quadraticCurveTo(cx, cy, b.sx, b.sy);
        const tangent = Math.hypot(b.sx - cx, b.sy - cy);
        u = (b.sx - cx) / tangent;
        v = (b.sy - cy) / tangent;
      } else if (edge(ctx, a, b)) {
        u = 1;
        v = 0;
      }
      ctx.stroke();
      if (len < 22) continue;
      const inset = b.card
        ? Math.min(
            b.card.width / 2 / Math.abs(u),
            b.card.height / 2 / Math.abs(v),
          ) * b.card.opacity
        : 0;
      const offset = Math.max(b.size, inset) + 1;
      const tx = b.sx - u * offset,
        ty = b.sy - v * offset;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - u * 6 - v * 3, ty - v * 6 + u * 3);
      ctx.lineTo(tx - u * 6 + v * 3, ty - v * 6 - u * 3);
      if (inheritance) {
        ctx.closePath();
        ctx.save();
        ctx.fillStyle = "#1c1c1c";
        ctx.fill();
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.restore();
      } else ctx.fill();
    }
  }
  // The symbols themselves: a diamond for a value, a square for any other
  // declaration and a dot for a function.
  function drawNodes(
    marks: Place[],
    presence: Map<Place, number>,
    { focus, near }: Focus,
    paint: Paint,
    alpha: number,
  ) {
    for (const p of marks) {
      const strong = near.has(p) || focus === p;
      if (p.k <= 0.05 && !strong) continue;
      if (p.card?.opacity === 1) continue;
      p.size = Math.max(strong ? 2.2 : 1, p.size) * (1 - (p.card?.travel ?? 0));
      const style = paint(
        "node",
        p,
        nodeColor(p, focus, near),
        focus && !strong ? 0.34 : 1,
      );
      ctx.globalAlpha =
        alpha * style.alpha * (1 - (p.card?.travel ?? 0)) * presence.get(p)!;
      ctx.fillStyle = style.color;
      ctx.beginPath();
      if (p.declaration?.kind === "value") {
        const r = p.size * 1.2;
        ctx.moveTo(p.sx, p.sy - r);
        ctx.lineTo(p.sx + r, p.sy);
        ctx.lineTo(p.sx, p.sy + r);
        ctx.lineTo(p.sx - r, p.sy);
        ctx.closePath();
      } else if (p.declaration)
        ctx.rect(p.sx - p.size, p.sy - p.size, 2 * p.size, 2 * p.size);
      else ctx.arc(p.sx, p.sy, p.size, 0, tau);
      ctx.fill();
      if (p === focus) {
        ctx.globalAlpha *= paint("ring", p, null).alpha;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, p.size + 3, 0, tau);
        ctx.stroke();
      }
    }
  }
  function render(
    view: View,
    w: number,
    h: number,
    hover: Place | null | undefined,
    chosen: Place | null | undefined,
    elapsed = Infinity,
    anchor: Place | null = null,
    moving = false,
  ) {
    const { x, y, z } = view;
    const alpha = symbolOpacity(z);
    const camera = cityCamera(z, w, h);
    function project(px: number, py: number, out: Spot = {} as Spot) {
      out.sx = camera.a * px + camera.c * py + camera.tx;
      out.sy = camera.b * px + camera.d * py + camera.ty;
      return out;
    }

    for (const p of drawn) {
      p.visible = false;
      p.card = null;
    }
    drawn.clear();
    panels = [];
    hits = [];
    labels = [];
    const target = chosen ?? hover;
    const { step, paint } = lighting.begin(target, hover, elapsed);
    const emphasis = paint("scene", model, null, target ? 1 : 0).alpha;
    codeFocus = alpha ? resolve(target, 2) : null;
    if (codeFocus)
      codeFocus.emphasis = paint("code", target!, null, target ? 1 : 0).alpha;
    // Keep the selected point at its actual position even as the other
    // endpoints converge on their file or folder.
    pin =
      chosen?.level === 2 && alpha < 1
        ? {
            sx: x + chosen.x * z * 1.4,
            sy: y + chosen.y * z,
            size: 3,
            point: chosen,
          }
        : null;
    if (pin) project(pin.sx, pin.sy, pin);
    const { pageByFile, folderTravel } = openPages(view, w, h, anchor);
    ctx.clearRect(0, 0, w, h);
    tiles.draw(
      view,
      w,
      h,
      target,
      resolve,
      paint,
      alpha,
      hover,
      pageByFile,
      folderTravel,
      moving,
      elapsed,
      !!chosen,
    );
    if (!alpha) {
      if (pin) {
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(pin.sx, pin.sy, 3, 0, tau);
        ctx.fill();
      }
      return;
    }
    const { focus, near, edges } = codeFocus!;
    const budget = displayBudget(w, h);
    const ancestors = new Set<Place>();
    for (
      let p: Place | null | undefined = chosen || hover;
      p && p.level >= 0;
      p = p.parent
    )
      ancestors.add(p);
    const allowance = (total: number) =>
      total - Math.round(total * (1 - alpha));
    const parentPoint = {} as Spot;
    const level = model.levels[2];
    const count = allowance(budget.nodes);
    const frame = ++stamp;
    // Where a symbol is on screen, and whether it is.
    function locate(p: Place) {
      if (p.placed === frame) return p;
      p.placed = frame;
      const px = x + p.x * z * 1.4;
      const py = y + p.y * z;
      const pad = (p.parent?.r ?? 0) * z * 2;
      const close =
        p.level === 2 &&
        px >= -pad &&
        px <= w + pad &&
        py >= -pad &&
        py <= h + pad;
      const panel = close ? pageByFile.get(p.parent) : null;
      if (panel?.column) {
        const start = panel.column;
        p.sx = start.x + p.x * start.z * 1.4;
        p.sy = start.y + p.y * start.z;
      } else {
        project(px, close ? y + sourceY(p, z) * z : py, p);
      }
      const onScreen =
        p.sx >= -12 && p.sx <= w + 12 && p.sy >= -12 && p.sy <= h + 12;
      p.k = onScreen || panel ? 1 : 0;
      return p;
    }
    const candidatesForDisplay = selectVisible(
      around(level.points, view, w, h, camera),
      budget.nodes,
      w,
      h,
      (p: Place) => locate(p).k * level.scores.get(p)! * visibility.weight(p),
    );
    const forced = new Set<Place>();
    if (focus) {
      if (level.scores.has(focus)) forced.add(locate(focus));
      for (const p of near.keys()) if (level.scores.has(p)) locate(p);
      const peers =
        target!.level < 2 && near.size > budget.nodes
          ? best(
              near.keys(),
              budget.nodes,
              (p: Place) => p.k * (level.scores.get(p) ?? 0),
            )
          : near.keys();
      for (const p of peers) if (level.scores.has(p)) forced.add(p);
    }
    const transition = visibility.update(
      candidatesForDisplay,
      count,
      forced,
      elapsed,
    );
    const included = transition.visible;
    // One that was shown and is on its way out may be off the screen by now.
    for (const p of included) locate(p);
    for (const p of transition.fading) locate(p);
    for (const p of included) {
      // Files and their enclosing rim expand from the same projected center.
      if (alpha < 1 && p.level === 2 && p !== pin?.point) {
        const q = p.parent;
        project(x + q.x * z * 1.4, y + q.y * z, parentPoint);
        const dx = parentPoint.sx - p.sx,
          dy = parentPoint.sy - p.sy;
        const t =
          (1 - alpha) *
          (chosen && near.has(p)
            ? 1
            : Math.min(1, 60 / Math.max(1, Math.hypot(dx, dy))));
        p.sx += dx * t;
        p.sy += dy * t;
      }
      drawn.add(p);
      p.visible = true;
    }
    const visible = [...included];

    ctx.globalAlpha = 1;
    drawPages(ancestors);
    const { fading, opacity: presence } = transition;
    const marks = fading.length ? [...visible, ...fading] : visible;
    const candidates: Link[] = [];
    for (const p of visible) {
      for (const arc of p.outgoing) {
        if (
          included.has(arc.b) &&
          !edges.has(arc) &&
          arc.a !== focus &&
          arc.b !== focus
        )
          candidates.push(arc);
      }
    }
    const links = best(
      candidates,
      allowance(budget.edges),
      (arc: Link) => arc.flow,
    );
    for (const p of marks) {
      if (!included.has(p)) drawn.add(p);
      p.card = null;
      p.size = radius(p, z) * Math.sqrt(p.k);
      const panel = pageByFile.get(p.level === 2 ? p.parent : p);
      if (panel) {
        p.card = panel.box;
        if (included.has(p) && near.has(p)) panel.accent = near.get(p);
        if (p.level === 2 && Number.isFinite(p.line)) {
          const { left, scale, travel } = panel.box;
          const inset =
            p.tokenMetrics?.left ??
            54 + 7.23 * Math.max(0, (p.column || 1) - 1);
          const tx = left + inset * scale;
          const start = panel.column;
          p.sx += (tx - p.sx) * travel;
          const flatY = start
            ? panel.box.firstY + panel.box.layout.middle(p.line - 1)
            : y + sourceY(p, z) * z;
          p.sy += (flatY - p.sy) * travel;
          if (
            flatY >= panel.box.top &&
            flatY <= panel.box.top + panel.box.height
          )
            p.k += (1 - p.k) * travel;
        }
      }
    }
    hits = visible;
    const fade =
      1 -
      (panels.length
        ? Math.max(...panels.map((panel) => panel.box.opacity))
        : 0);
    if (fade > 0) {
      const edgeAlpha = alpha * (0.76 - 0.64 * emphasis) * fade;
      drawLinks(links, presence, edgeAlpha);
    }
    if (focus) drawSelected(codeFocus!, included, paint, alpha);
    drawNodes(marks, presence, codeFocus!, paint, alpha);
    if (pin) {
      ctx.globalAlpha = paint("pin", pin.point, null).alpha;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(pin.sx, pin.sy, pin.size, 0, tau);
      ctx.fill();
    }
    const normalFont = "400 12px -apple-system, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    const { place, finish, prior, order } = names.begin(
      elapsed,
      (p: Place) =>
        p.card
          ? { sx: p.sx, sy: p.sy }
          : project(x + p.x * z * 1.4, y + p.y * z),
      step,
    );
    const maxLabels = budget.labels;
    const { available, clearOfNodes } = roomForNames(panels, hits, labels);
    function label(p: Place, priority: boolean, strength = alpha) {
      if (
        p.card?.opacity === 1 ||
        !p.visible ||
        labels.length >= maxLabels ||
        labels.some((q) => q.p === p)
      )
        return;
      ctx.font = normalFont;
      const text = p.name,
        width = ctx.measureText(text).width;
      const travel = p.level === 2 ? (p.card?.travel ?? 0) : 0;
      const gap = Math.max(1, radius(p, z) * Math.sqrt(p.k)) + 3;
      const center = Math.max(3, Math.min(w - width - 3, p.sx - width / 2));
      const positions =
        p.level === 2
          ? [
              [p.sx + gap * (1 - travel), p.sy],
              [p.sx - (gap + width) * (1 - travel), p.sy],
            ]
          : [
              [center, p.sy - gap - 7],
              [center, p.sy + gap + 7],
              [p.sx + gap, p.sy],
              [p.sx - gap - width, p.sy],
            ];
      const old = prior(p);
      const halfHeight = 8 - travel * 4;
      for (const [slot, [left, cy]] of positions.entries()) {
        if (old && old.slot !== slot) continue;
        if (left < 2 || left + width > w - 2 || cy < 8 || cy > h - 8) continue;
        const rect = {
          l: left - 3,
          r: left + width + 3,
          t: cy - halfHeight,
          b: cy + halfHeight,
          p,
        };
        // The code panel owns these names. Do not evict them when the
        // panel reserves its area or when rows compress to line spacing.
        const docking = travel > 0.9 && p.tokenMetrics;
        if (
          !docking &&
          (!available(rect, !!old) || (!priority && !clearOfNodes(rect)))
        )
          continue;
        labels.push(rect);
        place(
          rect,
          left,
          cy,
          slot,
          (priority ? 1 : focus ? 0.58 : 1) * strength,
          priority ? "#ffffff" : "#c2c7cd",
        );
        break;
      }
    }
    const ranks = rankedNames(visible, level.scores);
    if (focus) {
      if (included.has(focus)) label(focus, true);
      for (const p of visible) if (near.has(p)) label(p, true);
    }
    if (hover && hover !== focus && !near.has(hover) && hits.includes(hover))
      label(hover, true);
    const ordinary: { p: Place; strength: number; score: number }[] = [];
    for (const [p, rank] of ranks) {
      const strength = labelStrength(rank, alpha, p.k, z);
      if (!strength) continue;
      // Prefer established placements when priorities are close.
      const score =
        strength * (1 - 0.55 * rank) * (0.48 + 0.52 * Math.sqrt(p.k)) +
        (prior(p)?.visibility ?? 0) * 0.18;
      ordinary.push({ p, strength, score });
    }
    ordinary.sort((a, b) => b.score - a.score || order(a.p) - order(b.p));
    for (const { p, strength } of ordinary) {
      if (labels.length >= maxLabels) break;
      label(p, false, strength);
    }
    finish();
    ctx.globalAlpha = 1;
  }
  return {
    hit,
    render,
    shapes: tiles.shapes,
    attach: tiles.attach,
    arrive: tiles.arrive,
    stand: tiles.stand,
    names: tiles.names,
    wear: tiles.wear,
    get coming() {
      return tiles.coming;
    },
    mark(next: Map<Place, Color>, found: boolean | undefined) {
      tiles.mark(next, found);
      lighting.stir();
    },
    paint: tiles.paint,
    get lively() {
      return tiles.lively;
    },
    get trips() {
      return tiles.trips;
    },
    get codeFocus() {
      return codeFocus;
    },
    get animating() {
      // The symbols and their names are only gone on with while they show. A
      // change of theirs that was cut short waits for them to show again.
      return (
        (!!codeFocus && (names.animating || visibility.animating)) ||
        lighting.animating ||
        tiles.animating
      );
    },
    get panels() {
      return panels;
    },
  };
}
