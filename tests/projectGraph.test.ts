import test from "node:test";
import assert from "node:assert/strict";
import { projectGraph, selectionAt } from "../ui/projectGraph.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import { inColor, outColor } from "../ui/projectFocus.ts";
import { canvas, cityOf, projectOf, same, viewOn } from "./fixtures.ts";

test("every call counts once and its own way between folders, files and functions, and one inside a file as its own", () => {
  const project = projectOf({
    files: [
      { path: "one/lib/a.ts", keys: ["a", "b"] },
      { path: "two/lib/c.rs", keys: ["c"] },
      { path: "types.d.ts", keys: [] },
    ],
    new: [
      ["a", "b"],
      ["a", "c"],
      ["b", "c"],
      ["c", "a"],
      ["a", "a"],
    ],
  });
  const model = projectGraph(project);
  same(projectGraph(project), model, "the same project is kept");
  assert.equal(model.files.size, 3);
  assert.equal(model.symbols.size, 3);
  const [folders, files, symbols] = model.levels;
  // A file with nothing declared stands among the symbols itself.
  assert.ok(symbols.points.includes(model.files.get("types.d.ts")!));
  assert.equal(symbols.links.length, 5);
  assert.equal(model.symbols.get("a")!.outgoing.length, 3);
  // Two calls go from the first file to the second and one comes back. The
  // two that stay inside the first are counted as its own.
  for (const level of [folders, files]) {
    const [there, back, ...others] = level.links;
    assert.deepEqual([there.weight, back.weight], [2, 1]);
    assert.deepEqual(others, []);
    same(there.a, back.b);
    same(there.b, back.a);
    assert.equal(there.a.internal, 2);
  }
});

test("files of classes alone are linked by inheritance, which is no call", () => {
  const files = ["Base", "Derived"].map((name) => ({
    path: name + ".ts",
    keys: [],
    outline: [{ name, classKey: name, kind: "class" }],
  }));
  const project = projectOf({ files, inheritance: [["Derived", "Base"]] });
  const [folders, sources, symbols] = projectGraph(project).levels;
  assert.equal(folders.points[0].internal, 1);
  assert.equal(sources.links[0].inheritance, 1);
  assert.equal(sources.links[0].b.id, "Base.ts");
  assert.equal(symbols.points.length, 2);
  assert.equal(symbols.links[0].a.declaration, files[1].outline[0]);
  assert.equal(symbols.links[0].b.id, "Base");
  assert.deepEqual(project.new, []);
});

test("a reference keeps every place it is at, and counts beside the calls between two files", () => {
  const sites = [
    [4, 10, 3],
    [4, 17, 3],
  ];
  const project = projectOf({
    files: [
      { path: "a.ts", keys: ["f"] },
      {
        path: "b.ts",
        keys: ["g"],
        outline: [
          { name: "schema", kind: "value", symbolKey: "s", line: 2, end: 2 },
        ],
      },
    ],
    new: [["f", "g", [[2, 3, 4]]]],
    references: [["f", "s", sites]],
  });
  const model = projectGraph(project);
  const link = model.levels[1].links[0];
  assert.equal(link.references, 1);
  assert.equal(link.calls, 1);
  assert.equal(link.weight, 2);
  const schema = model.symbols.get("s")!;
  assert.deepEqual(schema.incoming[0].sites, sites);
  assert.equal(schema.declaration!.kind, "value");
});

test("what is declared in a file stands in the order of the source, whatever calls what", () => {
  const model = cityOf({
    files: [
      {
        path: "src/a.ts",
        keys: ["use", "get"],
        outline: [
          { kind: "value", name: "first", symbolKey: "first", line: 1 },
          { kind: "class", name: "Box", classKey: "Box", line: 4, column: 7 },
          { kind: "method", name: "get", key: "get", line: 4, column: 13 },
          { kind: "function", name: "use", key: "use", line: 8 },
        ].map((item) => ({ column: 1, ...item })),
      },
    ],
    new: [
      ["use", "get"],
      ["get", "use"],
    ],
    references: [["use", "first"]],
  });
  const file = model.files.get("src/a.ts")!;
  assert.deepEqual(
    file.children.map((p) => p.name),
    ["first", "Box", "get", "use"],
  );
  for (const [i, p] of file.children.entries()) {
    assert.equal(p.x, file.x);
    if (i) assert.ok(p.y > file.children[i - 1].y, p.name);
  }
});

