// The way from 0 to 1 that begins and ends at rest. What lies outside is taken
// for the nearer end.
export function smooth(t: number) {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
}
