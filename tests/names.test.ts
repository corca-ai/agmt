import test from "node:test";
import assert from "node:assert/strict";
import { turn } from "../ui/cityCamera.ts";
import {
  bothColor,
  chosenColor,
  inColor,
  outColor,
} from "../ui/projectFocus.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import type { Change, Model, Place, View } from "../ui/types.ts";
import { overview } from "../ui/viewport.ts";
import { canvas, cityOf, plainFiles } from "./fixtures.ts";
import { inside } from "./geometry.ts";

// Six districts of seven files, and no two files of one name. Each depends on
// the next, and all of a district on its first. The first file of each
// district has a crane. They are built as high as in a large city.
function town() {
  const names = ["ant", "bee", "cat", "dog", "elk", "fox"].flatMap((folder) =>
    Array.from({ length: 7 }, (_, i) => folder + i),
  );
  const model = cityOf({
    files: names.map((name, i) => ({
      path: `${name.slice(0, -1)}/${name}.ts`,
      lines: 40 + ((i * 37) % 180),
      keys: [name],
      ...(i % 7 === 0 && { change: { added: 90, deleted: 0 } as Change }),
    })),
    new: names.flatMap((name, i) => [
      [name, names[(i + 1) % names.length]],
      ...(i % 7 ? [[name, names[i - (i % 7)]]] : []),
    ]),
  });
  for (const p of model.files.values()) p.village = false;
  return model;
}

const W = 1200,
  H = 800;

interface Name {
  text: string;
  color: string;
  strength: number;
  // Where it begins, and the height of its middle.
  x: number;
  y: number;
}
// A renderer that tells which names a frame writes on the city.
function lettered(model: Model) {
  let names: Name[] = [];
  const renderer = projectRenderer(
    canvas({
      fillText(text, x, y) {
        const { fillStyle, globalAlpha: strength } = this;
        names.push({ text, color: `${fillStyle}`, strength, x, y });
      },
    }),
    model,
  );
  function draw(view: View, chosen: Place | null = null, ms = Infinity) {
    names = [];
    renderer.render(view, W, H, null, chosen, ms);
    return names;
  }
  return { renderer, draw };
}
// The view of a city that much `closer` than where all of it is seen.
function near(model: Model, closer: number): View {
  const { x, y, z } = overview(model, W, H);
  return {
    x: W / 2 + (x - W / 2) * closer,
    y: H / 2 + (y - H / 2) * closer,
    z: z * closer,
  };
}
// How wide a name is on the canvas of the tests.
const wide = ({ text }: Name) => 6 * text.length;

const CLOSER = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6];

test("the name of a file does not lie on a building that stands before it", () => {
  const model = town(),
    { draw } = lettered(model),
    // The same city with letters too wide for any name, so that the pointer
    // finds the buildings.
    bare = projectRenderer(
      canvas({ measureText: () => ({ width: 1e6 }) as TextMetrics }),
      model,
    );
  let files = 0;
  for (const closer of CLOSER) {
    const view = near(model, closer),
      names = draw(view);
    bare.render(view, W, H, null, null);
    for (const name of names) {
      const own = [...model.files.values()].find((p) => p.name === name.text),
        middle = { x: name.x + wide(name) / 2, y: name.y },
        under = own && bare.hit(middle.x, middle.y);
      if (own) files++;
      // The paving before a building is no building.
      if (under?.level !== 1 || inside(under.screen.points, middle)) continue;
      assert.ok(
        under.screen.cy <= own!.screen.cy || under.screen.rise < 8,
        `${name.text} lies on ${under.name}, ${closer} times closer`,
      );
    }
  }
  assert.ok(files > 20, `${files} names of files`);
});

test("no name lies on a crane, however the city is turned", (t) => {
  t.after(() => turn(0));
  const model = town(),
    { renderer, draw } = lettered(model);
  let beside = 0;
  for (let angle = 0; angle < 6; angle += 0.5) {
    turn(angle);
    for (const closer of CLOSER)
      for (const name of draw(near(model, closer)))
        for (let part = 0; part <= 1; part += 0.1) {
          const x = name.x + part * wide(name);
          // A crane is found before a name, and by its file.
          if (renderer.hit(x, name.y)?.crane)
            assert.equal(renderer.hit(x, name.y)!.name, name.text);
          else beside++;
        }
  }
  assert.ok(beside > 1000);
});

test("a chosen file is named wherever it stands, and the names it has nothing to do with step back", () => {
  const model = town(),
    { draw } = lettered(model),
    view = near(model, 1),
    before = new Map(draw(view).map((name) => [name.text, name.strength])),
    light = [chosenColor, inColor, outColor, bothColor];
  let related = 0,
    others = 0;
  for (const chosen of model.files.values()) {
    const names = draw(view, chosen);
    assert.deepEqual(
      names.filter((n) => n.color === chosenColor).map((n) => n.text),
      [chosen.name],
    );
    for (const { text, color, strength } of names) {
      if (light.includes(color)) related++;
      else if (before.has(text)) {
        others++;
        assert.ok(strength < before.get(text)!, text);
      }
    }
  }
  assert.ok(related > 2 * model.files.size, `${related} related names`);
  assert.ok(others > 0);
});

test("a name that a selection takes up comes in anew while the old one goes out", () => {
  const model = town(),
    { draw } = lettered(model),
    view = near(model, 2.5),
    before = draw(view),
    chosen = [...model.files.values()].find((p) =>
      before.some((name) => name.text === p.name),
    )!,
    [old] = before.filter((name) => name.text === chosen.name),
    during = draw(view, chosen, 65).filter((n) => n.text === chosen.name);
  // A quarter of the way through the change both are written.
  assert.equal(during.length, 2);
  const [fresh] = during.filter((name) => name.color === chosenColor),
    [going] = during.filter((name) => name.color === old.color);
  assert.ok(fresh.strength < 0.5 * going.strength);
  assert.ok(going.strength < old.strength);
  draw(view, chosen, 1000);
  assert.equal(
    draw(view, chosen).filter((name) => name.text === chosen.name).length,
    1,
  );
});

test("a district with the name of the group around it is not named twice", () => {
  // The files of `lib` itself are a district inside the group `lib`.
  const model = cityOf({
      files: ["lib", "lib/one", "lib/two", "app", "web"].flatMap((folder) =>
        plainFiles(6, (i) => `${folder}/${folder.length}${i}.ts`, 200),
      ),
    }),
    { draw } = lettered(model);
  let named = 0;
  for (const closer of CLOSER) {
    const texts = draw(near(model, closer)).map(({ text }) => text),
      times = texts.filter((text) => text === "LIB").length;
    assert.ok(times <= 1, `it is named ${times} times, ${closer} times closer`);
    named += times;
  }
  assert.ok(named > 0);
});
