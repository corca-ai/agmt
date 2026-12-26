import test from "node:test";
import assert from "node:assert/strict";
import {
  cameraStep,
  centerCode,
  codeZoom,
  columnZoom,
  filePanel,
  fileSource,
  foldedZoom,
  lineAnchor,
  maxZoom,
  nextCodeZoom,
  panelHit,
  samePage,
  sizeInvocation,
  sourceLayout,
  sourceY,
  transitionAnchor,
  visibleRows,
} from "../ui/projectCode.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import type { Item, Place, Point, Project, View } from "../ui/types.ts";
import { canvas, chainCity, cityOf, viewOn } from "./fixtures.ts";
import { near } from "./geometry.ts";

// How high a line of code is at the zoom a file is read at, in pixels.
const PITCH = 18;

// A file with nothing round it, as the code panel looks at one.
const lonelyFile = (
  parts: Partial<Omit<Place, "outline">> & { outline: Partial<Item>[] },
) => ({ level: 1, x: 0, y: 0, children: [], ...parts }) as unknown as Place;
const symbolIn = (parent: Place, parts: Partial<Place>) =>
  ({ level: 2, parent, ...parts }) as Place;

// The view that has the line of a symbol in the middle of a window.
const viewOnLine = (symbol: Place, z: number, w: number, h: number): View => ({
  ...viewOn(symbol.parent, z, w, h),
  y: h / 2 - sourceY(symbol, z) * z,
});
// How high in the window the line of a symbol is.
const heightOf = (symbol: Place, view: View) =>
  view.y + sourceY(symbol, view.z) * view.z;

test("two functions of a file open on one page, each on its line, with what lies between them", () => {
  const model = cityOf({
      files: [{ path: "test.ts", keys: ["a", "b"], lines: 7 }],
      nodes: { a: { name: "a", line: 4 }, b: { name: "b", line: 6 } },
    }),
    renderer = projectRenderer(canvas(), model),
    a = model.symbols.get("a")!,
    b = model.symbols.get("b")!;
  const view = viewOn(a.parent, codeZoom(a), 1200, 800);
  renderer.render({ ...view, z: columnZoom }, 1200, 800, null, a);
  assert.equal(renderer.panels.length, 0, "the panel opens too early");
  renderer.render({ ...view, z: foldedZoom * 0.9 }, 1200, 800, null, a);
  const { opacity } = renderer.panels[0].box;
  assert.ok(opacity > 0 && opacity < 1, String(opacity));
  renderer.render(view, 1200, 800, null, a);
  assert.equal(renderer.panels.length, 1);
  assert.equal(a.card, b.card);
  // Line four of seven is in the middle, and the other name two lines on.
  assert.equal(a.sy, 400);
  assert.equal(b.sy, 400 + 2 * PITCH);
  // The pointer finds each name on its line, and the file between them.
  assert.equal(renderer.hit(400, a.sy), a);
  assert.equal(renderer.hit(400, a.sy + PITCH), a.parent);
  assert.equal(renderer.hit(400, b.sy), b);
});

test("the source of a file is read once and coloured line by line", async () => {
  const source =
    "// docs\nimport x from 'x';\n\nfunction a() {}\n// middle\nfunction b() {}\n";
  const file = { path: "test.ts", keys: [], source: undefined as unknown };
  let loads = 0;
  const project = {
    byPath: new Map([[file.path, file]]),
    load: async () => {
      loads++;
      file.source = source;
    },
  } as unknown as Project;
  const place = { id: file.path };
  const code = await fileSource(project, place);
  // The newline at the end begins no line of its own.
  assert.equal(code.rows.join("\n") + "\n", source);
  assert.ok(code.tones[1].length);
  assert.equal(await fileSource(project, place), code);
  assert.equal(loads, 1);
});

