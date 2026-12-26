<script lang="ts">
  import type { Place, Point } from "./types.ts";
  import { amount, called, lengthOf } from "./placeText.ts";

  // The card beside the pointer: what lies under it, and what a click there
  // does.

  interface Props {
    hover: Place;
    pinned: Place | null;
    // Where the pointer is, and on which side of it there is room.
    pointer: Point & { left?: boolean; above?: boolean };
  }
  let { hover, pinned, pointer }: Props = $props();
  const about = $derived(called(hover));
</script>

<div
  class="map-tip"
  class:left={pointer.left}
  class:above={pointer.above}
  style="--x:{pointer.x}px;left:var(--x);top:{pointer.y}px"
>
  <div>
    {#if hover.road}
      <b>Road</b>
      <span>
        {amount(hover.mass, "dependency", "dependencies")}
      </span>
    {:else}
      <b class="truncate">{about.name}</b>
      {#if hover.level < 2}
        <span>{lengthOf(hover)}</span>
      {/if}
    {/if}
  </div>
  {#if !hover.road}
    <div>
      <span class="in">Used by {hover.incoming.length}</span>
      <span class="out">Uses {hover.outgoing.length}</span>
    </div>
  {/if}
  <small>
    {hover === pinned
      ? "Selected"
      : hover.road
        ? "Click: what passes here"
        : "Click: select it"}{hover.road
      ? ""
      : hover.level === 0
        ? " · Double-click: go there"
        : " · Double-click: look inside"}
  </small>
</div>
