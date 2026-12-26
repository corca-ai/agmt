import type {
  LinkKind,
  Model,
  Place,
  Project,
  Site,
  SourceFile,
  Uses,
} from "./types.ts";

// Makes a project of what the analyser wrote, and searches the city made of
// it.

// Folders that tools fill with code that is not the repository's own.
const FOREIGN =
  /(?:^|\/)(?:node_modules|site-packages|zig-cache|\.zig-cache|zig-out|Pods|Carthage|bower_components)\//;

// The files a city is made of. The analyser chooses them by the same rules
// (languages.rs), and a test compares the two.
export function sourceFiles<F extends { path: string }>(files: F[]) {
  return files.filter(
    ({ path }) =>
      /\.(?:rs|tsx?|[cm]?js|jsx|[cm]ts|svelte|vue|astro|py|go|c|h|cc|cpp|cxx|hh|hpp|hxx|zig|java|kts?|scala|cs|php|rb|swift)$/.test(
        path,
      ) && !FOREIGN.test(path),
  );
}

// Of how many numbers a place in the source is made, by the kind of use.
export const SITE = { calls: 5, inheritance: 3, references: 3 };
// Where the next two declarations stand in a row of uses, after those at `at`.
export const following = (uses: Uses, at: number, kind: LinkKind) =>
  at + 3 + uses[at + 2] * SITE[kind];
// The places at which the first of the two declarations at `at` uses the other.
export function sitesAt(uses: Uses, at: number, kind: LinkKind) {
  const sites: Site[] = [],
    end = following(uses, at, kind);
  for (let i = at + 3; i < end; i += SITE[kind])
    sites.push(uses.slice(i, i + SITE[kind]) as Site);
  return sites;
}

// Gives each file the functions in it and makes the files known by path.
export function indexProject(data: any): Project {
  const files: SourceFile[] = sourceFiles(data.files);
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const file of files) file.keys = [];
  for (const key of Object.keys(data.nodes))
    byPath.get(data.nodes[key].file)?.keys.push(key);
  return { ...data, files, byPath };
}

// A name as it is compared: in small letters, and with each letter that can be
// written in two ways written in one. A Mac may write "é" or "한" in parts.
const plainly = (text: string) => text.normalize().toLowerCase();

// Every file and symbol of a model with its names as they are compared. The
// list is made once per model, because a search reads it at every key.
interface Entry {
  point: Place;
  id: string;
  name: string;
  // Of a file, the code in it that is outside every declaration.
  top?: Place;
}
const written = new WeakMap<Model, Entry[]>();
function entries(model: Model) {
  let all = written.get(model);
  if (!all) {
    all = [];
    for (const group of [model.files, model.symbols])
      for (const point of group.values()) {
        // That code has the name of its file, which is in the list already.
        if (point.whole) continue;
        all.push({
          point,
          id: plainly(point.id),
          name: plainly(point.name),
          top:
            point.level === 1 ? point.children.find((p) => p.whole) : undefined,
        });
      }
    written.set(model, all);
  }
  return all;
}
// What a search finds: the `limit` best of the files and symbols whose name
// or path contains every word, how many there are in all, and the files to
// light on the map, which are the files found and those of the symbols found.
//
// The best is a name that is the word itself, then a name that begins with
// it, then a name that contains it, then a path that contains it.
// `calls:name` finds what calls `name`, and `called-by:name` what `name`
// calls. The code of a file outside every declaration counts for the file.
export function seek(model: Model, query: string, limit = 60) {
  const terms = plainly(query).split(/\s+/).filter(Boolean);
  const found: { point: Place; rank: number; id: string }[] = [],
    files = new Set<Place>();
  if (terms.length)
    scan: for (const { point, id, name, top } of entries(model)) {
      // The file is not there at this commit.
      if (point.absent || point.parent?.absent) continue;
      let rank = 0;
      for (const term of terms) {
        if (term.startsWith("calls:") || term.startsWith("called-by:")) {
          const out = term.startsWith("calls:");
          const other = term.slice(term.indexOf(":") + 1);
          const met = (p: Place) =>
            p[out ? "outgoing" : "incoming"].some(
              (arc) =>
                arc.calls &&
                plainly((out ? arc.b : arc.a).name).includes(other),
            );
          if (!met(point) && !(top && met(top))) continue scan;
        } else if (name === term) rank += 0;
        else if (name.startsWith(term)) rank += 1;
        else if (name.includes(term)) rank += 2;
        else if (id.includes(term)) rank += 3;
        else continue scan;
      }
      found.push({ point, rank, id });
      files.add(point.level === 2 ? point.parent : point);
    }
  found.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.point.level - b.point.level ||
      a.point.name.length - b.point.name.length ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return {
    list: found.slice(0, limit).map((f) => f.point),
    total: found.length,
    files,
  };
}
