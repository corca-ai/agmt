// Makes the model of a city from what the analyser wrote: a place for every
// folder, file and declaration, a link for what runs between them at each of the
// three levels, and which files are marked by a crane, a beacon or a landmark.
// `layoutSteps` then gives the places their ground.

import type {
  Aside,
  Engine,
  Level,
  Link as Line,
  LinkKind,
  Model,
  Pair,
  Place,
  Plan,
  Project,
  Site,
  SourceFile,
  Steps,
  Street,
  Uses,
  Ways,
} from "./types.ts";
import { following, sitesAt } from "./model.ts";
import { hotspots } from "./cranes.ts";
import { unstable } from "./beacons.ts";
import { landmarks } from "./landmarks.ts";
import { prominenceSteps } from "./prominence.ts";
import { identify, compare } from "./spatial.ts";
import { layoutSteps, seat } from "./mapLayout.ts";
import { buildStreets } from "./streets.ts";
import { eras } from "./massing.ts";

const layouts = new WeakMap<Project, Model>();
// The links of a place that has this many or fewer are looked through one by one
// (`linkSymbols`).
const FEW = 12;
const KINDS: LinkKind[] = ["calls", "inheritance", "references"];
// The lines of a text, without making a list of its line ends to count them.
// A newline at the end begins no further line.
function lineCount(text: string) {
  let n = text && !text.endsWith("\n") ? 1 : 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n++;
  return n;
}
function point(
  level: number,
  id: string,
  name: string,
  parent: Place | null,
): Place {
  return {
    level,
    id,
    name,
    parent,
    x: 0,
    y: 0,
    r: 1,
    degree: 0,
    children: [],
    incoming: [],
    outgoing: [],
    internal: 0,
  } as unknown as Place;
}
// A folder or a file. All that the city will say of it has its room from the
// start: a place that grew field by field was copied over and over, and there
// are thousands of them in every city.
function lot(level: number, id: string, name: string, parent: Place) {
  const none = undefined;
  return {
    level,
    id,
    name,
    parent,
    x: 0,
    y: 0,
    r: 1,
    degree: 0,
    children: [],
    incoming: [],
    outgoing: [],
    internal: 0,
    order: 0,
    lines: none,
    absent: none,
    unread: none,
    outline: none,
    plain: none,
    diff: none,
    reached: none,
    change: none,
    age: none,
    born: none,
    first: none,
    lineAge: none,
    commits: none,
    era: none,
    crane: none,
    beacon: none,
    landmark: none,
    monument: none,
    village: none,
    built: none,
    mass: none,
    region: none,
    ground: none,
    rings: none,
    center: none,
    plot: none,
    tile: none,
    flat: none,
    door: none,
    gate: none,
    scale: none,
    readZoom: none,
  } as unknown as Place;
}

// What is left of the path of a folder without its first parts, from the whole of
// it to its last part, and a number for each such text. A city has nearly the
// folders of the one before it, so they are taken apart only once.
const numbers = new Map<string, number>(),
  endingsOf = new Map<string, { ends: number[]; names: string[] }>();
function endings(id: string) {
  let found = endingsOf.get(id);
  if (!found) {
    endingsOf.set(id, (found = { ends: [], names: [] }));
    const path = id.slice(0, -1);
    for (let from = 0; from >= 0; from = path.indexOf("/", from) + 1 || -1) {
      const name = path.slice(from);
      if (!numbers.has(name)) numbers.set(name, numbers.size);
      found.ends.push(numbers.get(name)!);
      found.names.push(name);
    }
  }
  return found;
}

// The city of a repository at one commit. `plan` is what the city laid out
// before it left, the same repository at another commit: with it most of the
// city is laid out as it was. It is changed to what this city leaves.
export function projectGraph(project: Project, plan?: Plan): Model {
  if (!plan && layouts.has(project)) return layouts.get(project)!;
  const steps = projectGraphSteps(project, plan);
  let step = steps.next();
  while (!step.done) step = steps.next();
  if (!plan) layouts.set(project, step.value);
  return step.value;
}

