<script lang="ts">
  import type { Link, Place, Site } from "./types.ts";
  import type { Panel } from "./projectCode.ts";
  import { unsettled } from "./beacons.ts";
  import { callSites } from "./inlineCalls.ts";
  import { settled } from "./landmarks.ts";
  import { amount, called, fullName, lengthOf } from "./placeText.ts";
  import { colors as CHANGE } from "./review.ts";
  import Icon from "./Icon.svelte";

  // The panel at the lower left: what is known of the selection, what it uses
  // and what uses it, and the ways into its code.
  interface Props {
    // What the panel is about: the selection, or what lies under the pointer.
    info: Place;
    // The selection, and the same unless it is a road.
    pinned: Place | null;
    picked: Place | null;
    // The files whose code is on the screen.
    panels: Panel[];
    // Which of its two lists is unfolded: "incoming", "outgoing" or "".
    list: "" | "incoming" | "outgoing";
    choose: (point: null) => void;
    follow: (point: Place) => void;
    enter: (point: Place | null) => void;
    read: (point: Place) => void;
    visitSite: (arc: Link, site: Site) => void;
  }
  let {
    info,
    pinned,
    picked,
    panels,
    list = $bindable(),
    choose,
    follow,
    enter,
    read,
    visitSite,
  }: Props = $props();
  const about = $derived(called(info));
  // The four styles of a building, by the age of its file.
  const eras = ["new build", "recent", "older", "old town"];
  // Whether the code of a file is on the screen well enough to be read.
  const open = (file: Place) =>
    panels.some((panel) => panel.p === file && panel.box.opacity > 0.35);
  // Whether the camera is as near to the code of a file as it goes.
  const nearest = (file: Place) =>
    panels.some((panel) => panel.p === file && panel.box.atLimit);
</script>

