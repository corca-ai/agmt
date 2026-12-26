// The transition that unfolds the code of a call under its line. It animates
// the height the code takes, so that the lines below move along, also when it
// is folded again half way.
export function unfold(node: HTMLElement) {
  const win = node.ownerDocument.defaultView!;
  if (
    !node.animate ||
    win.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
    return { duration: 0 };
  const height = node.scrollHeight;
  if (!height) return { duration: 0 };
  return {
    duration: Math.min(460, 250 + Math.sqrt(height) * 5),
    easing: (t: number) => t * t * (3 - 2 * t),
    css: (t: number) =>
      `height:${height * t}px;min-height:0;overflow:hidden;opacity:${Math.min(1, t * 2.4)}`,
  };
}