// The same in parts, so that frames of the city before can be drawn between
// them while a large one is made.
export function* projectGraphSteps(
  project: Project,
  plan?: Plan | null,
  engine?: Engine,
  aside?: Aside,
): Steps<Model> {
  const root = point(-1, "", "", null);
  const files = new Map<string, Place>(),
    folders: Place[] = [];
  // A directory keeps its identity regardless of its descendants' sizes.
  const directories = new Map<string, Place>();
  for (const file of project.files) {
    const start = file.path.lastIndexOf("/") + 1;
    const id = file.path.slice(0, start) || "./";
    const name = file.path.slice(start);
    let cluster = directories.get(id);
    if (!cluster) {
      cluster = lot(0, id, id === "./" ? project.project : id, root);
      directories.set(id, cluster);
      root.children.push(cluster);
      folders.push(cluster);
    }
    const f = lot(1, file.path, name, cluster);
    files.set(f.id, f);
    cluster.children.push(f);
  }
  yield;
  // A folder is called by the last part of its path, and by as many parts
  // before it as it takes to tell it from the others: "public" may recur.
  const paths = folders.map((p) => endings(p.id)),
    met = new Uint32Array(numbers.size);
  for (const { ends } of paths) for (const n of ends) met[n]++;
  for (const [i, node] of folders.entries()) {
    if (node.id === "./") continue;
    const { ends, names } = paths[i];
    let k = ends.length - 1;
    while (k > 0 && met[ends[k]] > 1) k--;
    node.name = names[k];
  }
  yield;
  const result = yield* relateSteps({ files, folders } as Model, project);
  yield;
  yield* layoutSteps(result, plan, engine, aside);
  yield;
  crown(result);
  return result;
}

// Chooses the landmarks. They have to stand apart from each other, so this is
// done once the city is laid out.
function crown(result: Model) {
  result.landmarks = landmarks(
    result.levels[1].points.filter(
      (p: Place) => !p.absent && p.diff?.status !== "removed",
    ),
    0.2 * result.radius,
  );
  for (const [i, file] of result.landmarks.entries()) file.landmark = i + 1;
}

