// Shows beside a control what it does, as soon as the pointer rests on it.
// The text is the `title` of the control, which the browser itself would show
// late and small. While it is shown here the control has no `title`, so that
// the browser does not show it a second time.

// A `title` split into its text and the key at its end, which is drawn as a
// key: "Show the whole city (F)". Only names of keys count, since the subject
// of a commit may well end in "(#12)".
export function textAndKey(title: string) {
  const [, text, key] = title.match(
    /^(.*?)(?: \((Space|Esc|Enter|[A-Z0-9,./?])\))?$/s,
  )!;
  return { text, key };
}

export function tips(host: HTMLElement) {
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  host.append(tip);
  let on: HTMLElement | null = null,
    said = "",
    timer: ReturnType<typeof setTimeout> | undefined,
    // When a tip was last hidden: going from one control to the next shows
    // the next tip without a wait.
    last = -Infinity;
  function hide() {
    clearTimeout(timer);
    if (!tip.hidden) last = performance.now();
    tip.hidden = true;
    // The title is given back, unless the control has a new one by now.
    if (on && !on.title) on.title = said;
    on = null;
  }
  function show() {
    const { text, key } = textAndKey(said);
    tip.replaceChildren(text);
    if (key) {
      const cap = document.createElement("kbd");
      cap.textContent = key;
      tip.append(cap);
    }
    tip.hidden = false;
    const at = on!.getBoundingClientRect(),
      all = host.getBoundingClientRect(),
      { offsetWidth: w, offsetHeight: h } = tip;
    const x = Math.max(
      8,
      Math.min(all.width - w - 8, at.left - all.left + (at.width - w) / 2),
    );
    const under = at.bottom - all.top + 7;
    const y = under + h > all.height - 8 ? at.top - all.top - h - 7 : under;
    tip.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
  }
  function over(e: PointerEvent) {
    if (e.pointerType === "touch") return;
    const next =
      (e.target as Element).closest?.<HTMLElement>("[title]") ?? null;
    if (on && (next === on || (!next && on.contains(e.target as Node)))) return;
    hide();
    if (!next || !next.title) return;
    // A title that only repeats a text is shown where that text is cut off.
    if (
      next.textContent.trim() === next.title &&
      [next, ...next.querySelectorAll("*")].every(
        (part) => part.scrollWidth <= part.clientWidth + 1,
      )
    )
      return;
    on = next;
    said = next.title;
    next.removeAttribute("title");
    timer = setTimeout(show, performance.now() - last < 300 ? 0 : 220);
  }
  host.addEventListener("pointerover", over);
  host.addEventListener("pointerleave", hide);
  host.addEventListener("pointerdown", hide);
  host.addEventListener("keydown", hide);
  // The control may be elsewhere in a window of another size.
  window.addEventListener("resize", hide);
  return () => {
    hide();
    tip.remove();
    host.removeEventListener("pointerover", over);
    host.removeEventListener("pointerleave", hide);
    host.removeEventListener("pointerdown", hide);
    host.removeEventListener("keydown", hide);
    window.removeEventListener("resize", hide);
  };
}
