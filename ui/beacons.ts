import type { Place } from "./types.ts";

// Warning lights mark unstable foundations: files that several others
// depend on and that keep changing. Every change to such a file reaches all
// that stand on it, so the score is the two multiplied: the number of files
// that depend on it by the number of times it changed in the window, a local
// change counting as one more. A file that changed once, or that few depend
// on, is no warning however large the other number is.
const changes = (p: Place) =>
  p.change ? (p.change.commits ?? 0) + (p.change.local ? 1 : 0) : 0;
export const dependents = (p: Place) => {
  let n = 0;
  for (const link of p.incoming ?? []) if (link.a !== p) n++;
  return n;
};
export function unsettled(p: Place) {
  return { dependents: dependents(p), changes: changes(p) };
}
// Few enough to be looked at one by one: a tenth of the files, and never
// more than ten.
export function unstable(files: Place[]) {
  const limit = Math.min(10, Math.ceil(files.length * 0.1));
  const churn = (p: Place) => p.change!.added + p.change!.deleted;
  return files
    .filter((p: Place) => dependents(p) >= 3 && changes(p) >= 2)
    .map((p: Place) => ({ p, score: dependents(p) * changes(p) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        churn(b.p) - churn(a.p) ||
        (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0),
    )
    .slice(0, limit)
    .map((entry) => entry.p);
}
