// In what order declarations stand in a file, and by what name each is known from
// one commit to the next.
import type { CodeNode, Item, Place, SourceFile } from "./types.ts";

// What has a name to be put in order by.
interface Named {
  id: string;
  identity?: string;
}

// Keys for navigation contain line numbers. Layout identities instead follow
// a declaration through edits, including identically named methods on different types.
export function identify(
  file: SourceFile,
  children: Place[],
  nodes: Record<string, CodeNode>,
) {
  // One entry for each declaration: the item, its place in the outline, and
  // the scope it is declared in, which is spelled out only if it is asked for.
  const declared = new Map<string, { item: Item; order: number }>(),
    seen = new Map<string, number>();
  for (const item of file.outline ?? []) {
    const key = item.key ?? item.classKey ?? item.symbolKey;
    if (!key) continue;
    const entry = declared.get(key);
    if (entry) entry.item = item;
    else declared.set(key, { item, order: declared.size });
  }
  function owner(item: Item) {
    const scope: string[] = [];
    for (let p: Item | undefined = item; p; p = file.outline![p.parent!])
      scope.push(p.kind + ":" + p.name);
    return scope.reverse().join("/");
  }
  // Use the source position of the declared name, including multiple
  // declarations on one line. The outline breaks ties in syntax-tree order.
  const rank = new Map<Place, number>();
  for (const p of children) {
    const entry = declared.get(p.id),
      item = entry?.item;
    const node = nodes[p.id];
    p.line = item?.line ?? node?.declaration?.[0] ?? node?.line ?? Infinity;
    p.column = item?.column ?? node?.declaration?.[2] ?? 0;
    rank.set(p, entry ? entry.order : Infinity);
  }
  children.sort(
    (a: Place, b: Place) =>
      a.line - b.line ||
      a.column - b.column ||
      rank.get(a)! - rank.get(b)! ||
      compare(a, b),
  );
  for (const p of children) {
    const entry = declared.get(p.id);
    const name = entry ? owner(entry.item) : "function:" + p.name;
    const index = seen.get(name) ?? 0;
    p.identity = index ? name + "#" + index : name;
    seen.set(name, index + 1);
  }
}

export const identity = (p: Named) => p.identity ?? p.id;

// Avoid environment-dependent collation, floating-point trigonometry and random numbers.
export function compare(a: Named, b: Named) {
  const left = identity(a),
    right = identity(b);
  return left < right ? -1 : left > right ? 1 : 0;
}