test("seen as its file or folder, a chosen function still has only its own dependencies", () => {
  const model = cityOf({
    files: [
      { path: "app/main.ts", keys: ["parse", "sibling"] },
      { path: "app/helper.ts", keys: ["local"] },
      { path: "io/read.ts", keys: ["read", "load"] },
      { path: "io/write.ts", keys: ["write"] },
      { path: "other/unused.rs", keys: ["unrelated"] },
    ],
    new: [
      ["read", "parse"],
      ["load", "parse"],
      ["parse", "local"],
      ["parse", "sibling"],
      ["sibling", "unrelated"],
      ["unrelated", "sibling"],
    ],
    inheritance: [["parse", "write"]],
    references: [["write", "parse"]],
  });
  const selected = model.symbols.get("parse")!,
    symbol = selectionAt(selected, 2),
    file = selectionAt(selected, 1),
    folder = selectionAt(selected, 0);
  assert.equal(symbol.outgoing.length, 3);
  assert.deepEqual(
    file.incoming.map((e) => [e.a.id, e.weight]),
    [
      ["io/read.ts", 2],
      ["io/write.ts", 1],
    ],
  );
  assert.deepEqual(
    file.outgoing.map((e) => e.b.id),
    ["app/helper.ts", "io/write.ts"],
  );
  assert.deepEqual(
    folder.incoming.map((e) => [e.a.id, e.calls, e.references, e.weight]),
    [["io/", 2, 1, 3]],
  );
  assert.deepEqual(
    folder.outgoing.map((e) => [e.b.id, e.inheritance]),
    [["io/", 1]],
  );
  // The folder itself has the dependency of the sibling as well.
  assert.equal(folder.focus.outgoing.length, 2);
  // At every zoom the pointer finds what was selected, though it is drawn
  // as its file or its folder.
  const renderer = projectRenderer(canvas(), model);
  for (const z of [16, 8, 4, 2, 0.8, 2, 4, 8, 16]) {
    renderer.render(viewOn(selected, z, 1000, 800), 1000, 800, null, selected);
    assert.equal(renderer.hit(500, 400)?.id, selected.id, "at zoom " + z);
  }
});

test("near the functions a chosen file or folder shows only what crosses its border, whatever is pointed at", () => {
  const model = cityOf({
    files: [
      { path: "app/main.ts", keys: ["start", "finish"] },
      { path: "app/lib.ts", keys: ["helper"] },
      { path: "io/read.ts", keys: ["input", "output"] },
    ],
    new: [
      ["input", "start"],
      ["start", "finish"],
      ["finish", "helper"],
      ["helper", "helper"],
    ],
    references: [["finish", "output"]],
  });
  const file = model.files.get("app/main.ts")!,
    folder = file.parent;
  const expanded = selectionAt(file, 2);
  assert.deepEqual(
    expanded.incoming.map((e) => e.a.id),
    ["input"],
  );
  assert.deepEqual(
    expanded.outgoing.map((e) => e.b.id),
    ["helper", "output"],
  );
  assert.deepEqual(
    selectionAt(folder, 2).outgoing.map((e) => e.b.id),
    ["output"],
  );
  assert.deepEqual(
    selectionAt(folder, 1).incoming.map((e) => e.a.id),
    ["io/read.ts"],
  );
  // The lines between symbols are strokes in the two colours. So are the
  // outlines of places, which have widths of their own.
  const strokes: unknown[] = [],
    outlines = [1.25, 1.9];
  const renderer = projectRenderer(
    canvas({
      stroke() {
        const color = this.strokeStyle;
        if (outlines.includes(this.lineWidth)) return;
        if (color === inColor || color === outColor) strokes.push(color);
      },
    }),
    model,
  );
  const hovered = model.symbols.get("helper")!;
  for (const z of [4, 16, 4]) {
    strokes.length = 0;
    renderer.render({ x: 500, y: 400, z }, 1000, 800, hovered, file);
    // Among the streets one route can have many strokes, so there it is the
    // trips from end to end that are counted.
    const colors =
      z === 4 ? renderer.trips.map((trip) => trip.color).sort() : strokes;
    assert.deepEqual(colors, [inColor, outColor, outColor], "at zoom " + z);
  }
});
