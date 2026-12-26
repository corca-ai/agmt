import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { cityWithPast, openCity } from "../ui/load.ts";
import { fanIn } from "../ui/mapRender.ts";
import { indexProject } from "../ui/model.ts";
import {
  projectGraph,
  projectGraphSteps,
  regraphSteps,
} from "../ui/projectGraph.ts";
import { standing } from "../ui/timeline.ts";
import type { Link, Model, Place, Project, SourceFile } from "../ui/types.ts";
import { same } from "./fixtures.ts";
import {
  declared,
  named,
  numbered,
  packProject,
  type Analysis,
} from "./packs.ts";

// The analyser writes a city into web/ in pieces, and writes the same city
// whole with --json for the packer here to cut into pieces. Both must open
// as the same city, at a commit and in a work tree, and a change to one
// file must leave every piece but that file's as it was. The same goes for
// the past of a city: each of its commits must be the city the analyser
// writes of that commit alone.

// The build made last: the one that was made from the source as it is.
const agmt = ["release", "debug"]
  .map((kind) =>
    join(
      import.meta.dirname,
      "../target",
      kind,
      process.platform === "win32" ? "agmt.exe" : "agmt",
    ),
  )
  .filter(existsSync)
  .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

// A city as the manifest lists it.
interface Listed {
  name: string;
  main: string;
  packs: string[];
  timeline?: string;
  revision?: string;
  history?: number;
}

const unpack = (bytes: Uint8Array) =>
  JSON.parse(gunzipSync(bytes).toString("utf8"));

// What is in most files of the repository: a class and a function that use
// those of another file.
const unit = (i: number) =>
  `import { Base, clamp } from "./lib/base";\nexport class C${i} extends Base {}\nexport function f${i}(n: number) {\n  return clamp(n + ${i});\n}\n`;

// A repository with two commits in a temporary folder, and the analyser
// writing its cities into `web` beside it.
function workshop(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "agmt-store-")),
    repo = join(root, "town"),
    gitConfig = join(root, "gitconfig");
  // On Windows a program that has just ended may hold a file a little longer.
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  mkdirSync(join(repo, "src/lib"), { recursive: true });
  // Nothing that the user or the system has set for Git counts here.
  writeFileSync(gitConfig, "");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_CACHE_HOME: join(root, "cache"),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: repo, env, encoding: "utf8" },
    );
  const write = (path: string, text: string) =>
    writeFileSync(join(repo, path), text);
  git("init", "-q");
  write(
    "src/lib/base.ts",
    "export class Base {}\nexport const LIMIT = 3;\nexport function clamp(n: number) {\n  return Math.min(n, LIMIT);\n}\n",
  );
  // Enough files for more than one piece.
  for (let i = 0; i < 70; i++) write(`src/f${i}.ts`, unit(i));
  write(
    "src/tool.rs",
    "struct Cube { size: usize }\nimpl Cube { fn grow(&self) -> usize { helper(self.size) } }\nfn helper(n: usize) -> usize { n + 1 }\n",
  );
  write("notes.md", "not read\n");
  git("add", ".");
  git("commit", "-qm", "one");
  write(
    "src/f7.ts",
    `import { clamp } from "./lib/base";\nexport function f7(n: number) {\n  return clamp(clamp(n));\n}\n`,
  );
  git("commit", "-qam", "two");

  const inWeb = (path: string) => join(root, "web", path);
  // Runs the analyser, with more in its environment where that is given, and
  // returns what it prints.
  const analyse = (args: string[], more: NodeJS.ProcessEnv = {}) =>
    execFileSync(agmt, [repo, "--write", ...args], {
      cwd: root,
      env: { ...env, ...more },
      stdio: "pipe",
      encoding: "utf8",
    });
  const listed = (): Listed[] =>
    JSON.parse(readFileSync(inWeb("manifest.json"), "utf8")).cities;
  const read = (path: string) => unpack(readFileSync(inWeb(path)));
  return {
    git,
    write,
    inWeb,
    analyse,
    listed,
    read,
    revision: (name: string) => git("rev-parse", name).trim(),
    // The city as it opens from the pieces the analyser wrote.
    async opened(...args: string[]) {
      analyse(args);
      const city = listed().at(-1)!;
      const project = indexProject(
        await openCity(city.main, async (path) => read(path)),
      );
      for (const file of project.files)
        file.source = read(project.chunks![file.chunk!])[file.slot!];
      return { city, project };
    },
    // The city as the analyser writes it whole.
    whole(...args: string[]): Analysis {
      analyse([...args, "--json", "whole.json"]);
      return JSON.parse(readFileSync(join(root, "whole.json"), "utf8"));
    },
  };
}

