import type { Panel } from "./projectCode.ts";
import type { Focus } from "./projectFocus.ts";
import type { Link, Place, Point, Site } from "./types.ts";
import { nameAt } from "./inlineCalls.ts";
import { best, displayBudget } from "./prominence.ts";

// Draws the lines that join a name in one piece of open code to a name in
// another, on a canvas over the code. The code is text on the page of the
// browser, so the places of its names are measured there and not computed.

// A file whose code is open: its element on the page, the part of it that
// scrolls, and the code itself.
interface Card {
  rect: DOMRect;
  clip?: DOMRect;
  body: HTMLElement | null;
}
// A name in the code, where it is on the screen.
interface Token {
  left: number;
  right: number;
  y: number;
  card: DOMRect;
}
// One end of a line. `side` is the side of a card it leaves or enters by: 1
// for the right, -1 for the left.
interface End extends Point {
  side?: number;
  token?: Token;
}
interface TokenEnd extends End {
  side: number;
  token: Token;
  color: string;
  arrow: boolean;
  opacity: number;
  scale: number;
}
interface Path {
  start: End;
  end: End;
  color: string;
  opacity: number;
  target: Place;
  scale: number;
  reciprocal: boolean | undefined;
}

// Full-file positions are one-based UTF-16 columns. Call records also
// contain a body-relative offset that must not be used for file panels.
export function sourceToken(
  site: Site | null | undefined,
  call: { name: string } | false | null,
) {
  if (!site) return;
  const [line, column, third] = site;
  return call
    ? { line, col: third - 1, length: call.name.length }
    : { line, col: column - 1, length: third };
}

function tokenRect(row: Element, col: number, length: number) {
  if (!row || col < 0 || !length) return;
  const range = document.createRange(),
    walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let offset = 0,
    started = false;
  for (
    let n = walker.nextNode() as Text | null;
    n;
    n = walker.nextNode() as Text | null
  ) {
    const end = offset + n.length;
    if (!started && col < end) {
      range.setStart(n, col - offset);
      started = true;
    }
    if (started && col + length <= end) {
      range.setEnd(n, col + length - offset);
      return range.getBoundingClientRect();
    }
    offset = end;
  }
}

// Finds where in its line the name of every declaration of the open files is
// set, and how wide. That is kept in the coordinates of the file, before it is
// scaled: measuring the letters themselves accounts for the line numbers, tabs,
// characters of other scripts and the font of the reader. Tells whether
// anything was measured.
function measureNames(cards: Map<string | undefined, Card>, panels: Panel[]) {
  let measured = false;
  for (const { p: file, box } of panels) {
    const card = cards.get(file.id);
    if (!box || box.opacity === 1 || !card?.body) continue;
    const rows = new Map(
      Array.from(
        card.body.querySelectorAll<HTMLElement>("[data-line]"),
        (row): [number, HTMLElement] => [Number(row.dataset.line), row],
      ),
    );
    if (!rows.size) continue;
    const font = getComputedStyle(card.body).fontFamily;
    for (const p of file.children) {
      if (p.tokenMetrics || !p.column) continue;
      const row = rows.get(p.line),
        col = p.column - 1;
      if (!row || row.textContent!.slice(col, col + p.name.length) !== p.name)
        continue;
      const rect = tokenRect(row, col, p.name.length);
      if (!rect?.width) continue;
      p.tokenMetrics = {
        left: (rect.left - card.rect.left) / box.scale,
        width: rect.width / box.scale,
        font,
      };
      measured = true;
    }
  }
  return measured;
}

