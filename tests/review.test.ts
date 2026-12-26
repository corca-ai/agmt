import test from "node:test";
import assert from "node:assert/strict";
import { indexProject } from "../ui/model.ts";
import { projectGraph } from "../ui/projectGraph.ts";
import { changeCode, survey, together, type Told } from "../ui/review.ts";
import type { Model, Place, Project, Status } from "../ui/types.ts";
import { byNumber } from "./fixtures.ts";

// A small city: each file with one function of its own name, and the
// calls that run between the files. It notes in `read` which files its
// source is asked for of.
function city(
  files: [path: string, lines?: number][],
  calls: [from: string, to: string][],
) {
  const read: string[] = [];
  const data = {
    project: "demo",
    files: files.map(([path, lines = 10]) => ({ path, lines })),
    nodes: Object.fromEntries(
      files.map(([path]) => [
        path + ":f",
        { name: "f", file: path, line: 1, body: "f() {}" },
      ]),
    ),
    new: calls.map(([a, b]) => [a + ":f", b + ":f", [[1, 0]]]),
  };
  const project = indexProject(byNumber(data));
  project.load = async (file) => void read.push(file.path);
  return Object.assign(project, { read });
}
const before = () =>
    city(
      [
        ["app/main.ts"],
        ["app/view.ts"],
        ["lib/old.ts", 40],
        ["lib/keys.ts"],
        ["lib/name.ts"],
        ["lib/quiet.ts"],
      ],
      [
        ["app/main.ts", "lib/old.ts"],
        ["app/main.ts", "lib/keys.ts"],
        ["app/view.ts", "lib/name.ts"],
        ["lib/old.ts", "lib/keys.ts"],
      ],
    ),
  after = () =>
    city(
      [
        ["app/main.ts", 20],
        ["app/view.ts"],
        ["app/new.ts", 30],
        ["lib/keys.ts"],
        ["lib/renamed.ts"],
        ["lib/quiet.ts"],
      ],
      [
        ["app/main.ts", "app/new.ts"],
        ["app/main.ts", "lib/keys.ts"],
        ["app/view.ts", "lib/renamed.ts"],
      ],
    ),
  git: Told[] = [
    ["M", "app/main.ts", 12, 2, null],
    ["A", "app/new.ts", 29, 0, null],
    ["D", "lib/old.ts", 0, 39, null],
    ["R", "lib/renamed.ts", 1, 1, "lib/name.ts"],
    // Not a file of the city: nothing is said of it.
    ["M", "README.md", 3, 0, null],
  ];

test("two commits make one city with every file of either, each told what was done to it", () => {
  const a = before(),
    b = after(),
    both = together(a, b, git);
  assert.deepEqual(both.files.map((file) => file.path).sort(), [
    "app/main.ts",
    "app/new.ts",
    "app/view.ts",
    "lib/keys.ts",
    "lib/old.ts",
    "lib/quiet.ts",
    "lib/renamed.ts",
  ]);
  const status = (path: string) => both.byPath.get(path)!.diff?.status;
  for (const [path, wanted] of [
    ["app/main.ts", "modified"],
    ["app/new.ts", "added"],
    ["lib/old.ts", "removed"],
    ["lib/renamed.ts", "moved"],
    ["lib/keys.ts", undefined],
  ] as const)
    assert.equal(status(path), wanted, path);
  assert.equal(both.byPath.get("lib/renamed.ts")!.diff!.was, "lib/name.ts");
  assert.deepEqual(both.compared, {
    added: { files: 1, added: 29, deleted: 0 },
    modified: { files: 1, added: 12, deleted: 2 },
    removed: { files: 1, added: 0, deleted: 39 },
    moved: { files: 1, added: 1, deleted: 1 },
  });
  // What ran to and from the file that went still does, file to file.
  assert.deepEqual(both.pairs, [
    ["app/main.ts", "lib/old.ts", 1, 0, 0],
    ["lib/old.ts", "lib/keys.ts", 1, 0, 0],
  ]);
  // A file that went is read as it was, the others as they are.
  both.load!(both.byPath.get("lib/old.ts")!);
  both.load!(both.byPath.get("app/main.ts")!);
  assert.deepEqual(a.read, ["lib/old.ts"]);
  assert.deepEqual(b.read, ["app/main.ts"]);
  // The two cities themselves are not written on.
  assert.equal(a.byPath.get("lib/old.ts")!.diff, undefined);
  assert.equal(b.byPath.get("app/new.ts")!.diff, undefined);
});

