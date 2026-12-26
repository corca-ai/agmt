import type {
  CodeNode,
  Diff,
  Model,
  Pair,
  Place,
  Project,
  SourceFile,
  Status,
} from "./types.ts";
import { following } from "./model.ts";

// A review: two commits of a city as one, what it tells of each building, and
// the lists its panels show.

// What Git says was done to a file: a letter for the kind of change, the
// name, the lines put in and taken out, and the name before a renaming.
export type Told = [
  kind: string,
  path: string,
  added: number,
  deleted: number,
  from?: string | null,
];
// The changed files of a district.
interface Group {
  folder: Place;
  files: Place[];
}

// Makes one city of all the files of two commits. It is laid out like any
// other city. An added file stands where it belongs, and a removed file still
// has a lot of its own and is marked as removed.
//
// `before` and `after` are the two cities with everything in their files, and
// `rows` is what Git says was done to the files between them (`/between`).
// Every file that changed says how in `diff`, where `was` is the old name of
// a moved file.
//
// The two cities themselves come with it (`sides`), and their files say in the
// same way what will change or has changed. Seen one after another, the three
// show the change in steps: from `before` to the city made here room is made
// for the new files, and from there to `after` the removed files go and the
// ground closes over their lots.
export function together(before: Project, after: Project, rows: Told[]) {
  const was = before.byPath,
    now = after.byPath,
    diff = new Map<string, Diff>(),
    // The name each renamed file has now, by the name it had.
    renamed = new Map<string, string>();
  for (const [kind, path, added, deleted, from] of rows)
    if (kind === "R" && from && now.has(path) && was.has(from)) {
      diff.set(path, { status: "moved", added, deleted, was: from });
      renamed.set(from, path);
    }
  for (const [kind, path, added, deleted] of rows)
    if (kind === "M" && now.has(path) && was.has(path))
      diff.set(path, { status: "modified", added, deleted });
  // How many lines Git counts in the files it calls added or removed. A file
  // can be new to the city and not to Git, where the city left it out before
  // for its name or for its content. Then all its lines count as added.
  const counted = (kind: string, column: 2 | 3) =>
    new Map(
      rows
        .filter((row) => row[0] === kind)
        .map((row): [string, number] => [row[1], row[column]]),
    );
  const put = counted("A", 2),
    taken = counted("D", 3);
  // Whether a file is added or removed is decided by the two cities, not by
  // Git, since the cities are what is drawn.
  const files = after.files.map((file) => {
    if (!was.has(file.path) && !diff.has(file.path))
      diff.set(file.path, {
        status: "added",
        added: put.get(file.path) ?? file.lines ?? 0,
        deleted: 0,
      });
    const change = diff.get(file.path);
    return change ? { ...file, diff: change } : file;
  });
  const gone = new Set<string>();
  for (const file of before.files) {
    if (now.has(file.path) || renamed.has(file.path)) continue;
    gone.add(file.path);
    const change: Diff = {
      status: "removed",
      added: 0,
      deleted: taken.get(file.path) ?? file.lines ?? 0,
    };
    diff.set(file.path, change);
    files.push({ ...file, diff: change });
  }
  // The functions of the removed files, so that these can still be opened.
  const nodes: Record<string, CodeNode> = { ...after.nodes };
  for (const path of gone)
    for (const key of was.get(path)!.keys ?? [])
      if (!(key in nodes)) nodes[key] = before.nodes[key];
  // The dependencies of the removed files, from file to file. The lines they
  // are on are left out: the file at the other end may have changed since,
  // and its lines with it.
  const home = new Map<string, string>();
  for (const file of before.files) {
    const path = renamed.get(file.path) ?? file.path;
    for (const key of file.keys ?? []) home.set(key, path);
    for (const item of file.outline ?? []) {
      const key = item.symbolKey ?? item.classKey;
      if (key) home.set(key, path);
    }
  }
  const ran = new Map<string, Pair>(),
    homes = before.names.map((key) => home.get(key));
  for (const [column, [kind, uses]] of (
    [
      ["calls", before.new],
      ["inheritance", before.inheritance],
      ["references", before.references],
    ] as const
  ).entries())
    for (let at = 0; at < uses.length; at = following(uses, at, kind)) {
      const a = homes[uses[at]],
        b = homes[uses[at + 1]];
      if (!a || !b || a === b || !(gone.has(a) || gone.has(b))) continue;
      const key = a + "\0" + b;
      let pair = ran.get(key);
      if (!pair) ran.set(key, (pair = [a, b, 0, 0, 0]));
      (pair as any[])[2 + column]++;
    }
  const count = (status: Status) => {
    let files = 0,
      added = 0,
      deleted = 0;
    for (const change of diff.values())
      if (change.status === status) {
        files++;
        added += change.added;
        deleted += change.deleted;
      }
    return { files, added, deleted };
  };
  const compared = {
    added: count("added"),
    modified: count("modified"),
    removed: count("removed"),
    moved: count("moved"),
  };
  const side = (city: Project, files: SourceFile[]): Project => ({
    ...city,
    files,
    byPath: new Map(files.map((file) => [file.path, file])),
    compared,
  });
  const between: Project = {
    ...side(after, files),
    nodes,
    pairs: [...(after.pairs ?? []), ...ran.values()],
    load: (file) =>
      (file.diff?.status === "removed" ? before : after).load!(file),
  };
  between.sides = {
    // A file that will be moved stands under its old name here and says the
    // new one.
    before: side(
      before,
      before.files.map((file) => {
        const now = renamed.get(file.path),
          change = diff.get(now ?? file.path);
        return !change || change.status === "added"
          ? file
          : {
              ...file,
              diff: now ? { ...change, was: undefined, now } : change,
            };
      }),
    ),
    between,
    after: side(
      after,
      files.filter((file) => file.diff?.status !== "removed"),
    ),
  };
  return between;
}