// Draws the lines between the cards. They are kept off the cards themselves,
// where they would cover the code.
function drawPaths(
  ctx: CanvasRenderingContext2D,
  origin: DOMRect,
  cards: Map<string | undefined, Card>,
  paths: Path[],
  light: number,
  chosen: boolean,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, origin.width, origin.height);
  for (const { rect } of cards.values())
    ctx.rect(
      rect.left - origin.left,
      rect.top - origin.top,
      rect.width,
      rect.height,
    );
  ctx.clip("evenodd");
  ctx.lineWidth = 1;
  for (const {
    start: a,
    end: b,
    color,
    opacity,
    target,
    reciprocal,
    scale,
  } of paths) {
    ctx.globalAlpha = light * opacity * (chosen ? 0.8 : 0.45);
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    const bend =
      a.side && a.side === b.side
        ? 44 * scale
        : Math.min(60, Math.abs(b.x - a.x) / 3 + 18);
    const offset =
      reciprocal && a.side !== b.side ? Math.sign(b.x - a.x) * 10 : 0;
    ctx.bezierCurveTo(
      a.x + (a.side ?? 0) * bend,
      a.y + offset,
      b.x + (b.side ?? 0) * bend,
      b.y + offset,
      b.x,
      b.y,
    );
    ctx.stroke();
    if (chosen && !b.token) {
      const angle = b.side
        ? b.side > 0
          ? Math.PI
          : 0
        : Math.atan2(b.y - a.y, b.x - a.x - (a.side ?? 0) * bend);
      const u = Math.cos(angle),
        v = Math.sin(angle),
        offset = b.side ? 0 : target.size + 1;
      const x = b.x - u * offset,
        y = b.y - v * offset;
      ctx.beginPath();
      ctx.moveTo(x - 6 * u - 3 * v, y - 6 * v + 3 * u);
      ctx.lineTo(x, y);
      ctx.lineTo(x - 6 * u + 3 * v, y - 6 * v - 3 * u);
      ctx.stroke();
    }
  }
  ctx.restore();
}
// Draws the ends that lie at a name in the code: a line from the side of the
// card to the name and under it, with an arrow at what is depended on and a dot
// at what depends on it.
function drawEnds(
  ctx: CanvasRenderingContext2D,
  ends: Iterable<TokenEnd>,
  light: number,
  chosen: boolean,
) {
  for (const { x, y, side, token, color, arrow, opacity, scale } of ends) {
    const tip = side > 0 ? token.right : token.left;
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.globalAlpha = light * opacity * (chosen ? 0.58 : 0.35);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(tip, y);
    ctx.stroke();
    ctx.globalAlpha = light * opacity * (chosen ? 1 : 0.85);
    ctx.beginPath();
    ctx.moveTo(token.left, y);
    ctx.lineTo(token.right, y);
    ctx.stroke();
    ctx.beginPath();
    if (arrow) {
      ctx.moveTo(tip, y);
      ctx.lineTo(tip + side * 6 * scale, y - 3 * scale);
      ctx.lineTo(tip + side * 6 * scale, y + 3 * scale);
    } else ctx.arc(tip, y, 2.3 * scale, 0, 2 * Math.PI);
    ctx.fill();
  }
}

