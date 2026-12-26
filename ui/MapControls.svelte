<script lang="ts">
  import type { Place } from "./types.ts";
  import type { seek } from "./model.ts";
  import Icon from "./Icon.svelte";

  import { amount } from "./placeText.ts";

  // The controls at the upper right: the search and the two buttons for the
  // view. What the search finds is listed under it and lit on the map for as
  // long as there is something in the field.
  interface Props {
    query: string;
    sought: ReturnType<typeof seek> | null;
    // Whether the city is seen, and not what is written in a file.
    showCity: boolean;
    // Whether the city is seen otherwise than whole.
    away: boolean;
    // Which way the camera faces, as an angle from north.
    bearing: number;
    follow: (point: Place) => void;
    fit: () => void;
    face: (angle: number) => void;
  }
  let {
    query = $bindable(),
    sought,
    showCity,
    away,
    bearing,
    follow,
    fit,
    face,
  }: Props = $props();
  let field: HTMLInputElement,
    results = $state<HTMLElement>(),
    // Whether the list is unfolded, and which row of it Enter opens.
    searching = $state(false),
    chosen = $state(0);
  // At another commit the search may find less than it did.
  const active = $derived(
    Math.max(0, Math.min(chosen, (sought?.list.length ?? 0) - 1)),
  );
  const unfolded = $derived(searching && !!sought);
  export function find(anew = true) {
    field.focus();
    if (anew) field.select();
  }
  export const typing = () => document.activeElement === field;
  // Folds the list where the focus is on one of its rows or on a button beside
  // it, and says whether it was unfolded.
  export function fold() {
    if (!unfolded) return false;
    field.focus();
    searching = false;
    return true;
  }
  function visit(point: Place | undefined) {
    if (!point) return;
    searching = false;
    field.blur();
    follow(point);
  }
  function typed(e: KeyboardEvent) {
    if (e.isComposing) return;
    const rows = sought?.list.length ?? 0;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      searching = true;
      if (rows)
        chosen = (active + (e.key === "ArrowDown" ? 1 : rows - 1)) % rows;
      results
        ?.querySelector(".row:nth-child(" + (active + 1) + ")")
        ?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") visit(sought?.list[active]);
    else if (e.key === "Escape") {
      if (query) query = "";
      else field.blur();
      searching = false;
    }
  }
</script>

<div
  class="graph-controls"
  onfocusout={(e) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null))
      searching = false;
  }}
>
  <label class="search">
    <Icon name="search" w={14} />
    <input
      id="query"
      type="search"
      autocomplete="off"
      spellcheck="false"
      role="combobox"
      aria-label="Search files and symbols"
      aria-autocomplete="list"
      aria-expanded={unfolded}
      aria-controls="results"
      aria-activedescendant={unfolded && sought?.list.length
        ? "result-" + active
        : undefined}
      placeholder="Search files and symbols"
      title="Search files and symbols (/)"
      bind:this={field}
      bind:value={query}
      onfocus={() => (searching = true)}
      oninput={() => {
        searching = true;
        chosen = 0;
      }}
      onkeydown={typed}
    />
    {#if sought}
      <span
        class="search-count"
        title="{sought.total.toLocaleString()} found, in {amount(
          sought.files.size,
          'file',
        )} lit on the map"
      >
        {sought.total.toLocaleString()}
      </span>
    {/if}
  </label>
  <button
    class="fit"
    title="Show the whole city (F)"
    aria-label="Show the whole city"
    onclick={fit}
  >
    <Icon name="fit" />{#if away}<span>Whole city</span>{/if}
  </button>
  {#if showCity}
    <button
      title="Face north again. Alt + drag turns the city (N)"
      aria-label="Face north again"
      onclick={() => face(0)}
    >
      <span
        class="compass"
        style="transform: rotate({(bearing * 180) / Math.PI}deg)"
      >
        <Icon name="north" />
      </span>
    </button>
  {/if}
  {#if searching && sought}
    <div
      id="results"
      role="listbox"
      aria-label="Search results"
      bind:this={results}
    >
      {#each sought.list as item, i (item.id)}
        <button
          class="row"
          id={"result-" + i}
          role="option"
          aria-selected={i === active}
          class:active={i === active}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => visit(item)}
        >
          {item.name}<small>
            {item.level === 2 ? item.parent.id : item.id}
          </small>
        </button>
      {:else}<div class="none">Nothing found</div>{/each}
      {#if sought.total > sought.list.length}
        <div class="none">
          and {(sought.total - sought.list.length).toLocaleString()} more
        </div>
      {/if}
    </div>
  {/if}
</div>
