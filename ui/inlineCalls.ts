import type { Anchor, Fragment } from "./syntax.ts";
import type { Link, Place, Project, SourceFile, Uses } from "./types.ts";
import { following, sitesAt } from "./model.ts";
import { tiers } from "./dependencies.ts";
import { amount } from "./placeText.ts";
import { fragments, nodeSyntax } from "./syntax.ts";

// The calls in the code of a file, each of which can be opened to show the
// function it calls in place, and the calls in that one again.

// One call: the functions at its two ends and where it is written. The fields
// after `to` are those of a `Site` (types.ts).
interface Call {
  from: string;
  to: string;
  line: number;
  col: number;
  column: number;
  order: number;
  end: number;
}
// The same with its column in the file and not in the function.
interface FileCall extends Call {
  owner: string;
}
// The calls of a whole project, by the function they are made in and by the one
// they reach.
interface CallIndex {
  // Where the calls a function makes stand among those of the project.
  outgoing: Map<string, number[]>;
  incoming: Map<string, Set<string>>;
  // In how many places each function is called.
  counts: Map<string, number>;
  // How many functions each one calls.
  fanOut: Map<string, number>;
  inTiers: Map<number, number>;
  outTiers: Map<number, number>;
}
// How much a function is called and calls, in words and as tiers.
export interface Usage {
  count: number;
  summary: string;
  inTier: number;
  outTier: number;
}
interface CodeRow {
  number: number;
  text: string;
  tokens: Anchor[];
  parts: Fragment[];
}
interface Body {
  first: number;
  source: CodeRow[];
  calls: Call[];
}
export interface InlineIndex {
  get(key: string): Body;
  fileCalls: FileCall[];
  usage(key: string): Usage;
}
// The call that is chosen: by its path among the open bodies, or by where
// it stands in the file.
export interface ActiveCall {
  file: Place;
  path?: string;
  owner?: string;
  to?: string;
  line?: number;
  column?: number;
}
// An open body: rows of its code, with the bodies opened in it between them.
interface OpenBody {
  id: string;
  children: Block[];
  code?: undefined;
}
interface OpenRows {
  id: string;
  key: string;
  path: string;
  depth: number;
  start: { id: string } | null;
  code: CodeRow[];
  endsCall: boolean;
  children?: undefined;
}
export type Block = OpenBody | OpenRows;

// The name a function is called by at a place in a line: its own, or the one the
// file has imported it under.
export function nameAt(line: string | undefined, col: number, name: string) {
  if (line?.startsWith(name, col)) return name;
  return line?.slice(col).match(/^[\p{L}\p{N}_$]+/u)?.[0] ?? "";
}