// The same city with other contents: every folder and file stays where it is,
// and gets what is in the files and runs between them from `project`. This is
// how a city drawn from its numbers alone is given what is in its files once
// that is known. The places of the folders and files are the same objects as
// before; the model that holds them is a new one.
//
// This too is done in parts, and the city on screen is drawn from these very
// places meanwhile. So the work is done on copies of them, and the last part
// writes all copies back at once.
export function* regraphSteps(model: Model, project: Project): Steps<Model> {
  // The place each copy is of.
  const own = new Map<Place, Place>(),
    parents = new Map<Place, Place>(),
    folders: Place[] = [],
    files = new Map<string, Place>();
  for (const p of model.folders) {
    const copy = { ...p, incoming: [], outgoing: [] };
    own.set(copy, p);
    parents.set(p, copy);
    folders.push(copy);
  }
  for (const [id, f] of model.files) {
    const copy = {
      ...f,
      parent: parents.get(f.parent)!,
      incoming: [],
      outgoing: [],
    };
    own.set(copy, f);
    files.set(id, copy);
  }
  yield;
  const next = yield* relateSteps({ ...model, files, folders }, project);
  yield;
  let seated = 0;
  for (const f of files.values()) {
    if (++seated % 2048 === 0) yield;
    seat(f);
  }
  yield;
  // Where the same files depend on the same files, the roads carry what
  // they carried and every dependency goes the way it went. Otherwise the
  // roads are found again, between the lots as they are.
  const routes = new Map<string, Line>();
  for (const [i, link] of model.levels[1].links.entries()) {
    if (i % 8192 === 8191) yield;
    routes.set(link.a.id + "\0" + link.b.id, link);
  }
  yield;
  const links = next.levels[1].links,
    went: Line[] = [];
  let kept = links.length === routes.size;
  for (let i = 0; kept && i < links.length; i++) {
    if (i % 8192 === 8191) yield;
    const was = routes.get(links[i].a.id + "\0" + links[i].b.id)!;
    kept = !!was;
    went.push(was);
  }
  yield;
  if (kept)
    for (const [i, link] of links.entries()) {
      const was = went[i];
      if (was.ways) {
        link.ways = was.ways;
        link.way = was.way;
      } else link.route = was.route;
    }
  yield;
  if (kept) crown(next);
  yield;
  // There is no yield from here to the end: the folders and files become what
  // their copies are, and whatever refers to a copy is made to refer to the
  // place it was copied from.
  const self = (p: Place) => own.get(p) ?? p;
  for (const [copy, p] of own) {
    const parent = p.parent;
    for (const child of copy.children) if (child.level === 2) child.parent = p;
    Object.assign(p, copy);
    p.parent = parent;
  }
  for (const [depth, level] of next.levels.entries()) {
    level.points = level.points.map(self);
    // Among what is in the files there are only the files with nothing
    // in them.
    if (depth === 2) {
      for (const [copy, p] of own) {
        const score = level.scores.get(copy);
        if (score === undefined) continue;
        level.scores.delete(copy);
        level.scores.set(p, score);
      }
      continue;
    }
    for (const link of level.links) {
      link.a = self(link.a);
      link.b = self(link.b);
    }
    const scores = new Map<Place, number>();
    for (const [p, score] of level.scores) scores.set(self(p), score);
    level.scores = scores;
  }
  next.files = model.files;
  next.folders = model.folders;
  next.cranes = next.cranes.map(self);
  next.beacons = next.beacons.map(self);
  if (kept) next.landmarks = next.landmarks.map(self);
  else {
    buildStreets(next);
    crown(next);
  }
  return next;
}

// What one place depends on another for. Between two files it goes along the
// streets: `route` is the way, street by street, and is made from the numbers in
// `ways` when it is first read (`lead` in streets.ts).
class Link implements Line {
  declare a: Place;
  declare b: Place;
  declare weight: number;
  declare calls: number;
  declare inheritance: number;
  declare references: number;
  // Where the first use stands among all of its kind, and the places in the
  // source, which are read from there when they are asked for: few ever are.
  declare uses: Uses | null;
  declare at: number;
  declare read: Site[] | undefined;
  declare extraSites?: { sites: Site[]; call: boolean }[];
  declare ways: Ways | null;
  declare way: number;
  declare path: Street[] | undefined;
  constructor(a: Place, b: Place, weight: number) {
    this.a = a;
    this.b = b;
    this.weight = weight;
    this.inheritance = 0;
    this.references = 0;
    this.calls = 0;
    this.ways = null;
    this.way = -1;
    this.path = undefined;
    this.uses = null;
    this.at = -1;
    this.read = undefined;
  }
  get sites() {
    if (this.read === undefined && this.uses)
      // The uses are gone through kind by kind, in this order.
      this.read = sitesAt(
        this.uses,
        this.at,
        KINDS.find((kind) => this[kind])!,
      );
    return this.read;
  }
  get route() {
    if (this.path === undefined && this.ways)
      this.path = this.ways.route(this.way);
    return this.path;
  }
  set route(path) {
    this.path = path;
  }
}

// Adds a link to a level and to its two places.
function join(level: Level, a: Place, b: Place, kind: LinkKind, count: number) {
  const link = new Link(a, b, count);
  link[kind] = count;
  level.links.push(link);
  a.outgoing.push(link);
  b.incoming.push(link);
  a.degree++;
  b.degree++;
  return link;
}

