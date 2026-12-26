import type { Project, SourceFile } from "./types.ts";
import { indexProject } from "./model.ts";
import { openTimeline } from "./timeline.ts";
import { together } from "./review.ts";

// Finds the city the address asks for, fetches its pieces, and asks the
// server for what is made only on demand: the city at another commit, the
// past, and the difference between two commits. The page also works where
// only its files are hosted and there is no such server.

// A city as the manifest of the page lists it.
interface Entry {
  name: string;
  // The path of its record.
  main: string;
  packs?: string[];
  timeline?: string;
}
// Reads a piece of a city.
type FetchPiece = (path: string) => Promise<any>;
// Asks the server for the city at a commit. Answers nothing where there is no
// server that can make one.
type AskCity = (city: string, revision: string) => Promise<any> | null;

async function read(path: string): Promise<any> {
  const response = await fetch(path);
  if (!response.ok) throw new Error("Could not load " + path);
  const text = response.body!.pipeThrough(new DecompressionStream("gzip"));
  return Number(response.headers.get("content-length")) > LONG
    ? beginning(text)
    : new Response(text).json();
}
// A record of more bytes than this, packed, is not read to its end. With all
// that is in its files a city takes up to 150 times as much memory as its record
// has bytes, and a browser gives a page four gigabytes at most.
const LONG = 22e6;
// What comes in a record after its files: the links, which are most of it.
const LINKS = ',"references":[';
async function beginning(text: ReadableStream<BufferSource>) {
  const reader = text.pipeThrough(new TextDecoderStream()).getReader(),
    read: string[] = [];
  for (let tail = ""; ;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(read.join(""));
    read.push(value);
    // The word may lie across two parts.
    const seen = tail + value;
    if (seen.includes(LINKS)) break;
    tail = seen.slice(1 - LINKS.length);
  }
  await reader.cancel();
  const all = read.join("");
  return JSON.parse(all.slice(0, all.indexOf(LINKS)) + "}");
}

// A city comes in pieces, each named by its content. One piece, the record,
// lists the files of the city and the links between them. What was found in
// the files, their outlines and functions, comes in other pieces, each for a
// group of files. The city after the next commit is another record over
// mostly the same groups, so a browser that has fetched one city has most of
// the next. `grouped` reads the groups, where they are not read like the
// record.
export async function openCity(
  path: string,
  fetchPiece: FetchPiece = read,
  grouped = fetchPiece,
) {
  const data = await fetchPiece(path);
  // The links are missing where the record was not read to its end.
  if (!data.new) {
    delete data.facts;
    return {
      ...data,
      nodes: {},
      names: [],
      new: [],
      inheritance: [],
      references: [],
      short: true,
    };
  }
  const groups = await Promise.all(
    data.facts.map(([part]: [string, number]) => grouped(part)),
  );
  // Those that were written with `--write` stay until they are written again.
  if (
    Array.isArray(data.new[0]) ||
    !groups.every(([first]) => Array.isArray(first.nodes))
  )
    throw new Error(
      "This city was written by an older agmt. Run agmt with --write again.",
    );
  const files = data.files.filter((file: SourceFile) => !file.unavailable);
  const nodes: Project["nodes"] = {},
    names: string[] = [];
  let at = 0;
  data.facts.forEach(([, count]: [string, number], g: number) => {
    for (let i = 0; i < count; i++) {
      const file = files[at++],
        found = groups[g][i];
      file.outline = found.outline;
      // The analyser numbers what is declared in this order (`analyse`).
      for (const [key, node] of found.nodes) {
        nodes[key] = node;
        names.push(key);
      }
      for (const item of found.outline) {
        const key = item.symbolKey ?? item.classKey ?? item.key;
        if (key) names.push(key);
      }
    }
  });
  data.nodes = nodes;
  data.names = names;
  delete data.facts;
  return data;
}

// Reads what is written in a file when it is asked for. The sources of
// several files share a piece, which is fetched once.
function loadSources(project: Project, fetchPiece: FetchPiece = read) {
  const pending = new Map<string, Promise<any>>();
  return function load(file: SourceFile) {
    if (file.source != null) return;
    const path = project.chunks![file.chunk!];
    if (!pending.has(path)) {
      pending.set(
        path,
        fetchPiece(path).catch((error) => {
          pending.delete(path);
          throw error;
        }),
      );
    }
    return pending.get(path)!.then((sources: string[]) => {
      file.source = sources[file.slot!];
    });
  };
}

// A city with everything that was found in its files, and with a way to read
// the files themselves. Of a city too large for a browser it has only the files
// (`short`).
async function readCity(main: string, fetchPiece: FetchPiece) {
  const project = indexProject(await openCity(main, fetchPiece));
  if (project.chunks) project.load = loadSources(project, fetchPiece);
  return project;
}
// A city that is shown as it was read, which one too large cannot be.
async function readWhole(main: string, fetchPiece: FetchPiece) {
  const city = await readCity(main, fetchPiece);
  if (city.short)
    throw new Error(
      "This city is too large for a browser with all its declarations. " +
        "Run agmt with --history 2: a city with a history opens without them.",
    );
  return city;
}

// A city of this many pieces or more is large: reading all of it takes long
// enough to be noticed.
const LARGE = 24;