const indices = new WeakMap<Uses, CallIndex>();
function callIndex({ new: uses, names }: Project): CallIndex {
  if (indices.has(uses)) return indices.get(uses)!;
  const outgoing: CallIndex["outgoing"] = new Map(),
    incoming: CallIndex["incoming"] = new Map(),
    counts: CallIndex["counts"] = new Map();
  for (let at = 0; at < uses.length; at = following(uses, at, "calls")) {
    const from = names[uses[at]],
      to = names[uses[at + 1]];
    if (!outgoing.has(from)) outgoing.set(from, []);
    outgoing.get(from)!.push(at);
    if (!incoming.has(to)) incoming.set(to, new Set());
    incoming.get(to)!.add(from);
    counts.set(to, (counts.get(to) ?? 0) + uses[at + 2]);
  }
  // Incoming sets contain each caller once, even for repeated sites.
  const fanOut = new Map<string, number>();
  for (const callers of incoming.values())
    for (const from of callers) fanOut.set(from, (fanOut.get(from) ?? 0) + 1);
  const index = {
    outgoing,
    incoming,
    counts,
    fanOut,
    inTiers: tiers([...incoming.values()].map((callers) => callers.size)),
    outTiers: tiers([...fanOut.values()]),
  };
  indices.set(uses, index);
  return index;
}
// What is known of the calls of a file. The body of a function is worked out
// when it is first opened.
export function inlineIndex(
  project: Project,
  file: Pick<SourceFile, "keys">,
): InlineIndex {
  const { outgoing, incoming, counts, fanOut, inTiers, outTiers } =
    callIndex(project);
  const callsIn = (from: string) =>
    (outgoing.get(from) ?? []).flatMap((at) => {
      const to = project.names[project.new[at + 1]];
      return sitesAt(project.new, at, "calls").map(
        ([line, col, column, order, end]): Call => ({
          from,
          to,
          line,
          col,
          column,
          order,
          end: end!,
        }),
      );
    });
  const cache = new Map<string, Body>();
  // Count static occurrences separately from distinct callers and files.
  const usageByKey = new Map<string, Usage>();
  function usage(key: string) {
    if (usageByKey.has(key)) return usageByKey.get(key)!;
    const count = counts.get(key) ?? 0;
    const callers = incoming.get(key) ?? new Set<string>();
    const files = new Set<string>();
    for (const from of callers) files.add(project.nodes[from].file);
    const name = project.nodes[key].name;
    const targets = fanOut.get(key) ?? 0;
    const result = {
      count,
      summary: [
        name,
        ...(count
          ? [
              amount(count, "direct call site"),
              amount(callers.size, "caller"),
              amount(files.size, "file"),
            ]
          : ["No direct call sites found"]),
        amount(targets, "callee"),
      ].join(" · "),
      inTier: inTiers.get(callers.size) ?? 0,
      outTier: outTiers.get(targets) ?? 0,
    };
    usageByKey.set(key, result);
    return result;
  }
  const list: FileCall[] = [];
  for (const owner of file.keys) {
    for (const call of callsIn(owner))
      list.push({ ...call, owner, col: call.column - 1 });
  }
  list.sort(
    (a, b) =>
      a.end - b.end ||
      (a.owner === b.owner ? a.order - b.order : a.line - b.line) ||
      a.column - b.column,
  );
  function get(key: string) {
    if (cache.has(key)) return cache.get(key)!;
    const n = project.nodes[key];
    const { body, line: first } = n;
    const calls = callsIn(key).sort(
      (a, b) => a.order - b.order || a.line - b.line || a.col - b.col,
    );
    const source = body.split("\n").map((text, i): CodeRow => ({
      number: first + i,
      text,
      tokens: [],
      parts: [],
    }));
    calls.forEach((call, i) => {
      const row = source[call.line - first];
      const name = nameAt(row?.text, call.col, project.nodes[call.to].name);
      if (name) row.tokens.push({ col: call.col, name, i });
    });
    const styles = nodeSyntax(n);
    source.forEach((row, i) => {
      row.parts = fragments(
        row.text,
        styles[i],
        row.tokens.sort((a, b) => a.col - b.col),
      );
      for (const part of row.parts)
        if (part.i != null) part.usage = usage(calls[part.i].to);
    });
    const info = { first, source, calls };
    cache.set(key, info);
    return info;
  }
  return { get, fileCalls: list, usage };
}

// The bodies that are open, as `levels` says by their paths. Each occurrence of
// a call has its own path, including repeated and recursive calls.
// Only materialize open bodies. The surrounding file is already virtualized.
export function inlineBlocks(
  index: InlineIndex,
  levels: Record<string, number>,
) {
  function expand(key: string, path: string, depth: number): OpenBody {
    const { first, source, calls } = index.get(key);
    const children: Block[] = [];
    let cursor = 0;
    function fragment(end: number) {
      if (end <= cursor) return;
      children.push({
        id: path + ":" + cursor,
        key,
        path,
        depth,
        start: cursor === 0 ? { id: path } : null,
        code: source.slice(cursor, end),
        endsCall: false,
      });
      cursor = end;
    }
    calls.forEach((call, i) => {
      const id = path + "." + i;
      fragment(Math.min(source.length, call.end - first + 1));
      if (levels[id]) children.push(expand(call.to, id, depth + 1));
    });
    fragment(source.length);
    const last = children.at(-1);
    if (last?.code) last.endsCall = true;
    return { id: path, children };
  }
  return index.fileCalls.flatMap((call, i) => {
    const id = "r." + i;
    return levels[id] ? [expand(call.to, id, 1)] : [];
  });
}

// A symbol pair may contain both calls and non-call references. Only calls
// have full-file columns in the third field of their source positions.
export function callSites(arc: Link) {
  if (!arc.calls || !arc.sites) return [];
  return [
    ...arc.sites,
    ...(arc.extraSites ?? [])
      .filter((group) => group.call)
      .flatMap((group) => group.sites),
  ].sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}

// The path of the chosen call among the open bodies: `r.` and its number among
// the calls of the file, and a further number for each body it lies in.
export function selectedCallPath(
  selection: ActiveCall | null,
  file: Place,
  index: InlineIndex | null,
) {
  if (!selection || selection.file !== file || !index) return "";
  if (selection.path) return selection.path;
  const i = index.fileCalls.findIndex(
    (call) =>
      call.owner === selection.owner &&
      call.to === selection.to &&
      call.line === selection.line &&
      call.column === selection.column,
  );
  return i < 0 ? "" : "r." + i;
}