// A list put in order as `list.sort(order)` puts it, in parts: runs of it are
// sorted, and the runs merged two by two, the earlier first where the order does
// not tell two apart.
const RUN = 2048;
function* sortSteps<T>(list: T[], order: (a: T, b: T) => number): Steps {
  if (list.length <= RUN) {
    list.sort(order);
    return;
  }
  let from = list,
    to = new Array<T>(list.length);
  for (let i = 0; i < from.length; i += RUN) {
    const run = from.slice(i, i + RUN).sort(order);
    for (let k = 0; k < run.length; k++) from[i + k] = run[k];
    yield;
  }
  for (let width = RUN; width < from.length; width *= 2) {
    for (let i = 0, done = 0; i < from.length; i += 2 * width) {
      const middle = Math.min(i + width, from.length),
        end = Math.min(i + 2 * width, from.length);
      let a = i,
        b = middle,
        k = i;
      while (a < middle && b < end) {
        to[k++] = order(from[b], from[a]) < 0 ? from[b++] : from[a++];
        if (++done % RUN === 0) yield;
      }
      while (a < middle) to[k++] = from[a++];
      while (b < end) to[k++] = from[b++];
    }
    [from, to] = [to, from];
  }
  if (from !== list) for (let i = 0; i < from.length; i++) list[i] = from[i];
}

// What runs between the functions, types and constants, as the project lists it,
// in rows that go together: there are hundreds of thousands of them. `at` is
// where each stands in the project's own list of its kind.
interface Ends {
  from: Place[];
  to: Place[];
  kinds: LinkKind[];
  at: number[];
}

// Gives the folders and files of a city what is in the files and what runs
// between them, and finds everything about the city that does not depend on
// where things stand. In parts, since a large city takes several frames.
function* relateSteps(result: Model, project: Project): Steps<Model> {
  const { files, folders } = result;
  const levels = [0, 1, 2].map(
    () => ({ points: [], links: [] }) as unknown as Level,
  );
  for (const list of [folders, files.values()])
    for (const p of list) {
      p.degree = p.internal = 0;
      if (p.incoming.length) p.incoming = [];
      if (p.outgoing.length) p.outgoing = [];
    }
  levels[0].points.push(...folders);
  const symbols = yield* symbolSteps(files, levels, project);
  const named: (Place | undefined)[] = [];
  for (const key of project.names) {
    if (named.length % 16384 === 16383) yield;
    named.push(symbols.get(key));
  }
  // The two ends of each are looked up once, for all three levels.
  const uses: Ends = { from: [], to: [], kinds: [], at: [] },
    lists = {
      calls: project.new,
      inheritance: project.inheritance,
      references: project.references,
    };
  let looked = 0;
  for (const kind of KINDS) {
    const list = lists[kind];
    for (let at = 0; at < list.length; at = following(list, at, kind)) {
      if (++looked % 16384 === 0) yield;
      const a = named[list[at]],
        b = named[list[at + 1]];
      if (!a || !b) continue;
      uses.from.push(a);
      uses.to.push(b);
      uses.kinds.push(kind);
      uses.at.push(at);
    }
  }
  // A city made from numbers alone says instead which files depend on which,
  // and by how many uses of each kind. These are the two files of each pair.
  const pairs = project.pairs ?? [],
    ends = new Array<Place | undefined>(2 * pairs.length);
  for (let i = 0; i < pairs.length; i++) {
    if (i % 8192 === 8191) yield;
    const pair = pairs[i];
    ends[2 * i] = files.get(pair[0]);
    ends[2 * i + 1] = files.get(pair[1]);
  }
  yield;
  for (const [depth, level] of levels.entries()) {
    if (depth === 2) yield* linkSymbols(level, uses, lists);
    else yield* linkNamed(level, depth, uses, pairs, ends);
    yield* rankSteps(level);
  }
  yield;
  Object.assign(result, {
    // What the repository is called decides the lie of its island.
    name: project.project,
    levels,
    symbols,
  });
  mark(result, !!project.compared);
  return result;
}

