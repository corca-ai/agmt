import test from "node:test";
import assert from "node:assert/strict";
import { seek } from "../ui/model.ts";
import { called, fullName, lengthOf } from "../ui/placeText.ts";
import { analysed, cityOf } from "./fixtures.ts";

function city() {
  const files: [path: string, functions: string[]][] = [
    ["app/store.ts", ["store", "restore"]],
    ["app/storefront.ts", ["open"]],
    ["lib/keys.ts", ["storeKey"]],
    ["store/index.ts", ["start"]],
    ["lib/other.ts", ["other"]],
  ];
  const text = (name: string) => `function ${name}() {}`;
  return analysed({
    files: files.map(([path, names]) => ({
      path,
      source: names.map((name) => text(name) + "\n").join(""),
    })),
    nodes: Object.fromEntries(
      files.flatMap(([path, names]) =>
        names.map((name, i) => [
          `${path}:${name}`,
          { name, file: path, line: i + 1, body: text(name) },
        ]),
      ),
    ),
    new: [["app/store.ts:store", "lib/keys.ts:storeKey", [[1, 0]]]],
  });
}

test("a search finds files and symbols, the nearest name first, and says which files to light", () => {
  const model = city();
  const { list, total, files } = seek(model, "Store");
  assert.equal(total, list.length);
  // The name itself, then names that begin with it, then names that hold
  // it, then what only has it in its path; a file before a symbol.
  assert.deepEqual(
    list.map((p) => p.name),
    [
      "store",
      "store.ts",
      "storefront.ts",
      "storeKey",
      "restore",
      "index.ts",
      "open",
      "start",
    ],
  );
  // The files found and the files of the symbols found.
  assert.deepEqual([...files].map((f) => f.id).sort(), [
    "app/store.ts",
    "app/storefront.ts",
    "lib/keys.ts",
    "store/index.ts",
  ]);
});

test("a search wants every word, lists no more than asked for and leaves out what is not there", () => {
  const model = city();
  const both = seek(model, "store app").list.map((p) => p.id);
  assert.ok(both.length > 0);
  assert.deepEqual(
    both.filter((id) => !id.startsWith("app/")),
    [],
  );
  // A short list still counts and lights all that was found.
  const { total } = seek(model, "store"),
    few = seek(model, "store", 2);
  assert.equal(few.list.length, 2);
  assert.equal(few.total, total);
  assert.equal(few.files.size, 4);
  // Nothing is looked for with nothing to look for.
  assert.equal(seek(model, "  ").total, 0);
  // A file that is not there at this commit is not found.
  assert.equal(seek(model, "storefront").files.size, 1);
  model.files.get("app/storefront.ts")!.absent = true;
  assert.equal(seek(model, "storefront").files.size, 0);
});

test("a search finds a name however its letters are put together", () => {
  // The same name as one letter and as a letter with an accent after it.
  const [whole, parts] = ["caf\u00e9.ts", "cafe\u0301.ts"];
  for (const [path, query] of [
    [whole, parts],
    [parts, whole],
  ])
    assert.equal(seek(cityOf({ files: [{ path, keys: [] }] }), query).total, 1);
});

test("a search by a call finds what makes it or what it reaches, in a function and at the top of a file", () => {
  for (const [query, ...names] of [
    ["calls:storekey", "store"],
    // The file `store.ts` calls into the file `keys.ts` as well.
    ["called-by:store", "keys.ts", "storeKey"],
  ])
    assert.deepEqual(
      seek(city(), query).list.map((p) => p.name),
      names,
      query,
    );
  const model = analysed({
    files: [
      { path: "main.js", source: "run();\n" },
      { path: "lib/run.js", source: "function run() {}\n" },
    ],
    nodes: {
      // What a file does outside its functions goes by the file's name.
      "main.js::main.js": { name: "main.js", file: "main.js", line: 1 },
      "lib/run.js::go": { name: "go", file: "lib/run.js", line: 1 },
    },
    new: [["main.js::main.js", "lib/run.js::go", [[1, 0]]]],
  });
  assert.deepEqual(
    seek(model, "calls:go").list.map((p) => p.id),
    ["main.js"],
  );
});

test("a file's own top is found as the file, once, and a file with nothing declared has no outline", () => {
  const nodes = {
    "app/main.js::main.js": { name: "main.js", file: "app/main.js", line: 1 },
    "app/main.js::run": {
      name: "run",
      file: "app/main.js",
      line: 2,
      body: "function run() {}",
    },
    "app/setup.js::setup.js": {
      name: "setup.js",
      file: "app/setup.js",
      line: 1,
    },
  };
  const model = analysed({
    files: [
      { path: "app/main.js", source: "run();\nfunction run() {}\n" },
      { path: "app/setup.js", source: "ready = true;\n" },
    ],
    nodes,
    new: [["app/main.js::main.js", "app/main.js::run", [[1, 0]]]],
    references: [["app/main.js::main.js", "app/setup.js::setup.js", [[1, 0]]]],
  });
  assert.deepEqual(
    seek(model, "main").list.map((p) => [p.level, p.name]),
    [
      [1, "main.js"],
      // What is in the file, by the path it has.
      [2, "run"],
    ],
  );
  assert.equal(model.files.get("app/main.js")!.plain, false);
  assert.equal(model.files.get("app/setup.js")!.plain, true);
  // The line between the two files is there to be followed.
  assert.ok(
    model.levels[1].links.some(
      (e) => e.a.id === "app/main.js" && e.b.id === "app/setup.js",
    ),
  );
});

test("the page calls a type by its name, and does not make up a length", () => {
  const key = "src/shape.ts::class Shape:2:14",
    model = analysed({
      files: [
        {
          path: "src/shape.ts",
          lines: 4,
          outline: [
            {
              kind: "class",
              name: "Shape",
              line: 2,
              end: 3,
              classKey: key,
            },
          ],
        },
        { path: "src/made.ts", unavailable: true },
      ],
      nodes: {},
      new: [],
    }),
    shape = model.symbols.get(key)!;
  assert.deepEqual(called(shape), { name: "Shape", place: "src/shape.ts" });
  assert.equal(fullName(shape), "src/shape.ts::Shape");
  // A folder has the name of its last part, though its path ends with a slash.
  const folder = shape.parent.parent;
  assert.deepEqual(called(folder), { name: "src", place: "" });
  assert.deepEqual(called({ ...folder, id: "packages/kit/src/" }), {
    name: "src",
    place: "packages/kit",
  });
  assert.deepEqual(called({ ...folder, id: "./", name: "demo" }), {
    name: "demo",
    place: "",
  });
  assert.equal(lengthOf(model.files.get("src/made.ts")!), "contents left out");
  assert.equal(lengthOf(folder), "4 lines");
});