// What is in a city as the analyser wrote it whole, and as it opens from
// pieces that were cut out of that here.
const indexed = (analysis: Analysis) =>
  indexProject(numbered(structuredClone(analysis), declared(analysis)));
async function repacked(analysis: Analysis) {
  const packs = new Map<string, Uint8Array>();
  const { main } = packProject(analysis, (name, bytes) =>
    packs.set(name, bytes),
  );
  return indexProject(
    await openCity(main, async (path) => unpack(packs.get(path)!)),
  );
}

// What is said of a file, without where it is kept and what is in it.
const facts = ({ chunk, slot, lines, source, ...file }: SourceFile) => file;

function assertSame(ours: Project, theirs: Project) {
  assert.deepEqual(ours.files.map(facts), theirs.files.map(facts));
  for (const key of [
    "nodes",
    "names",
    "new",
    "references",
    "inheritance",
    "project",
    "revision",
  ] as const)
    assert.deepEqual(ours[key], theirs[key], key);
  // The order of the functions counts as well: links are written by it.
  assert.deepEqual(Object.keys(ours.nodes), Object.keys(theirs.nodes));
}
// The same where the links may come in another order.
function assertSameUnordered(ours: Project, theirs: Project) {
  const sorted = (links: unknown[]) =>
    links.map((link) => JSON.stringify(link)).sort();
  assert.deepEqual(ours.files.map(facts), theirs.files.map(facts));
  assert.deepEqual(ours.nodes, theirs.nodes);
  const [mine, other] = [named(ours), named(theirs)];
  for (const kind of ["new", "references", "inheritance"] as const)
    assert.deepEqual(sorted(mine[kind]), sorted(other[kind]), kind);
  assert.equal(ours.revision, theirs.revision);
}

const options = { skip: !agmt && "the analyser is not built" };

test(
  "the analyser's pieces open as the city it writes whole",
  options,
  async (t) => {
    const { git, write, inWeb, listed, opened, whole, revision } = workshop(t);
    const first = await opened("--rev", "HEAD~1", "--name", "before"),
      second = await opened("--rev", "HEAD", "--name", "after");

    await t.test("at a commit, with nothing checked out", async () => {
      const { city, project } = second;
      assert.equal(city.revision, revision("HEAD"));
      // Every file but the notes, each of the seventy with its class and its
      // call. One of them lost its class in the second commit.
      assert.equal(project.files.length, 72);
      assert.ok(named(project).new.length >= 70);
      assert.ok(named(project).inheritance.length >= 69);
      const analysis = whole("--rev", "HEAD", "--name", "after");
      assertSame(project, indexed(analysis));
      assertSame(project, await repacked(analysis));
      assert.equal(
        project.byPath.get("src/f7.ts")!.source,
        git("show", "HEAD:src/f7.ts"),
      );
    });

    await t.test(
      "two commits share every piece but those of a changed file",
      () => {
        const changed = second.city.packs.filter(
          (pack) => !first.city.packs.includes(pack),
        );
        assert.ok(second.city.packs.length >= 4);
        // Its source is in one piece and what was found in it in another.
        assert.ok(
          changed.length >= 1 && changed.length <= 2,
          `${changed.length} pieces have changed`,
        );
      },
    );

    await t.test(
      "in a work tree with a changed file and a new one",
      async () => {
        const nine = "export const nine = 9;\n";
        write("src/f9.ts", nine);
        write("src/fresh.ts", "export function fresh() {\n  return 1;\n}\n");
        const { city, project } = await opened();
        assertSame(project, indexed(whole()));
        assert.equal(city.revision, undefined);
        const file = (path: string) => project.byPath.get(path)!;
        assert.equal(file("src/f9.ts").source, nine);
        assert.equal(file("src/f9.ts").change!.local, true);
        assert.equal(file("src/fresh.ts").change!.added, 3);
        assert.equal(file("src/f8.ts").change, undefined);
      },
    );

    await t.test(
      "every city is listed, and every piece of each is there",
      () => {
        assert.deepEqual(
          listed().map((city) => city.name),
          ["before", "after", "town"],
        );
        for (const { name, main, packs } of listed())
          for (const pack of [main, ...packs])
            assert.ok(existsSync(inWeb(pack)), `${pack} of ${name}`);
      },
    );
  },
);