// Makes the places of what is in the files, and gives each file what the project
// says of it.
function* symbolSteps(
  files: Map<string, Place>,
  levels: Level[],
  project: Project,
): Steps<Map<string, Place>> {
  const symbols = new Map<string, Place>();
  const byPath =
    project.byPath ??
    new Map(
      project.files.map((file): [string, SourceFile] => [file.path, file]),
    );
  let seen = 0;
  for (const f of files.values()) {
    if (++seen % 512 === 0) yield;
    const file = byPath.get(f.id)!;
    levels[1].points.push(f);
    f.children = [];
    f.crane = f.beacon = f.landmark = undefined;
    f.absent = !file;
    f.diff = file?.diff;
    f.reached = undefined;
    if (f.absent) {
      f.change = f.age = f.born = f.lineAge = f.commits = f.era = undefined;
      f.first = undefined;
      f.outline = [];
      f.lines = 0;
      continue;
    }
    f.unread = file.unavailable;
    f.change = file.change;
    f.age = file.age;
    f.born = file.born;
    f.first = file.first;
    f.lineAge = file.lineAge;
    f.commits = file.commits;
    // The file itself is the first of its functions: what is written at
    // the top of it, outside every declaration.
    const itself =
      file.keys.length && f.id + "::" + f.id.slice(f.id.lastIndexOf("/") + 1);
    for (const key of file.keys) {
      const fn = point(2, key, project.nodes[key].name, f);
      fn.whole = key === itself || undefined;
      const body = project.nodes[key].body;
      fn.lines = body ? lineCount(body) : 1;
      symbols.set(key, fn);
      f.children.push(fn);
      levels[2].points.push(fn);
    }
    for (const item of file.outline ?? []) {
      const key = item.symbolKey ?? item.classKey;
      if (!key) continue;
      const symbol = point(2, key, item.name, f);
      symbol.declaration = item;
      symbol.lines = item.span
        ? item.span[1][0] - item.span[0][0] + 1
        : item.end - item.line + 1;
      symbols.set(symbol.id, symbol);
      f.children.push(symbol);
      levels[2].points.push(symbol);
    }
    if (f.children.length) identify(file, f.children, project.nodes);
    // Nothing declared in it: the file is read as it is, with no outline
    // to fold it to.
    f.plain = f.children.every((p: Place) => p.whole);
    f.outline = file.outline ?? [];
    f.lines =
      file.lines ??
      (file.source != null
        ? lineCount(file.source)
        : f.children.reduce(
            (end: number, p: Place) =>
              Number.isFinite(p.line)
                ? Math.max(end, p.line + p.lines - 1)
                : end,
            1,
          ));
    // Keep sources with no callables reachable even at maximum zoom.
    if (!f.children.length) levels[2].points.push(f);
  }
  return symbols;
}

// Links what is in the files, with where in the source each use is. Most places
// lead to a few others, and the link to one of them is found by looking through
// those the place has. Only a place that leads to many is given a map of them.
function* linkSymbols(
  level: Level,
  { from, to, kinds, at }: Ends,
  lists: Record<LinkKind, Uses>,
): Steps {
  const arcs = new Map<Place, Map<Place, Line>>();
  for (let i = 0; i < from.length; i++) {
    if (i % 4096 === 4095) yield;
    const a = from[i],
      b = to[i],
      kind = kinds[i],
      leaving = a.outgoing;
    let existing: Line | undefined, dest: Map<Place, Line> | undefined;
    if (leaving.length <= FEW) {
      for (let k = 0; k < leaving.length; k++)
        if (leaving[k].b === b) {
          existing = leaving[k];
          break;
        }
    } else {
      dest = arcs.get(a);
      if (!dest) {
        arcs.set(a, (dest = new Map()));
        for (const link of leaving) dest.set(link.b, link);
      }
      existing = dest.get(b);
    }
    if (existing) {
      const sites = sitesAt(lists[kind], at[i], kind);
      if (sites.length) {
        // Calls and references use different source coordinate systems.
        existing.extraSites ??= [];
        existing.extraSites.push({ sites, call: kind === "calls" });
      }
      existing.weight++;
      existing[kind]++;
      continue;
    }
    const link = join(level, a, b, kind, 1);
    link.uses = lists[kind];
    link.at = at[i];
    dest?.set(b, link);
  }
}

