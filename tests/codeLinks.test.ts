import test from "node:test";
import assert from "node:assert/strict";
import { drawCodeLinks, sourceToken } from "../ui/codeLinks.ts";
import type { Panel } from "../ui/projectCode.ts";
import { inColor, outColor, projectFocus } from "../ui/projectFocus.ts";
import type { Site } from "../ui/types.ts";
import { canvas, cityOf } from "./fixtures.ts";

test("a call and a reference are found by their column in the file, not in the body of the function", () => {
  // A reference has the length of its name in the third place.
  assert.deepEqual(sourceToken([1, 15, 2] as unknown as Site, null), {
    line: 1,
    col: 14,
    length: 2,
  });
  // A call has its column in the body second and that in the file third.
  assert.deepEqual(sourceToken([1, 15, 23, 208], { name: "read" }), {
    line: 1,
    col: 22,
    length: 4,
  });
});

test("the lines of a file whose code has not come end at the edge of its page", () => {
  const model = cityOf({
    files: [
      { path: "core/parser.ts", keys: ["parse"] },
      { path: "cli/main.rs", keys: ["run"] },
    ],
    new: [
      ["run", "parse"],
      ["parse", "run"],
    ],
    references: [["parse", "run", [[1, 8, 3]]]],
  });
  const symbol = model.symbols.get("parse")!,
    file = symbol.parent;
  // The file is open in a panel whose code has not come. The other file is
  // to the right of it and is not open.
  Object.assign(symbol, {
    card: {
      width: 300,
      left: 100,
      opacity: 1,
      firstY: 225,
      layout: { middle: () => 0 },
    },
    visible: true,
    sx: 250,
    sy: 225,
  });
  const run = symbol.outgoing.find((link) => link.b.id === "run")!;
  assert.deepEqual(run.extraSites, [{ call: false, sites: [[1, 8, 3]] }]);
  Object.assign(run.b, { visible: true, sx: 660, sy: 225, size: 5 });

  const strokes: [color: unknown, x: number][] = [];
  const ctx = canvas({
    bezierCurveTo(_ax, _ay, _bx, _by, x) {
      strokes.push([this.strokeStyle, x]);
    },
  });
  const sheet = {
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement;
  const panel = {
    dataset: { file: file.id },
    querySelector: () => null,
    getBoundingClientRect: () => ({
      left: 100,
      right: 400,
      top: 100,
      bottom: 350,
      width: 300,
      height: 250,
    }),
  };
  const host = {
    querySelectorAll: () => [panel],
  } as unknown as HTMLElement;
  drawCodeLinks(sheet, host, [{ p: file } as Panel], projectFocus()(file, 2));
  // What comes in ends at the right edge of the panel, and what goes out at
  // the other file.
  assert.deepEqual(strokes.sort(), [
    [inColor, 400],
    [outColor, 660],
  ]);
});