// Draws the links between the names in the open files, from the place of a call
// to the declaration it reaches: those of the selection, or the strongest where
// nothing is chosen. Tells whether a name was measured on the way, which the
// map needs to be drawn again for.
export function drawCodeLinks(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  panels: Panel[],
  projection: Focus | null | undefined,
) {
  const focus = projection?.focus;
  const light = focus ? (projection!.emphasis ?? 1) : 1;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!panels.length) return;
  const origin = canvas.getBoundingClientRect();
  const cards = new Map<string | undefined, Card>(),
    ports = new Map<string, Token | undefined>();
  for (const el of host.querySelectorAll<HTMLElement>(".graph-code")) {
    const body = el.querySelector<HTMLElement>(".implementation");
    cards.set(el.dataset.file, {
      rect: el.getBoundingClientRect(),
      clip: body?.getBoundingClientRect(),
      body,
    });
  }
  const measured = measureNames(cards, panels);
  // The name a link of `p` ends at: that of its declaration for the `target`,
  // and else that at one of its calls. Nothing where it cannot be seen.
  function port(
    p: Place,
    site: Site | null,
    call: Place | false | null,
    target: boolean,
  ) {
    const card = cards.get(p.parent.id);
    if (!card?.body) return;
    // A line to a file itself ends where the file begins.
    const pos = target
      ? p.whole
        ? { line: 1, col: 0, length: 1 }
        : { line: p.line, col: p.column - 1, length: p.name.length }
      : sourceToken(site, call);
    if (!pos || !Number.isFinite(pos.col) || !Number.isFinite(pos.line)) return;
    const key = p.id + "@" + pos.line + ":" + pos.col;
    if (ports.has(key)) return ports.get(key);
    const row = card.body.querySelector<HTMLElement>(
      '[data-line="' + pos.line + '"]',
    );
    if (
      !row ||
      row.closest<HTMLElement>(".source-row")?.dataset.hidden === "true"
    )
      return;
    const cutoff = row.dataset.cut;
    if (cutoff != null && pos.col >= Number(cutoff)) return;
    const length = call
      ? nameAt(row.textContent!, pos.col, call.name).length
      : pos.length;
    const rect = tokenRect(row, pos.col, length);
    let result: Token | undefined;
    if (
      rect &&
      rect.bottom <= card.clip!.bottom &&
      rect.top >= card.clip!.top &&
      rect.right <= card.clip!.right &&
      rect.left >= row.previousElementSibling!.getBoundingClientRect().right
    ) {
      result = {
        left: rect.left - origin.left,
        right: rect.right - origin.left,
        y: rect.bottom - origin.top + p.card!.scale,
        card: card.rect,
      };
    }
    ports.set(key, result);
    return result;
  }
  const arcs = new Set<Link>();
  if (focus) {
    for (const edge of projection!.edges.keys()) {
      if ((edge.a.card || edge.b.card) && edge.a.visible && edge.b.visible)
        arcs.add(edge);
    }
  } else
    for (const { p } of panels)
      for (const symbol of p.children)
        for (const group of [symbol.outgoing, symbol.incoming])
          for (const edge of group)
            if (edge.a.visible && edge.b.visible) arcs.add(edge);
  const paths: Path[] = [],
    ends = new Map<string, TokenEnd>(),
    bundles = new Set<string>();
  // The end of a line at a name, or at the edge of the card where the name
  // cannot be seen, or at the symbol on the map where the file is not open.
  function endpoint(
    p: Place,
    token: Token | null | undefined,
    side: number,
    color: string,
    arrow: boolean,
  ): End {
    if (!token) {
      const rect = cards.get(p.parent.id)?.rect;
      if (!rect) return { x: p.sx, y: p.sy };
      // Never imply a source location when the token is clipped or unloaded.
      const x = (side > 0 ? rect.right : rect.left) - origin.left;
      const y =
        Math.min(
          rect.bottom - 5,
          Math.max(
            rect.top + 5,
            origin.top +
              (p.card
                ? p.card.firstY + p.card.layout.middle(p.line - 1)
                : p.sy),
          ),
        ) - origin.top;
      return { x, y, side };
    }
    const x = (side > 0 ? token.card.right : token.card.left) - origin.left;
    const end = {
      x,
      y: token.y,
      side,
      token,
      color,
      arrow,
      opacity: p.card!.opacity,
      scale: p.card!.scale,
    };
    ends.set([x, token.y, token.left, arrow].join(":"), end);
    return end;
  }
  const limit = displayBudget(origin.width, origin.height).edges;
  for (const edge of focus ? arcs : best(arcs, limit, (e: Link) => e.flow)) {
    const { a, b, calls, sites } = edge;
    const color = focus ? projection!.edges.get(edge) : "#838e9a";
    if (!color) continue;
    const dest = port(b, null, false, true);
    // Two cards that lie over one another are joined along one side, the left
    // for a link downwards and the right for one upwards.
    const same = a.parent === b.parent;
    const center = (p: Place) =>
      p.card ? p.card.left + p.card.width / 2 : p.sx;
    const stacked =
      same ||
      Math.abs(center(b) - center(a)) <
        ((a.card?.width ?? 0) + (b.card?.width ?? 0)) / 2;
    const side = same
      ? -1
      : stacked
        ? b.sy < a.sy
          ? 1
          : -1
        : center(b) > center(a)
          ? 1
          : -1;
    const sources: (Token | null)[] = [];
    if (a.card) {
      for (const group of [
        { sites, call: !!calls },
        ...(edge.extraSites ?? []),
      ]) {
        for (const site of group.sites ?? []) {
          const token = port(a, site, group.call ? b : null, false);
          if (token) sources.push(token);
        }
      }
    }
    if (!sources.length) sources.push(null);
    for (const from of sources) {
      if (same && !from && !dest) continue;
      const start = endpoint(a, from, side, color, false),
        end = endpoint(b, dest, stacked ? side : -side, color, true);
      // Bundle distant links sharing a token and direction at deep zoom.
      if (!focus && (!from || !dest)) {
        const token = from ?? dest;
        if (!token) continue;
        // An eighth of a radian apart counts as one direction.
        const key = [
          token.left,
          token.y,
          Math.round(Math.atan2(end.y - start.y, end.x - start.x) * 8),
        ].join(":");
        if (bundles.has(key)) continue;
        bundles.add(key);
      }
      if (!from && !dest) {
        const key = [color, start.x, start.y, end.x, end.y].join("/");
        if (bundles.has(key)) continue;
        bundles.add(key);
      }
      paths.push({
        start,
        end,
        color,
        opacity: Math.max(a.card?.opacity ?? 0, b.card?.opacity ?? 0),
        target: b,
        scale: a.card?.scale ?? b.card?.scale ?? 1,
        reciprocal: projection?.reciprocal.has(edge),
      });
    }
  }
  drawPaths(ctx, origin, cards, paths, light, !!focus);
  drawEnds(ctx, ends.values(), light, !!focus);
  ctx.globalAlpha = 1;
  return measured;
}
