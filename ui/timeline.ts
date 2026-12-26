import type { Frame, Pair, Project, SourceFile } from "./types.ts";
import { sourceFiles } from "./model.ts";
import { massOf } from "./mapLayout.ts";

// The past of a city. Only the city at the last commit is written in full.
// Of the earlier commits only the numbers that draw a city are written: how
// long each file is, when it was written, and which files depend on which.
// A piece holds a hundred commits or so. It says how the city stands at the
// first of them and what each commit after that did, so the page reads only
// the pieces around the commit it shows.
//
// The changes of a file are told as moments, not as days ago, so that what is
// written of the file holds at every commit that leaves it alone. All times
// are in seconds.
const DAY = 86400,
  // How far back changes count as recent, for cranes and beacons.
  RECENT = 14 * DAY;

// A file as it is written in a piece.
interface Form {
  lines: number;
  // When it was changed last and first, and by how many commits in all.
  last?: number;
  first?: number;
  commits?: number;
  // When the middle one of its lines, by age, was written.
  mid?: number;
  // Its recent changes one by one, with the lines put in and taken out, and
  // the lines of its uncommitted changes.
  recent?: [time: number, put: number, taken: number][];
  local?: [put: number, taken: number];
  unavailable?: boolean;
}
// How many calls, extensions and names run between two files.
type Counts = [calls: number, inheritance: number, references: number];
// The files a commit added, changed and took away, by their numbers.
type Marks = [added: number[], modified: number[], removed: number[]];
// What a commit did: the files with what each became, and the pairs of files
// whose counts it changed, as five numbers each: two files and `Counts`.
interface Step {
  files: [at: number, form: Form | null][];
  pairs: number[];
  marks: Marks;
}
interface Piece {
  base: number;
  n: number;
  paths: string[];
  // Which of its files a city shows.
  shown: boolean[];
  files: (Form | undefined)[];
  // By the number of the one file times `n` and that of the other.
  pairs: Map<number, Counts>;
  steps: Step[];
  marks: Marks;
}
// What takes a commit back. `moved` says whether the commit changed what the
// ground is laid out from.
interface Back {
  files: [at: number, form: Form | undefined][];
  pairs: [key: number, counts: Counts | undefined][];
  moved?: boolean;
}
// The city at commit `k` in numbers, and what leads back from there to the
// first commit of its piece, which is number `s`.
interface Cursor {
  s: number;
  piece: Piece;
  k: number;
  forms: (Form | undefined)[];
  pairs: Map<number, Counts>;
  undone: Back[];
  shape: object;
}
// The past as it is written beside a city: its commits, and the pieces with
// the number of the commit each begins at.
interface Written {
  frames: Frame[];
  segments: { base: number; piece: string }[];
  // When it was made, if it ends with the work tree. Its ages count from then,
  // as those of the city written beside it do.
  now?: number;
}
// The city at the last commit, or only its name and a `whole` that reads it.
interface Tip {
  project: string;
  cities?: string[];
  whole?: () => Promise<Project>;
  [more: string]: any;
}
export interface Timeline {
  frames: Frame[];
  // The city at a commit, in numbers.
  at(k: number): Promise<Project>;
  // The city at a commit with everything that is in its files. Nothing, where
  // no server can make it.
  whole(k: number): Promise<Project | null>;
  // The city the page opens with: the one at the last commit.
  first(): Project;
}
// What the analyser would say of a file in a city at the moment `now`. It is
// asked for every file at every commit played, so nothing is made on the way.
function fileAt(path: string, form: Form, now: number): SourceFile {
  if (form.unavailable) return { path, unavailable: true, keys: [] };
  const days = (time: number | undefined) =>
    time == null ? 0 : Math.floor(Math.max(0, now - time) / DAY);
  const { lines, first, last, mid, recent, local } = form;
  const file: SourceFile = {
    path,
    lines,
    age: local ? 0 : days(last),
    born: days(first),
    commits: form.commits ?? 0,
    lineAge: days(mid),
    keys: [],
    outline: [],
  };
  if (first != null) file.first = first;
  let added = local ? local[0] : 0,
    deleted = local ? local[1] : 0,
    commits = 0;
  if (recent)
    for (const [time, put, taken] of recent)
      if (time >= now - RECENT) {
        added += put;
        deleted += taken;
        commits++;
      }
  if (commits || local)
    file.change = { added, deleted, commits, local: !!local };
  return file;
}