const linksOf = (model: Model, level: number) =>
  model.levels[level].links.map((link: Link) => [
    link.a.id,
    link.b.id,
    link.weight,
    link.calls,
    link.inheritance,
    link.references,
  ]);
const placeOf = ({ x, y, tile, plot }: Place) => ({ x, y, tile, plot });

// The city at a commit in numbers is the city the analyser writes of that
// commit alone, as far as numbers go.
function assertSketch(sketch: Project, theirs: Project, exact: Model) {
  assert.equal(sketch.revision, theirs.revision);
  const paths = (project: Project) => project.files.map((f) => f.path).sort();
  assert.deepEqual(paths(sketch), paths(theirs));
  for (const file of sketch.files)
    for (const fact of [
      "age",
      "born",
      "first",
      "commits",
      "lineAge",
      "change",
    ] as const)
      assert.deepEqual(
        file[fact],
        theirs.byPath.get(file.path)![fact],
        `${fact} of ${file.path}`,
      );
  // Counted without making the city: what the height of each building
  // stands for, as the city made of that commit has it.
  const now = standing(sketch);
  assert.ok(!now.there("src/never.ts"));
  for (const [path, p] of exact.files) {
    assert.ok(now.there(path), path);
    assert.equal(now.floors(path), fanIn(p), path);
  }
}

// A city that was laid out from numbers stands as the one laid out from
// files and from nothing.
function assertLaidOut(town: Model, exact: Model) {
  assert.equal(town.files.size, exact.files.size);
  for (const [id, p] of exact.files) {
    const q = town.files.get(id)!;
    assert.deepEqual(placeOf(q), placeOf(p), id);
    assert.equal(q.lines, p.lines, id);
    assert.equal(q.village, p.village, id);
  }
  for (const level of [0, 1])
    assert.deepEqual(linksOf(town, level), linksOf(exact, level));
  for (const link of town.levels[1].links) assert.ok(link.route, "a route");
}

// Tells `town` again with what is in its files. That goes a part at a time,
// and until the last part the city that is drawn has its files as they were.
function toldAgain(town: Model, project: Project) {
  const were = [...town.files.values()].map(
    (p) => [p, p.incoming, p.outgoing, p.children] as const,
  );
  const parts = regraphSteps(town, project);
  for (;;) {
    const part = parts.next();
    if (part.done) return part.value;
    for (const [p, incoming, outgoing, children] of were)
      assert.ok(
        p.incoming === incoming &&
          p.outgoing === outgoing &&
          p.children === children,
        p.id + " was touched on the way",
      );
  }
}

