<script lang="ts">
  // The icons of the page. The button around an icon says in words what it
  // does.
  let { name, w = 16 }: { name: string; w?: number } = $props();
  const icons: Record<string, string> = {
    close: "M6 6L18 18M6 18L18 6",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6",
    fit: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
    down: "M6 9l6 6 6-6",
    north: "M12 3l5 16-5-4-5 4z",
    play: "M8 5l11 7-11 7z",
    pause: "M8 5v14M16 5v14",
    earlier: "M14 6l-6 6 6 6",
    later: "M10 6l6 6-6 6",
  };
</script>

<svg
  aria-hidden="true"
  width={w}
  height={w}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
>
  <path d={icons[name]} />
</svg>
