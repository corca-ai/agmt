<script lang="ts">
  import type { Model } from "./types.ts";
  import type { Sight } from "./sights.ts";
  import { press } from "./placeText.ts";
  import { remember } from "./projectView.ts";

  // The legend at the lower right, and in its place the list of gestures and
  // keys.

  interface Props {
    model: Model;
    // How many commits there are to play.
    commits: number;
    // Whether the legend is unfolded, and whether the gestures and keys are
    // shown in its place.
    open: boolean;
    helping: boolean;
    paused: boolean;
    toggleLights: () => void;
    // Goes to the next one of a kind.
    visit: (kind: Sight) => void;
  }
  let {
    model,
    commits,
    open = $bindable(),
    helping = $bindable(),
    paused,
    toggleLights,
    visit,
  }: Props = $props();
  function fold() {
    open = helping || !open;
    helping = false;
    remember("key", open ? "open" : "");
  }
</script>

<!-- Folded away until asked for: the map is what is looked at. -->
<div class="city-key" class:open={open || helping}>
  {#if helping}
    <dl class="ways">
      <dt>{press}</dt>
      <dd>What uses it, what it uses</dd>
      <dt>Double-{press.toLowerCase()}</dt>
      <dd>Go in, down to the code</dd>
      <dt>Drag, scroll</dt>
      <dd>Move</dd>
      <dt><kbd>Shift</kbd> scroll, pinch</dt>
      <dd>Zoom</dd>
      <dt><kbd>Alt</kbd> drag, <kbd>Q</kbd> <kbd>E</kbd></dt>
      <dd>Turn</dd>
      <dt><kbd>F</kbd></dt>
      <dd>Whole city</dd>
      <dt><kbd>/</kbd></dt>
      <dd>Search</dd>
      {#if commits > 1}
        <dt><kbd>Space</kbd> <kbd>,</kbd> <kbd>.</kbd></dt>
        <dd>Play, step by commit</dd>
      {/if}
      <dt><kbd>Esc</kbd></dt>
      <dd>Clear the selection</dd>
    </dl>
  {:else if open}
    <dl>
      <dt>Height of a building</dt>
      <dd>Files using it</dd>
      <dt>Ground it takes</dt>
      <dd>Lines of code</dd>
      {#if model.aged}
        <dt>Style</dt>
        <dd
          title="Cool grey under pale concrete is new; warm stone under brown tile is old. In a village new houses have flat roofs and old ones ridges"
        >
          {model.lined ? "Age of its lines" : "Time since change"}
        </dd>
      {/if}
      <dt>Road width</dt>
      <dd>Size of the ground it divides</dd>
      <dt>Districts</dt>
      <dd>
        <span class="n">
          {model.levels[0].points.length.toLocaleString()}
        </span>
      </dd>
      <dt>Blocks</dt>
      <dd><span class="n">{model.blocks.toLocaleString()}</span></dd>
      <dt>When selected</dt>
      <dd>
        <span class="in">used by</span> · <span class="out">uses</span>
      </dd>
      <dt>Moving lights</dt>
      <dd>
        <button
          class="lights"
          title="Lights run along the roads from a file to what it uses"
          onclick={toggleLights}
        >
          {paused ? "Start" : "Stop"}
        </button>
      </dd>
    </dl>
    <div class="places">
      <small>{press} to visit, one after another</small>
      <button
        class="crane-link place"
        title="The files that changed most in the last 14 days, the most lines first. Click to visit the next one"
        disabled={!model.cranes.length}
        onclick={() => visit("cranes")}
      >
        <b>Cranes</b><span>changed most in 14 days</span><span class="n">
          {model.cranes.length}
        </span>
      </button>
      <button
        class="beacon-link place"
        title="Three or more files use it, and it changed at least twice in the last 14 days. Click to visit the next one"
        disabled={!model.beacons.length}
        onclick={() => visit("beacons")}
      >
        <b>Red beacons</b><span>unstable, much used</span><span class="n">
          {model.beacons.length}
        </span>
      </button>
      <button
        class="landmark-link place"
        title="Three or more files use it, it is older than half of all files, and it has not changed in 14 days. Click to visit the next one"
        disabled={!model.landmarks.length}
        onclick={() => visit("landmarks")}
      >
        <b>Landmarks</b><span>old, steady, much used</span><span
          class="n"
        >
          {model.landmarks.length}
        </span>
      </button>
      <button
        class="place"
        title="Where the most dependencies cross from one region to another. Click to visit the next one"
        disabled={!model.bridges.length}
        onclick={() => visit("bridges")}
      >
        <b>Bridges</b><span>between regions</span><span class="n">
          {model.bridges.length}
        </span>
      </button>
      <button
        class="place"
        title="Open ground in districts with many files. They say nothing about the code. Click to visit the next one"
        disabled={!model.parks.length}
        onclick={() => visit("parks")}
      >
        <b>Parks</b><span>in large districts</span><span class="n">
          {model.parks.length}
        </span>
      </button>
    </div>
  {/if}
  <div class="key-bar">
    <button
      class="key-toggle"
      title="What the map shows, and places to visit"
      aria-expanded={open && !helping}
      onclick={fold}
    >
      Legend
    </button>
    <button
      class="key-toggle"
      title="What you can do here (?)"
      aria-label="Help"
      aria-expanded={helping}
      onclick={() => (helping = !helping)}
    >
      ?
    </button>
  </div>
</div>