// What the GPU is told of the change to a file, as one number: the kind of
// change before the decimal point (1 added, 2 modified, 3 moved, 4 removed)
// and the share of changed lines after it. An unchanged file that depends on
// a changed one is 0.5, and any other unchanged file 0.
const KINDS = { added: 1, modified: 2, moved: 3, removed: 4 };
export function changeCode(p: Place) {
  const change = p.diff;
  if (!change) return p.reached ? 0.5 : 0;
  const lines = Math.max(p.lines || 0, change.deleted, 1),
    much = Math.min(1, (change.added + change.deleted) / lines);
  return KINDS[change.status] + (change.status === "added" ? 0 : 0.99 * much);
}

// The colour of each kind of change. None of them is a colour of a selection,
// since both are seen at once.
export const colors = {
  added: "#5fd08c",
  modified: "#e9df52",
  moved: "#b79cf2",
  removed: "#ff6b5e",
};
const ORDER = ["removed", "added", "moved", "modified"];

// The changed files of a city made by `together`, district by district: the
// district with the most of them first, and in each the files with the most
// changed lines first. `reached` is how many unchanged files depend on them.
// With `only` both are told of the files with that kind of change alone.
export function survey(model: Model, only: Status | "" = "") {
  const told = (p: Place) => !!p.diff && (!only || p.diff.status === only);
  const groups = new Map<Place, Group>();
  let reached = 0;
  for (const p of model.files.values()) {
    if (p.absent) continue;
    if (p.reached && (!only || p.outgoing.some((link) => told(link.b))))
      reached++;
    if (!told(p)) continue;
    let group = groups.get(p.parent);
    if (!group) groups.set(p.parent, (group = { folder: p.parent, files: [] }));
    group.files.push(p);
  }
  const weight = (p: Place) => p.diff!.added + p.diff!.deleted;
  const list = [...groups.values()];
  for (const group of list)
    group.files.sort(
      (p: Place, q: Place) =>
        weight(q) - weight(p) ||
        ORDER.indexOf(p.diff!.status) - ORDER.indexOf(q.diff!.status) ||
        (p.id < q.id ? -1 : 1),
    );
  list.sort(
    (a, b) =>
      b.files.length - a.files.length || (a.folder.id < b.folder.id ? -1 : 1),
  );
  return { groups: list, reached };
}

// The cities a review can be turned to.
export const SIDES: [name: string, label: string, title: string][] = [
  ["before", "Before", "The city before the change"],
  ["between", "Changes", "Added and removed files together in one city"],
  ["after", "After", "The city after the change"],
];
// The kinds of change with the sign and the word the page has for each.
export const CHANGES: [kind: Status, sign: string, word: string][] = [
  ["added", "+", "added"],
  ["modified", "~", "changed"],
  ["moved", "→", "moved"],
  ["removed", "−", "removed"],
];