// Links the folders (`depth` 0) or the files (1): everything that runs from one
// to another is one link, weighed by how much it is.
//
// The links are put in one order however the project lists them, so that a city
// is laid out the same from its numbers as from its files: by the name of the
// place a link leaves from, then by that of the place it comes to. Each place
// knows its rank among the names, so the uses are put in order by counting,
// first by the one end and then by the other, without comparing names again.
// Those between the same two places then lie together.
function* linkNamed(
  level: Level,
  depth: number,
  uses: Ends,
  pairs: Pair[],
  ends: (Place | undefined)[],
): Steps {
  const named = level.points.slice();
  yield* sortSteps(named, (p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
  for (const [i, p] of named.entries()) p.order = i;
  yield;
  const from: Place[] = [],
    to: Place[] = [],
    kinds: LinkKind[] = [],
    counts: number[] = [];
  const tell = (a: Place, b: Place, kind: LinkKind, count: number) => {
    while (a.level > depth) {
      a = a.parent;
      b = b.parent;
    }
    if (a === b) a.internal += count;
    else {
      from.push(a);
      to.push(b);
      kinds.push(kind);
      counts.push(count);
    }
  };
  for (let i = 0; i < uses.from.length; i++) {
    if (i % 4096 === 4095) yield;
    tell(uses.from[i], uses.to[i], uses.kinds[i], 1);
  }
  yield;
  for (let i = 0; i < pairs.length; i++) {
    if (i % 4096 === 4095) yield;
    const pair = pairs[i],
      a = ends[2 * i],
      b = ends[2 * i + 1];
    if (!a || !b) continue;
    for (let k = 0; k < 3; k++)
      if (pair[2 + k]) tell(a, b, KINDS[k], pair[2 + k] as number);
  }
  yield;
  const starts = new Uint32Array(named.length + 1);
  let order = new Uint32Array(from.length),
    held = new Uint32Array(from.length);
  for (let i = 0; i < order.length; i++) order[i] = i;
  for (const end of [to, from]) {
    starts.fill(0);
    for (let i = 0; i < order.length; i++) starts[end[i].order + 1]++;
    for (let i = 0; i < named.length; i++) starts[i + 1] += starts[i];
    for (const i of order) held[starts[end[i].order]++] = i;
    [order, held] = [held, order];
    yield;
  }
  // The incoming links of a place are then in the order of where they come
  // from, and the outgoing in the order of where they go.
  let link: Line | null = null;
  for (const i of order) {
    const a = from[i],
      b = to[i];
    if (link?.a === a && link.b === b) {
      link.weight += counts[i];
      link[kinds[i]] += counts[i];
      continue;
    }
    link = join(level, a, b, kinds[i], counts[i]);
  }
}

// Scores the places of a level and puts the most prominent first.
function* rankSteps(level: Level): Steps {
  yield;
  level.scores = yield* prominenceSteps(level.points, level.links);
  yield;
  // The score is put beside each place: looking it up in the map for every
  // comparison costs more than the sort itself.
  const ranked: { p: Place; score: number }[] = [];
  for (let i = 0; i < level.points.length; i++) {
    if (i % 16384 === 16383) yield;
    const p = level.points[i];
    ranked.push({ p, score: level.scores.get(p)! });
  }
  yield;
  // Folders and files know their rank among the names already.
  if (level.points.every((p) => p.level < 2 && p.order !== undefined))
    ranked.sort((a, b) => b.score - a.score || a.p.order - b.p.order);
  else
    yield* sortSteps(
      ranked,
      (a, b) =>
        b.score - a.score ||
        compare(a.p, b.p) ||
        (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0),
    );
  level.points = ranked.map((entry) => entry.p);
}

// Marks the files a crane or a beacon stands on, and how old each looks.
function mark(result: Model, reviewed: boolean) {
  const there = result.levels[1].points.filter((p) => !p.absent);
  // In a review a file that was left alone but depends on one that was not is
  // marked as reached: it is what the change may have broken. A file that is
  // gone is only a trace, and is not counted among the buildings.
  result.reviewed = reviewed;
  if (reviewed)
    for (const f of there)
      if (!f.diff && f.outgoing.some((link) => link.b.diff)) f.reached = true;
  const standing = there.filter((p) => p.diff?.status !== "removed");
  // A review says what changed in its own way, file by file.
  result.cranes = reviewed ? [] : hotspots(standing);
  for (const file of result.cranes) file.crane = true;
  result.beacons = unstable(standing);
  for (const file of result.beacons) file.beacon = true;
  // How old each file's building is to look: a quarter of the files to
  // each era, from the newest to the oldest. A file is as old as its
  // lines are: the days since the line in the middle of it was written.
  // One line changed yesterday does not make an old file new. Where the
  // lines are not known it is as old as its last change.
  const old = (f: Place) => f.lineAge ?? f.age;
  const era = eras(standing.map(old));
  result.aged = false;
  result.lined = false;
  for (const f of standing) {
    f.era = era(old(f));
    result.aged ||= f.era != null;
    result.lined ||= f.lineAge != null;
  }
}

// Which side of a selected place a link is on. Of a folder or a file only the
// links that cross its boundary count, and one inside it is on neither side. A
// function may call itself, which counts as outgoing.
function dependencyDirection(point: Place, edge: Line) {
  function inside(p: Place) {
    while (p.level > point.level) p = p.parent;
    return p === point;
  }
  const source = inside(edge.a),
    target = inside(edge.b);
  if (source && target && point.level < 2) return null;
  return source ? "outgoing" : target ? "incoming" : null;
}

// The dependencies of a selected place, told between places of one `level`. For
// a folder shown among symbols they are those of everything in it. For a symbol
// shown among files they are its own alone, joined file by file: the links of
// its file would bring those of every sibling with them.
export function selectionAt(point: Place, level: number) {
  if (point.level < level) {
    const incoming: Line[] = [],
      outgoing: Line[] = [];
    function expand(p: Place) {
      if (p.level < level) {
        for (const child of p.children) expand(child);
        return;
      }
      for (const arc of p.incoming)
        if (dependencyDirection(point, arc) === "incoming") incoming.push(arc);
      for (const arc of p.outgoing)
        if (dependencyDirection(point, arc) === "outgoing") outgoing.push(arc);
    }
    expand(point);
    return { focus: point, incoming, outgoing };
  }
  let focus = point;
  while (focus.level > level) focus = focus.parent;
  if (focus === point)
    return { focus, incoming: point.incoming, outgoing: point.outgoing };
  function group(direction: "incoming" | "outgoing") {
    const incoming = direction === "incoming";
    const pairs = new Map<Place, Line>();
    for (const edge of point[direction]) {
      let peer = incoming ? edge.a : edge.b;
      while (peer.level > level) peer = peer.parent;
      if (peer === focus) continue;
      let pair = pairs.get(peer);
      if (!pair) {
        pair = {
          a: incoming ? peer : focus,
          b: incoming ? focus : peer,
          weight: 0,
          calls: 0,
          references: 0,
          inheritance: 0,
        } as Line;
        pairs.set(peer, pair);
      }
      pair.weight += edge.weight;
      pair.calls += edge.calls;
      pair.references += edge.references;
      pair.inheritance += edge.inheritance;
    }
    return [...pairs.values()];
  }
  return { focus, incoming: group("incoming"), outgoing: group("outgoing") };
}
