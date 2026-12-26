import type { Place } from "./types.ts";
import { dependents } from "./beacons.ts";

// A city is known by a few things that were there before the rest and have
// stood while the rest was built round them. Its landmarks are the files
// like that: older than half of all the files, with no change in the last
// two weeks, and depended on by several others. Among those the score is
// two numbers multiplied, as a beacon's is: the files that depend on it by
// how long it has stood. So a landmark is the other end from a beacon.
// Both are what much stands on; a beacon keeps moving and a landmark does
// not.
//
// How long a file has stood is the age of its lines: the days since the
// line in the middle was written, so that half of the file is older than
// that. A file that is touched often and changed little has stood long,
// and one that was rewritten last week has not, whenever it was first
// committed. Where the lines are not known it is the days that pass
// between one change to the file and the next, over all its history.
export function settled(p: Place) {
  return {
    dependents: dependents(p),
    born: p.born,
    commits: p.commits,
    lines: p.lineAge,
    stood: p.lineAge ?? p.born! / Math.max(1, p.commits!),
  };
}
const side = (p: Place) => Math.sqrt(p.tile.w * p.tile.h);

// How many a city has: none where there are too few files for one to stand
// out from, then one, and one more for every five hundred files up to
// twelve. A monument wants room to be seen from across the city, so a
// landmark's lot is among the largest sixth, and landmarks stand apart
// from each other: each is its own quarter's. `apart` is that distance on
// the map.
export function landmarks(files: Place[], apart = 0) {
  const limit =
    files.length < 40
      ? 0
      : Math.min(12, Math.max(1, Math.floor(files.length / 500)));
  if (!limit) return [];
  const lots = Float64Array.from(
    files.filter((p: Place) => p.tile?.poly?.length >= 3),
    side,
  ).sort();
  const room = lots[Math.floor(0.84 * (lots.length - 1))] ?? 0;
  const ranked = files
    .filter(
      (p: Place) =>
        (p.lineAge ?? p.born) != null &&
        p.era! >= 2 &&
        !p.change &&
        !p.crane &&
        !p.beacon &&
        p.tile?.poly?.length >= 3 &&
        side(p) >= room &&
        dependents(p) >= 3,
    )
    .map((p: Place) => {
      const { dependents, stood } = settled(p);
      return { p, score: dependents * stood, dependents };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.dependents - a.dependents ||
        (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0),
    );
  const chosen: Place[] = [];
  for (const { p } of ranked) {
    if (chosen.length === limit) break;
    if (
      chosen.every(
        (q) =>
          Math.hypot(q.center.x - p.center.x, q.center.y - p.center.y) >= apart,
      )
    )
      chosen.push(p);
  }
  return chosen;
}