test("a file with long lines is as wide in the city of every commit", async () => {
  const wide = { path: "wide.ts", keys: [], source: "x".repeat(400) },
    project = { byPath: new Map([[wide.path, wide]]) } as unknown as Project;
  const places: { id: string; extraWidth?: number }[] = [
    { id: wide.path },
    { id: wide.path },
  ];
  for (const place of places) await fileSource(project, place);
  assert.ok(places[0].extraWidth! > 0);
  assert.equal(places[1].extraWidth, places[0].extraWidth);
});

test("a page can be drawn out to the end of its longest line, also in a function opened in it", async () => {
  // A hundred letters fit on a page, but not a hundred of Korean.
  const file = { path: "a.ts", keys: [], source: "가".repeat(100) },
    project = { byPath: new Map([[file.path, file]]) } as unknown as Project;
  const place = lonelyFile({
    id: file.path,
    lines: 1,
    r: 12,
    readZoom: 200,
    outline: [],
  });
  // How wide the page is with its left edge far out of the window.
  const width = () =>
    filePanel(place, { x: -2000, y: 400, z: 200 }, 1200, 800)?.box.width ?? 0;
  assert.equal(width(), 0);
  await fileSource(project, place);
  assert.ok(place.extraWidth! >= 100 * 12 - 936);
  sizeInvocation(place, "r.0", 1, 60, 3000);
  assert.equal(width(), 3000);
  assert.equal(sizeInvocation(place, "r.0", 1, 60, 3000), false);
  sizeInvocation(place, "r.0", 1, 0);
  assert.equal(width(), 0);
});

test("a file that is being read keeps its page where it is when the file moves", () => {
  const outline: Partial<Item>[] = [];
  const file = lonelyFile({ lines: 300, r: 12, readZoom: 240, outline }),
    moved = lonelyFile({
      lines: 310,
      r: 10,
      readZoom: 288,
      outline,
      x: 7,
      y: -3,
    });
  const view = { x: 600, y: 900, z: 240 },
    was = filePanel(file, view, 1200, 800)!,
    is = filePanel(moved, samePage(was, view, moved), 1200, 800)!;
  near(is.box.firstY, was.box.firstY, 1e-6);
  near(is.box.pitch, was.box.pitch, 1e-6);
  near(is.x, was.x, 1e-6);
});

test("a file with nothing declared opens as well, and two files can be open at once", () => {
  const model = cityOf({
    files: ["a.ts", "b.rs"].map((path) => ({
      path,
      source: "// comment",
      keys: [],
    })),
  });
  const renderer = projectRenderer(canvas(), model);
  // Place two neighboring files within the same code viewport.
  [...model.files.values()].forEach((p, i) => {
    p.x = i ? 3 : -3;
    p.y = 0;
  });
  renderer.render({ x: 1300, y: 800, z: 120 }, 2600, 1600, null, null);
  assert.equal(renderer.panels.length, 2);
  for (const { p, x, box } of renderer.panels)
    assert.equal(renderer.hit(x, box.top + 2), p);
});

test("at the largest zoom there is the page of a file and no outline or name of the map", () => {
  const model = cityOf({ files: [{ path: "file.ts", keys: ["work"] }] });
  const names: string[] = [],
    outlines: Point[] = [];
  const renderer = projectRenderer(
    canvas({
      fillText: (name) => names.push(name),
      lineTo: (x, y) => outlines.push({ x, y }),
    }),
    model,
  );
  renderer.render({ x: 400, y: 300, z: maxZoom }, 800, 600, null, null);
  assert.deepEqual(
    renderer.panels.map(({ p }) => p.name),
    ["file.ts"],
  );
  assert.equal(renderer.panels[0].box.opacity, 1);
  assert.deepEqual(outlines, []);
  assert.deepEqual(names, []);
});