<div class="project-info" class:pinned={!!pinned}>
  <div class="info-name">
    <b class="truncate" title={info.road ? undefined : fullName(info)}>
      {info.road ? "Road" : about.name}
    </b>
    {#if info.road}
      <span>
        {amount(info.mass, "dependency passes", "dependencies pass")} here
      </span>
    {:else}
      {#if about.place}<span class="info-place">
          <bdi>{about.place}</bdi>
        </span>{/if}
      {#if info.level < 2}<span>
          {lengthOf(info)}
        </span>{/if}
    {/if}
    {#if pinned}
      <button
        class="let-go"
        title="Clear the selection (Esc)"
        aria-label="Clear the selection"
        onclick={() => choose(null)}
      >
        <Icon name="close" w={14} />
      </button>
    {/if}
  </div>
  {#if info.diff}
    <div class="diff-info" style="color:{CHANGE[info.diff.status]}">
      {(info.diff.status === "modified"
        ? "Changed"
        : info.diff.status[0].toUpperCase() + info.diff.status.slice(1)) +
        (info.diff.was ? " from " + info.diff.was : "") +
        (info.diff.now ? " to " + info.diff.now : "") +
        (info.diff.added || info.diff.deleted ? " ·" : "") +
        (info.diff.added ? " +" + info.diff.added : "") +
        (info.diff.deleted ? " −" + info.diff.deleted : "")}
    </div>
  {:else if info.reached}
    <div class="diff-info reached">
      Unchanged · depends on
      {amount(
        info.outgoing.filter((link: Link) => link.b.diff).length,
        "changed file",
      )}
    </div>
  {/if}
  {#if info.change}
    <div class="change-info">
      In 14 days · +{info.change.added} −{info.change.deleted}
      {#if info.change.commits}· {amount(info.change.commits, "commit")}{/if}
      {#if info.change.local}· uncommitted{/if}
    </div>
  {/if}
  {#if info.level === 1 && info.outline[0]?.astray}
    <div class="age-info">
      Too many syntax errors to find what is declared in it
    </div>
  {/if}
  {#if info.level === 1 && info.era != null}
    <div class="age-info">
      {info.age
        ? "Unchanged for " + amount(info.age, "day")
        : "Changed today"}{#if info.lineAge}
        {" "}· half its lines over {amount(info.lineAge, "day")} old{/if} · {eras[
        info.era
      ]}
    </div>
  {/if}
  {#if info.landmark}
    {@const why = settled(info)}
    <div class="landmark-info">
      Landmark · {amount(why.dependents, "file depends", "files depend")} on it ·
      {#if why.lines != null}
        half its lines have stood {amount(why.lines, "day")}
      {:else}
        changed {amount(why.commits!, "time")} in {amount(why.born!, "day")}
      {/if}
    </div>
  {/if}
  {#if info.beacon}
    {@const why = unsettled(info)}
    <div class="beacon-info">
      Red beacon · {amount(why.dependents, "file depends", "files depend")} on it
      · changed {amount(why.changes, "time")} in 14 days
    </div>
  {/if}
  <div class="project-counts">
    {#each ["incoming", "outgoing"] as const as dir}
      <button
        class={dir === "incoming" ? "in" : "out"}
        disabled={!pinned || !info[dir].length}
        aria-expanded={list === dir}
        title={!pinned || !info[dir].length
          ? undefined
          : list === dir
            ? "Fold the list"
            : "Unfold the list. Each row leads to its place"}
        onclick={() => (list = list === dir ? "" : dir)}
      >
        {#if info.road}
          {(dir === "incoming" ? "From " : "To ") +
            amount(info[dir].length, "file")}
        {:else if info.declaration?.kind === "class" && info[dir].length && info[dir].every((arc: Link) => arc.inheritance)}
          {(dir === "incoming" ? "Extended by " : "Extends ") +
            info[dir].length}
        {:else}
          {(dir === "incoming" ? "Used by " : "Uses ") + info[dir].length}
        {/if}
        {#if pinned && info[dir].length}<Icon name="down" w={12} />{/if}
      </button>
    {/each}
    {#if info.internal}
      <span title="Dependencies between things inside it">
        {info.internal} inside
      </span>{/if}
    {#if picked && picked.level < 2 && (picked.level === 0 ? picked.children.length : picked.plain === false) && !open(picked)}
      <button
        class="go"
        title={picked.level === 0
          ? "Fly to this folder (Enter)"
          : "See what is declared in it (Enter)"}
        onclick={() => enter(picked)}
      >
        {picked.level === 0 ? "Go there" : "Outline"}
      </button>
    {/if}
    {#if picked && picked.level >= 1 && !picked.unread && !nearest(picked.level === 2 ? picked.parent : picked)}
      <button
        class="go"
        title="Read its source here"
        onclick={() => read(picked!)}
      >
        Code
      </button>
    {/if}
  </div>
  {#if pinned && list}
    <div class="project-neighbors">
      {#each pinned[list] as arc}
        {@const other = list === "incoming" ? arc.a : arc.b}
        {@const sites = list === "incoming" ? callSites(arc) : []}
        {#each sites as site}
          {@const location =
            other.parent.id + ":" + site[0] + ":" + site[2]}
          <button title={location} onclick={() => visitSite(arc, site)}>
            <span class="truncate"><bdi>{fullName(other)}</bdi></span>
            <small>L{site[0]}:{site[2]}</small>
          </button>
        {/each}
        {#if !sites.length || arc.references || arc.inheritance}
          <button title={fullName(other)} onclick={() => follow(other)}>
            <span class="truncate"><bdi>{fullName(other)}</bdi></span>
            {#if pinned.road}<small>{arc.weight} here</small>{/if}
            {#if arc.inheritance}<small>
                {arc.inheritance} extends
              </small>{/if}
            {#if arc.references}<small>
                {amount(arc.references, "ref")}
              </small>{/if}
            {#if arc.calls && !sites.length}<small>
                {amount(arc.calls, "call")}
              </small>{/if}
          </button>
        {/if}
      {/each}
    </div>
  {/if}
</div>
