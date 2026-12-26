// The shares of all functions that belong to the first, second and third tier
// at most: a mark in the code stands out only where few have one.
const SHARES = [0.02, 0.007, 0.003];

// How much functions stand out by a count, such as that of their callers:
// from 3 for the few with the highest counts to 0 for most of them, by count.
// Functions with the same count are in the same tier, the highest that has
// room for all of them.
export function tiers(counts: number[], [first, second, third] = SHARES) {
  const histogram = new Map<number, number>();
  for (const count of counts)
    histogram.set(count, (histogram.get(count) ?? 0) + 1);
  const result = new Map<number, number>();
  let cumulative = 0;
  for (const count of [...histogram.keys()].sort((a, b) => b - a)) {
    cumulative += histogram.get(count)!;
    const share = cumulative / counts.length;
    result.set(
      count,
      share <= third ? 3 : share <= second ? 2 : share <= first ? 1 : 0,
    );
  }
  return result;
}