test("the lot of a file grows into its page and goes back the same way", () => {
  const model = chainCity(["app/main.ts"]),
    file = model.files.get("app/main.ts")!,
    renderer = projectRenderer(canvas(), model);
  // Where the tile is on screen when the panel begins to open.
  const { x, y } = viewOn(file, columnZoom, 1000, 600),
    { tile } = file,
    start = {
      x: x + tile.x * columnZoom,
      y: y + tile.y * columnZoom,
      w: tile.w * columnZoom,
      h: tile.h * columnZoom,
    };
  for (const z of [28, 36, 44, 48, 56, 48, 44, 36, 28]) {
    renderer.render(
      viewOn(file, z, 1000, 600),
      1000,
      600,
      null,
      file,
      Infinity,
      file,
    );
    const box = renderer.panels[0]?.box,
      travel = box?.travel ?? 0,
      end = {
        x: box?.left ?? 0,
        y: box?.top ?? 0,
        w: box?.width ?? 0,
        h: box?.height ?? 0,
      };
    // The code comes up once the tile has become the panel.
    if (box && box.opacity > 0) assert.equal(travel, 1, "at zoom " + z);
    for (const side of ["x", "y", "w", "h"] as const)
      near(
        file.screen[side],
        (1 - travel) * start[side] + travel * end[side],
        1e-6,
        `${side} at zoom ${z}`,
      );
    // The floor of the district is under the pointer beside the file until it
    // has gone out for the panel.
    const beside = renderer.hit(990, 10)?.id;
    assert.equal(beside, travel === 1 ? undefined : "app/", "at zoom " + z);
  }
});

test("the names in a file go straight to their lines as its page opens, and straight back", () => {
  const path = "lib/test.ts",
    keys = Array.from({ length: 12 }, (_, i) => "f" + i),
    lineOf = (i: number) => 1 + i * 8;
  const model = cityOf({
    files: [
      {
        path,
        keys,
        lines: 96,
        outline: keys.map((key, i) => ({
          name: key,
          key,
          line: lineOf(i),
          column: 10,
          end: lineOf(i + 1) - 1,
          signature: [lineOf(i), lineOf(i) + 1],
        })),
      },
    ],
    nodes: Object.fromEntries(
      keys.map((name, i) => [
        name,
        { file: path, name, line: lineOf(i), body: "f()" },
      ]),
    ),
  });
  const file = model.files.get(path)!,
    chosen = file.children[4],
    other = file.children[6];

  const renderer = projectRenderer(canvas(), model);
  function frame(z: number) {
    const view = viewOnLine(chosen, z, 1280, 600);
    renderer.render(view, 1280, 600, null, chosen, Infinity, chosen);
    return [
      ["the chosen name, x", chosen.sx],
      ["the chosen name, y", chosen.sy],
      ["another name, x", other.sx],
      ["another name, y", other.sy],
    ] as [what: string, value: number][];
  }
  const start = frame(columnZoom),
    end = frame(foldedZoom);
  for (const z of [30, 34, 38, 42, 45, 50, 55, 50, 45, 42, 38, 34, 30]) {
    const now = frame(z),
      { travel } = renderer.panels[0].box;
    for (const [i, [what, value]] of now.entries())
      near(
        value,
        start[i][1] * (1 - travel) + end[i][1] * travel,
        1e-5,
        `${what} at zoom ${z}`,
      );
  }
});

test("a name has reached its place in the code before the code comes up, on the way in and out", () => {
  const model = cityOf({
    files: [
      {
        path: "example.ts",
        keys: ["a", "b"],
        source: "function a() {}\n\tfunction b() {}",
        outline: [
          { key: "a", line: 1, column: 10, end: 1 },
          { key: "b", line: 2, column: 11, end: 2 },
        ],
      },
    ],
  });
  const b = model.symbols.get("b")!;
  // Where the page has measured the name to be in its line of code.
  b.tokenMetrics = { left: 155.25, width: 7.25, font: "monospace" };
  const renderer = projectRenderer(canvas(), model);
  function draw(z: number) {
    renderer.render({ x: 600, y: 400, z }, 1200, 800, null, b);
    return b.card!;
  }
  const moving = draw(columnZoom * 1.3);
  assert.ok(moving.travel > 0 && moving.travel < 1, String(moving.travel));
  assert.equal(moving.opacity, 0);
  const x = b.sx;
  for (const part of [0.8, 0.9, codeZoom(b) / foldedZoom, 0.9, 0.8]) {
    const box = draw(foldedZoom * part),
      what = `at ${part} of the folded zoom`;
    assert.equal(box.travel, 1, what);
    near(b.sx, box.left + 155.25 * box.scale, 1e-6, what);
    near(b.sy, box.firstY + box.layout.middle(1), 1e-6, what);
    if (part === 0.8) near(box.opacity, 0, 1e-10, what);
  }
  draw(columnZoom * 1.3);
  assert.equal(b.sx, x);
});

