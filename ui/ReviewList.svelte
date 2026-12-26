<script lang="ts">
  import type { Place, Status } from "./types.ts";
  import { amount } from "./placeText.ts";
  import { colors as CHANGE, CHANGES, type survey } from "./review.ts";

  // The changed files of a review. A row leads to the building of its file.

  interface Props {
    // The files listed, district by district. The city before a change has no
    // added files, and the city after it no removed ones.
    changes: ReturnType<typeof survey>;
    // The one kind of change that is listed, or "" for all of them.
    only: Status | "";
    listed: boolean;
    // Whether the legend or the help is open next to it.
    beside: boolean;
    picked: Place | null;
    foldList: () => void;
    follow: (point: Place) => void;
    look: (file: Place) => void;
  }
  let {
    changes,
    only,
    listed,
    beside,
    picked,
    foldList,
    follow,
    look,
  }: Props = $props();
  const count = $derived(
    changes.groups.reduce((n, group) => n + group.files.length, 0),
  );
</script>

<div class="review-list" class:open={listed} class:beside>
  <button class="review-fold" aria-expanded={listed} onclick={foldList}>
    {only
      ? count.toLocaleString() +
        " " +
        CHANGES.find(([kind]) => kind === only)![2]
      : amount(count, "file")}{#if changes.reached}
      <small
        title="Unchanged files that depend on one of these"
      >
        · {amount(changes.reached, "depends", "depend")} on them
      </small>{/if}
  </button>
  {#if listed}
    <div class="review-rows">
      {#each changes.groups as group (group.folder.id)}
        <button
          class="review-district"
          title={group.folder.id}
          onclick={() => follow(group.folder)}
        >
          <span class="truncate">{group.folder.name}</span><small>
            {group.files.length}
          </small>
        </button>
        {#each group.files as p (p.id)}
          <button
            class="review-row"
            class:active={picked === p}
            title={p.id + (p.diff!.was ? " ← " + p.diff!.was : "")}
            onclick={() => look(p)}
          >
            <i style="background:{CHANGE[p.diff!.status]}"></i>
            <span class="truncate">{p.name}</span>
            <small>
              {#if p.diff!.added}<b class="in">
                  +{p.diff!.added}
                </b>{/if}{#if p.diff!.deleted}<b class="out">
                  −{p.diff!.deleted}
                </b>{/if}
            </small>
          </button>
        {/each}
      {/each}
    </div>
  {/if}
</div>