test("the city between two commits has a lot for what came and a trace of what went", () => {
  const both = together(before(), after(), git);
  // Enough for a crane in a city that is not a review.
  both.byPath.get("app/main.ts")!.change = {
    added: 90,
    deleted: 0,
    commits: 1,
    local: false,
  };
  const model = projectGraph(both);
  assert.ok(model.reviewed);
  const gone = model.files.get("lib/old.ts")!,
    came = model.files.get("app/new.ts")!;
  // Both stand on ground of their own.
  for (const p of [gone, came]) {
    assert.ok(!p.absent);
    assert.ok(p.tile.w > 0 && p.tile.h > 0);
  }
  // The file that went can still be read, function by function, and the
  // files that depended on it still lead to it.
  assert.deepEqual(
    gone.children.map((fn) => fn.name),
    ["f"],
  );
  assert.deepEqual(
    gone.incoming.map((link) => link.a.id),
    ["app/main.ts"],
  );
  // What a building is told is one number: before the point the kind of
  // change, and after it how much of the file has changed.
  assert.equal(changeCode(came), 1);
  assert.equal(Math.floor(changeCode(gone)), 4);
  const main = changeCode(model.files.get("app/main.ts")!);
  assert.ok(main > 2.5 && main < 3, String(main));
  assert.equal(Math.floor(changeCode(model.files.get("lib/renamed.ts")!)), 3);
  // A file left alone that depends on a changed one is told so; one that
  // depends on none is not.
  const view = model.files.get("app/view.ts")!;
  assert.ok(view.reached);
  assert.equal(changeCode(view), 0.5);
  assert.equal(changeCode(model.files.get("lib/quiet.ts")!), 0);
  // It depends on the moved file, so it is no reason to look at the added one.
  assert.equal(survey(model).reached, 1);
  assert.equal(survey(model, "moved").reached, 1);
  assert.equal(survey(model, "added").reached, 0);
  // The review tells of change in its own way, and no crane does.
  assert.equal(model.cranes.length, 0);
});

test("a review lists the district with the most changed files first, and in it the largest change", () => {
  const files = new Map<string, Place>();
  const folder = (
    id: string,
    ...told: [string, Status?, number?, number?][]
  ) => {
    const parent = { id } as Place;
    for (const [name, status, added = 0, deleted = 0] of told)
      files.set(id + name, {
        id: id + name,
        name,
        parent,
        reached: !status,
        diff: status && { status, added, deleted },
      } as Place);
  };
  folder("a/", ["one", "modified", 900]);
  folder("c/", ["y", "added", 1], ["x", "added", 1]);
  folder(
    "d/",
    ["changed", "modified", 5, 5],
    ["moved", "moved", 10],
    ["came", "added", 10],
    ["gone", "removed", 0, 10],
    ["most", "modified", 6, 5],
    ["user"],
  );
  folder("b/", ["w", "added", 1], ["user"], ["z", "added", 2]);
  // A file that is on its way out of the city is not listed.
  files.set("b/absent", {
    ...files.get("b/z")!,
    id: "b/absent",
    absent: true,
  });
  const { groups, reached } = survey({ files } as Model);
  assert.equal(reached, 2);
  assert.deepEqual(
    groups.map((group) => [group.folder.id, group.files.map((p) => p.name)]),
    [
      // Changes of one size go by their kind, those of one kind by the name.
      ["d/", ["most", "gone", "came", "moved", "changed"]],
      ["b/", ["z", "w"]],
      ["c/", ["x", "y"]],
      ["a/", ["one"]],
    ],
  );
});

test("the cities on either side of a review are each as they are, with the same told of their files", () => {
  const { sides } = together(before(), after(), git);
  const changes = (city: Project) =>
    city.files
      .filter((file) => file.diff)
      .map((file) => file.diff!.status + " " + file.path)
      .sort();
  assert.equal(sides!.before.files.length, 6);
  assert.deepEqual(changes(sides!.before), [
    "modified app/main.ts",
    "moved lib/name.ts",
    "removed lib/old.ts",
  ]);
  assert.equal(sides!.after.files.length, 6);
  assert.deepEqual(changes(sides!.after), [
    "added app/new.ts",
    "modified app/main.ts",
    "moved lib/renamed.ts",
  ]);
  // With nothing taken away, the city between is the city after.
  const nothing = git.filter(([kind]) => kind === "A" || kind === "M");
  const plain = together(
    city([["app/main.ts"]], []),
    city([["app/main.ts"], ["app/new.ts"]], []),
    nothing,
  );
  assert.deepEqual(
    plain.files.map((file) => file.path),
    plain.sides!.after.files.map((file) => file.path),
  );
  const a = projectGraph(plain),
    b = projectGraph(plain.sides!.after);
  for (const [id, p] of a.files)
    assert.deepEqual(p.tile, b.files.get(id)!.tile, id);
});

test("a file renamed into the city is new to it with all its lines", () => {
  const both = together(
    city([["a.ts"]], []),
    city([["a.ts"], ["notes.ts", 25]], []),
    [["R", "notes.ts", 1, 1, "notes.txt"]],
  );
  assert.deepEqual(both.byPath.get("notes.ts")!.diff, {
    status: "added",
    added: 25,
    deleted: 0,
  });
});

test("a building is coloured the stronger, the larger the share of its lines that changed", () => {
  const code = (lines: number, added: number, deleted: number) =>
    changeCode({
      lines,
      diff: { status: "modified", added, deleted },
    } as Place);
  assert.equal(code(100, 20, 5), 2 + 0.99 * 0.25);
  assert.equal(code(200, 20, 5), 2 + 0.99 * 0.125);
  // No more than all of it, and still a change of this kind.
  assert.equal(code(10, 300, 300), 2.99);
});