test("the first step into a file shows its signatures alone, however long the bodies are", () => {
  for (const length of [5, 5000]) {
    const model = cityOf({
      files: [
        {
          path: "demo.ts",
          keys: ["f"],
          lines: length,
          outline: [{ key: "f", line: 1, end: length, signature: [1, 1, 14] }],
        },
      ],
    });
    const symbol = model.symbols.get("f")!;
    const panel = (z: number) =>
      filePanel(symbol.parent, { x: 600, y: 400, z }, 1200, 800);
    assert.equal(panel(columnZoom), undefined);
    assert.ok(panel(columnZoom + 1)!.box.travel > 0);
    assert.equal(panel(foldedZoom)!.box.opacity, 1);
    // The first step in shows the signature alone, large enough to read.
    const z = nextCodeZoom(symbol, columnZoom);
    assert.equal(nextCodeZoom(symbol.parent, columnZoom), z);
    const { layout, opacity, width } = panel(z)!.box;
    assert.equal(opacity, 1);
    assert.ok(width >= 500, `${width} pixels wide`);
    assert.equal(layout.body, 0);
    assert.equal(layout.context, 0);
    assert.equal(layout.height, layout.pitch);
    // The next one goes to the zoom the whole file is read at.
    assert.equal(nextCodeZoom(symbol, z), codeZoom(symbol));
  }
});

