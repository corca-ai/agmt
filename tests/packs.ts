import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { SITE, following, sitesAt, sourceFiles } from "../ui/model.ts";
import type {
  CodeNode,
  Item,
  LinkKind,
  Project,
  SourceFile,
} from "../ui/types.ts";

// What uses what, by the keys of the two, and where.
type Named = [from: string, to: string, sites?: number[][]];
interface NamedUses {
  new?: Named[];
  inheritance?: Named[];
  references?: Named[];
}
// A whole analysis, as the analyser writes it with --json.
export interface Analysis extends NamedUses {
  project?: string;
  files: Partial<SourceFile>[];
  nodes: Record<string, CodeNode>;
}
const LISTS = [
  ["new", "calls"],
  ["inheritance", "inheritance"],
  ["references", "references"],
] as const;

// The same city with its uses written as the page has them: each as a row of
// numbers, which stand for `names`. A use of anything else is left out. A test
// may give fewer numbers for a place than there are.
export function numbered<T extends NamedUses>(city: T, names: string[]) {
  const number = new Map(names.map((key, i) => [key, i])),
    row = (uses: Named[] = [], kind: LinkKind) =>
      uses
        .filter(([a, b]) => number.has(a) && number.has(b))
        .flatMap(([a, b, sites = []]) => [
          number.get(a)!,
          number.get(b)!,
          sites.length,
          ...sites.flatMap((site) =>
            Array.from(
              { length: SITE[kind] },
              (_, i) => site[i] ?? (i === 4 ? site[0] : 0),
            ),
          ),
        ]);
  const rows = LISTS.map(([list, kind]) => [list, row(city[list], kind)]);
  return { ...city, names, ...Object.fromEntries(rows) } as Omit<
    T,
    keyof NamedUses
  > &
    Pick<Project, "names" | keyof NamedUses>;
}
// The uses of a city by name again.
export const named = (city: Project) =>
  Object.fromEntries(
    LISTS.map(([list, kind]) => {
      const uses = city[list],
        told: Named[] = [];
      for (let at = 0; at < uses.length; at = following(uses, at, kind))
        told.push([
          city.names[uses[at]],
          city.names[uses[at + 1]],
          sitesAt(uses, at, kind) as number[][],
        ]);
      return [list, told];
    }),
  ) as Required<NamedUses>;

// Everything that is declared in the files of an analysis, in the order in
// which the page numbers it: file by file, first the functions.
export function declared({ files, nodes }: Analysis) {
  const functions = new Map<string, string[]>(
    files.map((file) => [file.path!, []]),
  );
  for (const [key, node] of Object.entries(nodes))
    functions.get(node.file)?.push(key);
  return files.flatMap((file) => [
    ...functions.get(file.path!)!,
    ...(file.outline ?? []).flatMap(
      (item) => item.symbolKey ?? item.classKey ?? item.key ?? [],
    ),
  ]);
}

// How many letters of source go into one piece, and how many files into one
// group of what was found in them. The analyser makes its cuts elsewhere, and
// the city that is read has to be the same.
const SOURCES = 192 * 1024,
  GROUP = 256;

// Packs an analysis into the pieces the page reads. The analyser writes
// such pieces itself. These are made another way, for the tests to hold the
// two against each other. Returns the record of the city and the pieces it
// stands on.
export function packProject(
  analysis: Analysis,
  write: (path: string, bytes: Uint8Array) => void,
) {
  function pack(value: unknown) {
    const bytes = gzipSync(JSON.stringify(value));
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
    const path = "packs/" + hash + ".bin";
    write(path, bytes);
    return path;
  }

  const { nodes, names, ...rest } = numbered(
    structuredClone(analysis),
    declared(analysis),
  );
  const listed = sourceFiles(rest.files as SourceFile[]),
    files = listed.filter((file) => !file.unavailable);

  const chunks: string[] = [];
  let sources: string[] = [],
    size = 0;
  function flush() {
    if (!sources.length) return;
    chunks.push(pack(sources));
    sources = [];
    size = 0;
  }
  for (const file of files) {
    const source = file.source!;
    if (size + source.length > SOURCES) flush();
    file.lines = source.split("\n").length;
    file.chunk = chunks.length;
    file.slot = sources.push(source) - 1;
    size += source.length;
    delete file.source;
  }
  flush();

  // What was found in each file, in groups.
  const found = new Map(
    files.map((file) => [file.path, [] as [string, CodeNode][]]),
  );
  for (const [key, node] of Object.entries(nodes))
    found.get(node.file)?.push([key, node]);
  const facts: [path: string, files: number][] = [];
  for (let i = 0; i < files.length; i += GROUP) {
    const group = files.slice(i, i + GROUP).map((file) => {
      const nodes = found.get(file.path)!,
        outline: Item[] = file.outline ?? [];
      delete file.outline;
      return { outline, nodes };
    });
    facts.push([pack(group), group.length]);
  }
  const main = pack({
    ...rest,
    files: listed,
    chunks,
    facts,
  });
  return { main, packs: [...chunks, ...facts.map(([path]) => path)] };
}