// The city that was told again has the very folders and files of the one it
// was made of, nothing has moved, and what is in the files is there.
function assertToldAgain(next: Model, town: Model, exact: Model) {
  same(next.files, town.files);
  const known = (p: Place) =>
    p === town.files.get(p.id) || town.folders.includes(p);
  for (const { points, links } of next.levels.slice(0, 2)) {
    for (const p of points) assert.ok(known(p), p.id);
    for (const { a, b } of links)
      assert.ok(known(a) && known(b), `${a.id} to ${b.id}`);
  }
  for (const p of next.symbols.values())
    same(p.parent, town.files.get(p.parent.id));
  for (const [id, p] of next.files) {
    const there = exact.files.get(id)!;
    assert.deepEqual(placeOf(p), placeOf(there), id);
    assert.deepEqual(
      p.children.map((child) => child.id),
      there.children.map((child) => child.id),
    );
    for (const child of p.children)
      assert.ok(Number.isFinite(child.y), child.id);
  }
  assert.deepEqual(
    [...next.symbols.keys()].sort(),
    [...exact.symbols.keys()].sort(),
  );
  for (const link of next.levels[1].links) assert.ok(link.route, "a route");
}

test(
  "a city plays its past, and each commit is the city the analyser writes of it alone",
  options,
  async (t) => {
    const shop = workshop(t),
      { git, write, inWeb, analyse, listed, read, whole, revision } = shop;
    write("notes.md", "still not read\n");
    git("commit", "-qm", "three", "notes.md");
    git("rm", "-q", "src/f3.ts");
    git("commit", "-qm", "four");
    // Of these only the file that comes changes the ground: the other keeps
    // its length and what it depends on.
    const nine = unit(9).replace("+ 9", "+ 99");
    write("src/f9.ts", nine);
    write("src/fresh.ts", "export function fresh() {\n  return 1;\n}\n");
    const commits = ["HEAD~3", "HEAD~2", "HEAD~1", "HEAD"].map(revision);
    // What each did to the one before it, the work tree last.
    const none = { added: [], modified: [], removed: [] };
    const did = [
      none,
      { ...none, modified: ["src/f7.ts"] },
      // A commit that touched no file of the city left it as it was.
      none,
      { ...none, removed: ["src/f3.ts"] },
      { ...none, added: ["src/fresh.ts"], modified: ["src/f9.ts"] },
    ];
    const written = (name: string, args: string[], more: NodeJS.ProcessEnv) => {
      analyse([...args, "--history", "10", "--name", name], more);
      return listed().find((city) => city.name === name)!;
    };
    // Few commits to a piece, so that going from one to another crosses from
    // piece to piece.
    const city = written("played", [], { AGMT_SEGMENT: "2" }),
      timeline = city.timeline!;
    assert.equal(read(timeline).segments.length, 2);

    await t.test("every piece of the past is listed and there", () => {
      assert.equal(city.history, undefined);
      assert.ok(city.packs.includes(timeline));
      for (const pack of city.packs) assert.ok(existsSync(inWeb(pack)), pack);
    });

    const fetched = async (path: string) => read(path);
    // Whoever serves the page makes the whole city at a commit when asked.
    const asked: string[] = [];
    const ask = async (name: string, revision: string) => {
      asked.push(revision);
      return JSON.parse(
        analyse(["--rev", revision, "--name", name, "--unlisted"]),
      );
    };
    const last = (await cityWithPast(
        city,
        { cities: ["played"] },
        fetched,
        ask,
      ))!,
      line = last.timeline!;

    await t.test("it opens at the last commit and knows the others", () => {
      assert.equal(last.at, 4);
      assert.deepEqual(last.cities, ["played"]);
      assert.deepEqual(
        last.past!.map((frame) => frame.subject),
        ["one", "two", "three", "four", "Uncommitted changes"],
      );
    });

    const plan = {};
    // Back and forth, within a piece and from one to another.
    for (const k of [4, 3, 2, 0, 1, 0, 4])
      await t.test(
        `${last.past![k].subject}, whichever way it is come to`,
        async () => {
          const theirs = indexed(
            whole(...(k < commits.length ? ["--rev", commits[k]] : [])),
          );
          // The shape of the island goes by the name.
          theirs.project = last.project;
          const exact = projectGraph(theirs);
          const sketch = await line.at(k);
          assert.equal(sketch.at, k);
          assert.deepEqual(sketch.changed, did[k]);
          assertSketch(sketch, theirs, exact);
          // It is laid out from what the city before it left. One begun and
          // given up half way leaves nothing behind it.
          const begun = projectGraphSteps(sketch, plan);
          for (let i = 0; i < 12; i++) begun.next();
          const town = projectGraph(sketch, plan);
          assertLaidOut(town, exact);
          // The whole city at the commit is the one written whole, or one made
          // when it is asked for.
          const ours = (await line.whole(k))!;
          assert.equal(ours.at, k);
          assertSameUnordered(ours, theirs);
          assertToldAgain(toldAgain(town, ours), town, exact);
        },
      );

    await t.test(
      "only commits that were not written whole are asked for, and once",
      () => {
        const wanted = [3, 2, 0, 1].map((k) => commits[k]);
        assert.deepEqual(asked, wanted);
      },
    );

    await t.test(
      "the same city again keeps every district and road",
      async () => {
        const again = projectGraph(await line.at(4), plan);
        assert.equal(again.kept, again.levels[0].points.length);
        assert.ok(again.same);
      },
    );

    await t.test("a file as it was is read when it is asked for", async () => {
      const early = (await line.whole(0))!,
        file = early.byPath.get("src/f7.ts")!;
      await early.load!(file);
      assert.equal(file.source, git("show", `${commits[0]}:src/f7.ts`));
    });

    await t.test(
      "with no one to ask there is the city in numbers and no more",
      async () => {
        const quiet = (await cityWithPast(city, {}, fetched, null))!.timeline!;
        assert.equal(await quiet.whole(0), null);
        assert.equal((await quiet.whole(4))!.at, 4);
        const early = await quiet.at(0);
        assert.equal(early.files.length, 72);
        // Code opens for the last commit alone.
        await assert.rejects(async () => early.load!(early.files[0]));
        const now = await quiet.at(4),
          file = now.byPath.get("src/f9.ts")!;
        await now.load!(file);
        assert.equal(file.source, nine);
      },
    );

    await t.test(
      "a city of many pieces is shown in numbers first",
      async () => {
        const large = { ...city, packs: Array<string>(24).fill(timeline) },
          opened = (soon: boolean) =>
            cityWithPast(large, {}, fetched, null, () => soon);
        const numbers = (await opened(true))!;
        assert.deepEqual([numbers.at, numbers.sketch], [4, true]);
        assertSameUnordered((await numbers.timeline!.whole(4))!, last);
        // Where numbers will not do, all of it is read before it is shown.
        const whole = (await opened(false))!;
        assert.equal(whole.sketch, undefined);
        assertSameUnordered(whole, last);
      },
    );

    await t.test(
      "cut into other pieces it is the same past, and asked for again nothing of it is written again",
      async () => {
        const args = ["--rev", "HEAD"];
        // Each commit has its own piece here, and with so many pieces several
        // are made at a time. The analyser itself checks that linking each
        // commit from the one before comes to what linking it whole does.
        const once = written("fixed", args, {
          AGMT_CHECK: "1",
          AGMT_SEGMENT: "1",
        });
        assert.equal(read(once.timeline!).segments.length, 4);
        const cut = (await cityWithPast(once, {}, fetched, null))!.timeline!;
        for (const k of commits.keys()) {
          const [ours, theirs] = [await cut.at(k), await line.at(k)];
          assert.deepEqual(ours.files, theirs.files);
          assert.deepEqual(ours.pairs!.sort(), theirs.pairs!.sort());
        }
        // A file that is written again is another file under the same name.
        const files = () => once.packs.map((pack) => statSync(inWeb(pack)).ino);
        const before = files(),
          twice = written("fixed", args, { AGMT_SEGMENT: "1" });
        assert.equal(read(once.timeline!).frames.length, 4);
        assert.equal(twice.timeline, once.timeline);
        assert.deepEqual(twice.packs, once.packs);
        assert.deepEqual(files(), before);
      },
    );
  },
);