test("coming nearer opens the signatures, then the bodies and then the lines between them", () => {
  const rows = [
    "import { x } from './x';",
    "",
    "function a(",
    "  n: number",
    "){",
    "  return x(n);",
    "}",
    "// docs",
    "const b = () => 42;",
  ];
  const file = lonelyFile({
    r: 4,
    readZoom: 200,
    lines: rows.length,
    outline: [
      { key: "a", line: 3, end: 7, signature: [3, 5, 2] },
      { key: "b", line: 9, end: 9, signature: [9, 9, 16] },
    ],
  });
  const a = symbolIn(file, { line: 3, lines: 5, y: 0 }),
    b = symbolIn(file, { line: 9, lines: 1, y: 0 });
  file.children = [a, b];
  // `part` is a part of the zoom the file is read at.
  const panel = (part: number) =>
      filePanel(file, { x: 600, y: 400, z: 200 * part }, 1200, 800)!,
    shown = (part: number) => visibleRows(panel(part).box, { rows }),
    numbers = (part: number) => shown(part).map((row) => row.line);
  // First the signatures, cut where the body begins.
  assert.deepEqual(numbers(0.45), [3, 4, 5, 9]);
  assert.equal(shown(0.45).at(-1)!.cut, rows[8].indexOf("42"));
  assert.equal(panel(0.45).box.layout.body, 0);
  // Then the bodies, and then all the lines between them.
  assert.deepEqual(numbers(0.76), [3, 4, 5, 6, 7, 9]);
  assert.deepEqual(numbers(1), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(panel(1).box.layout.height, rows.length * PITCH);
  // While the bodies open, the pointer finds the line it is on.
  const opening = panel(0.62),
    { layout, firstY } = opening.box;
  assert.ok(layout.body > 0 && layout.body < 1, String(layout.body));
  const y = firstY + layout.middle(5);
  assert.equal(panelHit(opening, 600, y), a);
  const anchor = lineAnchor(a, [opening], 600, y);
  assert.equal(anchor.line, 6);
  near(heightOf(anchor, { x: 600, y: 400, z: 200 * 0.62 }), y, 1e-6);
});

test("where many lines share a pixel only some are made, the same ones at the next zoom", () => {
  const rows = Array<string>(200_000).fill("x"),
    file = lonelyFile({
      r: 6,
      readZoom: 400_000,
      lines: rows.length,
      outline: [],
    }),
    lines = (z: number) =>
      visibleRows(filePanel(file, { x: 600, y: 400, z }, 1200, 800)!.box, {
        rows,
      }).map((row) => row.line);
  const near = lines(56),
    nearer = new Set(lines(60));
  assert.ok(near.length > 1000 && near.length < 5000, String(near.length));
  assert.ok(near.every((line) => nearer.has(line)));
  // At full size every line is there.
  const read = lines(file.readZoom);
  assert.ok(read.length > 20);
  assert.equal(read.at(-1)! - read[0], read.length - 1);
});

test("revealing the body of a long function never shrinks the type", () => {
  const file = lonelyFile({
    lines: 1000,
    r: 6,
    readZoom: 1980,
    outline: [{ key: "fn", line: 1, end: 1000 }],
  });
  let last = 0;
  for (let z = columnZoom; z <= file.readZoom; z += 5) {
    const { scale } = sourceLayout(file, z);
    assert.ok(scale >= last, `${scale} after ${last} at zoom ${z}`);
    last = scale;
  }
});

test("a function opened in a page moves only the lines under its call, and the others are still found", () => {
  const file = lonelyFile({
    r: 4,
    readZoom: 200,
    lines: 8,
    outline: [{ key: "fn", line: 1, end: 8, signature: [1, 1, 10] }],
  });
  const panel = () =>
    filePanel(file, { x: 600, y: 350, z: 200 }, 1200, 800)!.box;
  const before = panel();
  // Two calls on line four are opened, the later one first.
  assert.equal(sizeInvocation(file, "r.2", 4, 60), true);
  assert.equal(sizeInvocation(file, "r.1", 4, 120), true);
  assert.equal(sizeInvocation(file, "r.1", 4, 120), false);
  const open = panel(),
    under = 4 * PITCH;
  // They lie under that line in the order of the calls.
  assert.equal(open.layout.slots!.get("r.1"), under);
  assert.equal(open.layout.slots!.get("r.2"), under + 120);
  // What is above them stays, and what is below them moves by both.
  assert.equal(open.firstY, before.firstY);
  assert.equal(open.layout.middle(3), before.layout.middle(3));
  assert.equal(open.layout.middle(4), before.layout.middle(4) + 180);
  assert.equal(open.layout.rowAt(under + 173), 3);
  assert.equal(open.layout.rowAt(under + 181), 4);
  // From farther off, where the bodies are folded, they take no room.
  const preview = sourceLayout(file, 80);
  assert.equal(preview.height, preview.sourceHeight);
  assert.equal(panel().layout.height, before.layout.height + 180);
  sizeInvocation(file, "r.2", 4, 0);
  sizeInvocation(file, "r.1", 4, 0);
  assert.equal(panel().layout.height, before.layout.height);
});

test("a long file is read by moving through it, and its line stays in the middle on the way there", () => {
  const keys = Array.from({ length: 138 }, (_, i) => "item" + i);
  const model = cityOf({
    files: [
      {
        path: "src/file.rs",
        keys: keys.toReversed(),
        source: "// source\n".repeat(2800),
      },
    ],
    nodes: Object.fromEntries(
      keys.map((name, i) => [name, { name, line: 20 * i + 1 }]),
    ),
  });
  const file = model.files.get("src/file.rs")!;
  assert.deepEqual(
    file.children.map((p) => p.id),
    keys,
  );
  const symbol = file.children[62],
    z = codeZoom(symbol),
    // The file stands in the middle of the map, so half the window is all
    // there is to add across.
    view = { ...viewOnLine(symbol, z, 1440, 900), x: 720 };
  const { box } = filePanel(file, view, 1440, 900)!;
  assert.equal(box.pitch, PITCH);
  near(box.firstY + (symbol.line - 0.5) * PITCH, 450, 1e-6, "the line");
  // Ten lines on, the panel stays and the text in it has moved.
  const next = filePanel(file, { ...view, y: view.y - 10 * PITCH }, 1440, 900)!;
  assert.equal(next.box.top, box.top);
  assert.equal(next.box.firstY, box.firstY - 10 * PITCH);
  const from = { ...viewOnLine(symbol, columnZoom, 1440, 900), x: 720 };
  for (const t of [0.01, 0.08, 0.25, 0.8])
    near(
      heightOf(symbol, cameraStep(from, view, t, symbol)),
      450,
      1e-6,
      `${t} of the way`,
    );
});

test("a file beside the middle has come there when its code opens, and one who has scrolled stays at the line", () => {
  const file = lonelyFile({
    x: 12,
    y: 9,
    r: 5,
    lines: 81,
    readZoom: 220,
    outline: [{ key: "work", line: 30, end: 70 }],
  });
  const symbol = symbolIn(file, { line: 30, y: 10 });
  file.children.push(symbol);
  const across = (view: View) => view.x + file.x * 1.4 * view.z;
  // It begins well to the left of the middle of the window and above it.
  const start = {
    x: 390 - file.x * 1.4 * columnZoom,
    y: 275 - symbol.y * columnZoom,
    z: columnZoom,
  };
  const goal = centerCode(
    start,
    { x: -1400, y: -2600, z: 200 },
    symbol,
    1200,
    800,
  );
  for (const z of [45, 56, 100, 176, 200]) {
    const view = cameraStep(
      start,
      goal,
      (z - start.z) / (goal.z - start.z),
      symbol,
    );
    near(across(view), 600, 1e-6, "across at zoom " + z);
    near(heightOf(symbol, view), 400, 1e-6, "up and down at zoom " + z);
  }
  // Someone who has scrolled goes on reading where they are.
  const scrolled = { ...goal, y: goal.y - 90 };
  const next = centerCode(scrolled, { x: 0, y: 0, z: 220 }, symbol, 1200, 800);
  near(heightOf(symbol, next), 400 - 90, 1e-6, "after scrolling");
  near(across(next), 600, 1e-6, "after scrolling");
});

test("turning the wheel again stays with one declaration, whatever comes under the pointer on the way", () => {
  const file = lonelyFile({
    x: 9,
    y: -22,
    r: 12,
    lines: 160,
    readZoom: 200,
    outline: [
      { key: "a", line: 2, end: 100 },
      { key: "b", line: 101, end: 160 },
    ],
  });
  const symbol = symbolIn(file, { y: -24, line: 2 }),
    other = symbolIn(file, { y: -20, line: 101 });
  file.children.push(symbol, other);
  let view = viewOnLine(symbol, columnZoom, 1200, 800);
  for (const z of [37, 44, 50, 55, 48, 36, 28]) {
    // On the way in the pointer is over nothing, and then over the other
    // declaration.
    const under = z === 44 ? null : z === 50 ? other : file,
      what = "at zoom " + z;
    const anchor = transitionAnchor(view, under, symbol, null, 1200, 800);
    assert.equal(anchor, symbol, what);
    const next = centerCode(
      view,
      viewOnLine(symbol, z, 1200, 800),
      anchor,
      1200,
      800,
    );
    const middle = cameraStep(view, next, 0.5, anchor);
    near(heightOf(symbol, middle), 400, 1e-7, what);
    view = next;
  }
  // Once the code is open, what the pointer is over counts.
  assert.equal(
    transitionAnchor({ ...view, z: 60 }, other, symbol, symbol, 1200, 800),
    other,
  );
  // On the first line of the folded panel that is the line it shows.
  const panel = filePanel(
    file,
    viewOn(file, foldedZoom, 1200, 800),
    1200,
    800,
  )!;
  const anchor = lineAnchor(
    other,
    [panel],
    600,
    panel.box.firstY + panel.box.pitch / 2,
  );
  assert.equal(anchor.line, symbol.line);
  assert.equal(anchor.y, symbol.y);
});