// How the buildings of a city drawn at one commit stand at another: which
// of its files are there, and how many floors each has, as `fanIn` in the
// renderer counts them.
export function standing(city: Project) {
  const into = new Map<string, number>();
  for (const [, b] of city.pairs!) into.set(b, (into.get(b) ?? 0) + 1);
  return {
    there: (path: string) => city.byPath.has(path),
    floors: (path: string) => Math.log2(1 + (into.get(path) ?? 0)),
  };
}

// Whether a commit that turns the file `was` into `now` leaves the ground of
// the city as it is: the file neither comes nor goes, takes as much ground as
// before, and has the same age.
const sameGround = (was: Form | undefined, now: Form | null) =>
  !was === !now &&
  (!now ||
    (massOf(was!.lines) === massOf(now.lines) && was!.first === now.first));

// How many pieces of the past, and how many whole cities, are kept in memory.
const HELD = 4;

// Opens the past of a city. `tip` is the city at the last commit, `timeline`
// is what was written beside it, and `fetchPiece` reads a piece. `askCity`
// gets the whole city at a commit from the server, by the name of the commit.
// It is null where there is no server that makes cities.
export function openTimeline(
  tip: Tip,
  timeline: Written,
  fetchPiece: (path: string) => Promise<any>,
  askCity: ((revision: string) => Promise<Project | null>) | null,
) {
  const frames = timeline.frames,
    last = frames.length - 1,
    segments = timeline.segments;
  const inCity = (path: string) => sourceFiles([{ path }]).length > 0;
  // The piece a commit is in: the last one that begins at or before it.
  function segmentOf(k: number) {
    let s = segments.length - 1;
    while (s > 0 && segments[s].base > k) s--;
    return s;
  }
  const held = new Map<number, Promise<Piece>>();
  function open(s: number) {
    let piece = held.get(s);
    held.delete(s);
    if (!piece) {
      piece = fetchPiece(segments[s].piece).then((written: any): Piece => {
        const n = written.paths.length,
          pairs = new Map<number, Counts>();
        for (let i = 0; i < written.pairs.length; i += 5)
          pairs.set(written.pairs[i] * n + written.pairs[i + 1], [
            written.pairs[i + 2],
            written.pairs[i + 3],
            written.pairs[i + 4],
          ]);
        // A piece does not know where it lies among the commits: the same
        // piece is part of a longer past and of a shorter one.
        return {
          ...written,
          base: segments[s].base,
          n,
          pairs,
          shown: written.paths.map(inCity),
        };
      });
      piece.catch(() => held.delete(s));
    }
    // A map keeps its order, so the piece used longest ago is dropped first.
    held.set(s, piece);
    for (const old of held.keys()) {
      if (held.size <= HELD) break;
      held.delete(old);
    }
    return piece;
  }

  // The city in numbers at the commit asked for last. It goes forward by
  // what each commit did, and back by what is kept in `undone`.
  let cursor: Cursor | undefined,
    queue: Promise<unknown> = Promise.resolve();
  async function seek(k: number) {
    const s = segmentOf(k);
    if (cursor?.s !== s) {
      const piece = await open(s);
      cursor = {
        s,
        piece,
        k: piece.base,
        forms: piece.files.slice(),
        pairs: new Map(piece.pairs),
        undone: [],
        // Stands for all that the ground is laid out from: which files
        // there are, how much ground each takes and how old it is, and how
        // much they depend on each other. While it is the same object, the
        // ground is the same.
        shape: {},
      };
    }
    const { piece, forms, pairs, undone } = cursor,
      n = piece.n;
    while (cursor.k < k) {
      const step = piece.steps[cursor.k - piece.base],
        back: Back = { files: [], pairs: [] };
      let moved = step.pairs.length > 0;
      for (const [at, form] of step.files) {
        back.files.push([at, forms[at]]);
        moved ||= piece.shown[at] && !sameGround(forms[at], form);
        forms[at] = form ?? undefined;
      }
      if (moved) cursor.shape = {};
      back.moved = moved;
      for (let i = 0; i < step.pairs.length; i += 5) {
        const key = step.pairs[i] * n + step.pairs[i + 1],
          now = step.pairs.slice(i + 2, i + 5) as Counts;
        back.pairs.push([key, pairs.get(key)]);
        if (now[0] || now[1] || now[2]) pairs.set(key, now);
        else pairs.delete(key);
      }
      undone.push(back);
      cursor.k++;
    }
    while (cursor.k > k) {
      const back = undone.pop()!;
      if (back.moved) cursor.shape = {};
      for (let i = back.files.length - 1; i >= 0; i--)
        forms[back.files[i][0]] = back.files[i][1];
      for (let i = back.pairs.length - 1; i >= 0; i--) {
        const [key, was] = back.pairs[i];
        if (was) pairs.set(key, was);
        else pairs.delete(key);
      }
      cursor.k--;
    }
  }
  // What every city of this past knows of its place in it.
  const about = (k: number) => ({
    revision: frames[k].revision,
    time: frames[k].time,
    past: frames,
    at: k,
    timeline: line,
  });
  // What a commit did, as Git tells it: the files it added, changed and
  // took away.
  function marks(piece: Piece, k: number) {
    const written =
        k === piece.base ? piece.marks : piece.steps[k - piece.base - 1].marks,
      named = (list: number[]) =>
        list.filter((at) => piece.shown[at]).map((at) => piece.paths[at]);
    return {
      added: named(written[0]),
      modified: named(written[1]),
      removed: named(written[2]),
    };
  }
  // The city at the commit the cursor is at, in numbers: its files with
  // their length and age, and the pairs of files that depend on each other.
  function sketch(): Project {
    const { piece, forms, k } = cursor!,
      now = (k === last && timeline.now) || frames[k].time,
      files: SourceFile[] = [],
      pairs: Pair[] = [];
    for (let at = 0; at < piece.n; at++) {
      const form = forms[at];
      if (!form || !piece.shown[at]) continue;
      files.push(fileAt(piece.paths[at], form, now));
    }
    const there = (at: number) => forms[at] && piece.shown[at];
    for (const [key, [calls, inheritance, references]] of cursor!.pairs) {
      const a = Math.floor(key / piece.n),
        b = key % piece.n;
      if (there(a) && there(b))
        pairs.push([
          piece.paths[a],
          piece.paths[b],
          calls,
          inheritance,
          references,
        ]);
    }
    return {
      project: tip.project,
      cities: tip.cities,
      files,
      byPath: new Map(files.map((file) => [file.path, file])),
      nodes: {},
      names: [],
      new: [],
      inheritance: [],
      references: [],
      pairs,
      sketch: true,
      shape: cursor!.shape,
      changed: marks(piece, k),
      load: async (file: SourceFile) => {
        // What is in the files is known of the last commit alone, and may
        // still have to be read.
        const city = k === last && (await line.whole(k)),
          known = (city && city.byPath.get(file.path)) as
            SourceFile | undefined;
        if (!known?.lines)
          throw new Error("The source at this commit has not been loaded");
        await (city as Project).load?.(known);
        file.source = known.source;
      },
      ...about(k),
    };
  }
  // The whole cities that were asked for, the last few of them.
  const whole = new Map<number, Promise<Project | null>>();
  const line: Timeline = {
    frames,
    // One after another: each starts from where the one before it stopped.
    at(k: number) {
      const made = queue.then(() => seek(k)).then(sketch);
      queue = made.catch(() => {});
      return made;
    },
    whole(k: number) {
      if (k === last)
        return Promise.resolve<Project>(
          tip.whole ? tip.whole() : (tip as unknown as Project),
        ).then((city) => ({
          ...city,
          ...about(k),
        }));
      if (!askCity || !frames[k].revision) return Promise.resolve(null);
      let city = whole.get(k);
      whole.delete(k);
      if (!city) {
        city = askCity(frames[k].revision).then((city) => {
          // One that could not be made this time is asked for again.
          if (!city) whole.delete(k);
          return city && { ...city, cities: tip.cities, ...about(k) };
        });
        city.catch(() => whole.delete(k));
      }
      whole.set(k, city);
      for (const old of whole.keys()) {
        if (whole.size <= HELD) break;
        whole.delete(old);
      }
      return city;
    },
    first: () => ({ ...tip, ...about(last) }) as unknown as Project,
  };
  return line;
}