// A city with its past: the city at the last of its commits, and the commits
// before it in numbers.
//
// The numbers of the last commit are written as well, and they are enough to
// draw the city. A large city is therefore returned in numbers first, if
// `soon` is given and accepts that city. What is in its files is then read
// when the timeline is asked for the whole city.
export async function cityWithPast(
  entry: Entry,
  about: Partial<Project>,
  fetchPiece: FetchPiece = read,
  askCity: AskCity | null = ask,
  soon?: (city: Project) => boolean,
) {
  if (soon && entry.packs?.length! >= LARGE) {
    const timeline = await fetchPiece(entry.timeline!);
    if (timeline.format === 2) {
      let reading: Promise<Project> | null;
      const tip = {
        project: entry.name,
        ...about,
        whole: () =>
          (reading ??= readCity(entry.main, fetchPiece)
            .then((city) => Object.assign(city, about))
            .catch((error) => {
              reading = null;
              throw error;
            })),
      };
      const line = openTimeline(
          tip,
          timeline,
          fetchPiece,
          maker(entry, fetchPiece, askCity),
        ),
        city = await line.at(timeline.frames.length - 1);
      if (soon(city)) return city;
      const whole = await line.whole(city.at!);
      return whole?.short ? city : whole;
    }
  }
  const [tip, timeline] = await Promise.all([
    readWhole(entry.main, fetchPiece),
    fetchPiece(entry.timeline!),
  ]);
  Object.assign(tip, about);
  // A past in a format this page does not know is left out.
  if (timeline.format !== 2) return tip;
  return openTimeline(
    tip,
    timeline,
    fetchPiece,
    maker(entry, fetchPiece, askCity),
  ).first();
}
// Reads the whole city at a commit once the server has made it. Nothing,
// where there is no server to ask.
const maker = (entry: Entry, fetchPiece: FetchPiece, askCity: AskCity | null) =>
  askCity &&
  (async (revision: string): Promise<Project | null> => {
    const found = await askCity(entry.name, revision);
    return found && readCity(found.main, fetchPiece);
  });

// Whether there is no server that makes cities, but only the files of the
// page. The first answer tells, and nothing is asked after it. No answer at all
// tells nothing: the server may have been stopped, and may be started again.
let noServer = !globalThis.location?.protocol?.startsWith("http");
async function ask(city: string, revision: string) {
  if (noServer) return null;
  const response = await fetch(
    "at?city=" + encodeURIComponent(city) + "&rev=" + revision,
  ).catch(() => null);
  if (response?.ok) return response.json();
  if (response?.status === 404 || response?.status === 501) noServer = true;
  return null;
}

// Asks the server about the repository of a city.
async function askServer(path: string, query: Record<string, string>) {
  const response = await fetch(path + "?" + new URLSearchParams(query));
  if (!response.ok)
    throw new Error((await response.text()) || "Could not load " + path);
  return response.json();
}
const COMMIT = /^[0-9a-f]{40}$/;

// What lies between two commits of a city, as one city (`together`). `from`
// and `to` are each a branch or the full name of a commit, and without `from`
// it is the main branch. `to` is compared with the commit where the two
// parted, so that a branch is shown with its own work and without what
// happened on the other branch meanwhile.
export async function cityBetween(
  entry: Entry,
  about: Partial<Project>,
  from: string | null,
  to: string | null,
  fetchPiece: FetchPiece = read,
  askCity: AskCity = ask,
) {
  const refs = await askServer("refs", { city: entry.name });
  const named = (name: string) =>
    COMMIT.test(name)
      ? name
      : refs.branches.find((branch: any) => branch.name === name)?.rev;
  from ||= refs.main;
  if (!from) throw new Error("There is no main branch to compare with.");
  const ends = [named(from), named(to!)];
  if (!ends[0] || !ends[1])
    throw new Error("No such branch: " + (ends[0] ? to : from));
  const between = await askServer("between", {
    city: entry.name,
    from: ends[0],
    to: ends[1],
  });
  const [before, after] = await Promise.all(
    [between.base, between.to].map(async (revision) => {
      const found = await askCity(entry.name, revision);
      if (!found)
        throw new Error(
          "The city at commit " +
            revision.slice(0, 7) +
            " could not be made. The terminal says why.",
        );
      return readWhole(found.main, fetchPiece);
    }),
  );
  const city = together(before, after, between.files);
  for (const side of Object.values(city.sides!))
    Object.assign(side, about, { project: entry.name });
  return Object.assign(city, {
    review: {
      from,
      to,
      base: between.base,
      head: between.to,
      ahead: between.ahead,
      behind: between.behind,
      branches: refs.branches,
      main: refs.main,
    },
  });
}

// How far the server is with the past of its city: how many commits it would
// have, and whether it is made or being made. With `make` the server is told
// to make it. Nothing, where no server can.
export async function pastOf(city: string, make = false) {
  if (noServer) return null;
  const response = await fetch("past?" + new URLSearchParams({ city }), {
    method: make ? "POST" : "GET",
    cache: "no-store",
  }).catch(() => null);
  return response?.ok ? response.json() : null;
}

// The branches of a city's repository. Nothing, where no server knows them.
export async function branches(city: string) {
  if (noServer) return null;
  return askServer("refs", { city }).catch(() => null);
}

// The city the address asks for, or else the first in the list. `soon` says
// whether a city in numbers will do to begin with.
export async function loadProject(
  wanted: URLSearchParams | string = new URLSearchParams(
    globalThis.location?.search,
  ),
  soon?: (city: Project) => boolean,
) {
  const params =
      typeof wanted === "string"
        ? new URLSearchParams({ city: wanted })
        : wanted,
    city = params.get("city");
  const response = await fetch("manifest.json", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load the list of cities");
  const cities: Entry[] = (await response.json()).cities ?? [];
  const entry = cities.find((c) => c.name === city) ?? cities[0];
  if (!entry)
    throw new Error(
      "There is no city here yet. Run agmt in a Git repository to make one.",
    );
  const about = { cities: cities.map((c) => c.name) };
  if (params.has("to"))
    return cityBetween(entry, about, params.get("from"), params.get("to"));
  if (entry.timeline)
    return cityWithPast(entry, about, undefined, undefined, soon);
  return Object.assign(await readWhole(entry.main, read), about);
}
