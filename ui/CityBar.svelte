<script lang="ts">
  import type { Project, Refs, Status } from "./types.ts";
  import type { Playback } from "./playback.svelte.ts";
  import type { PastAsked } from "./pastAsked.svelte.ts";
  import { colors as CHANGE, CHANGES, SIDES } from "./review.ts";
  import { amount } from "./placeText.ts";
  import Icon from "./Icon.svelte";

  // The bar at the top: which city this is, and its commits to play, or the
  // two ends a review compares.
  interface Props {
    project: Project;
    // The review that is shown, if one is. It is not read from `project`,
    // which is only one side of the review for a while.
    review: Project["review"];
    play: Playback;
    asked: PastAsked;
    // The branches of the repository, where a server can tell them.
    refs: Refs | null;
    // Whether the city is seen, and not what is written in a file.
    showCity: boolean;
    // The one kind of change a review lists, or "" for all of them.
    only: Status | "";
    listed: boolean;
    // Goes to one of the files, to the next of them each time.
    showChanged: (paths: string[]) => void;
  }
  let {
    project,
    review,
    play,
    asked,
    refs,
    showCity,
    only = $bindable(),
    listed = $bindable(),
    showChanged,
  }: Props = $props();
  const short = (name: string) =>
    /^[0-9a-f]{40}$/.test(name) ? name.slice(0, 7) : name;
  // What was picked in a list. The list goes back to what the page shows, since
  // the browser may bring this very page back later, and the same branch has to
  // be there to be picked again.
  function pickedIn(list: HTMLSelectElement, shown: string) {
    const name = list.value;
    list.value = shown;
    return name;
  }
  // Opens another review, or leaves this one.
  function compare(from?: string, to?: string) {
    const params = new URLSearchParams({ city: project.project });
    if (to) {
      if (from) params.set("from", from);
      params.set("to", to);
    }
    location.search = params.toString();
  }
  function when(seconds: number) {
    return new Date(seconds * 1000).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  // The day alone, since there is little room: the title has the hour. The
  // year stands with it because a past may be many years long.
  function day(seconds: number) {
    return new Date(seconds * 1000).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }
</script>

<div
  class="city-name"
  class:compact={!showCity}
  class:timed={play.past.length > 1 || !!review}
>
  <!-- Two lines: the city and its commits to play, and below them the
       commit that is shown. -->
  <div class="city-title">
    <strong>{project.project.split("/").pop()}</strong>
    {#if play.past.length > 1}
      {@const frame = play.past[play.at]}
      <div class="past">
        <button
          title="Earlier commit (,)"
          aria-label="Earlier commit"
          disabled={play.at === 0}
          onclick={() => play.step(-1)}
        >
          <Icon name="earlier" w={14} />
        </button>
        <button
          title={play.playing ? "Pause (Space)" : "Play the commits (Space)"}
          aria-label={play.playing ? "Pause" : "Play the commits"}
          aria-pressed={play.playing}
          onclick={play.play}
        >
          <Icon name={play.playing ? "pause" : "play"} w={14} />
        </button>
        <button
          title="Later commit (.)"
          aria-label="Later commit"
          disabled={play.at === play.past.length - 1}
          onclick={() => play.step(1)}
        >
          <Icon name="later" w={14} />
        </button>
        <input
          type="range"
          min="0"
          max={play.past.length - 1}
          value={play.at}
          aria-label="Commit"
          aria-valuetext={frame.subject}
          oninput={(e) => play.slide(+e.currentTarget.value)}
        />
        <button
          class="past-pace"
          title="Playing speed. Click for the next one"
          aria-label={"Playing speed " + play.pace + "×"}
          onclick={play.faster}
        >
          {play.pace}×
        </button>
        <span
          class="past-count"
          title={"Commit " + (play.at + 1) + " of " + play.past.length}
          style="min-width:{String(play.past.length).length * 2 + 1}ch"
        >
          {play.at + 1}/{play.past.length}
        </span>
      </div>
    {:else if review}
      <!-- The branch that is reviewed, and the one it is compared with. -->
      <div class="review-ends">
        <select
          aria-label="Compared with"
          title="Compared with the commit where it left this branch"
          value={review.from}
          onchange={(e) =>
            compare(pickedIn(e.currentTarget, review.from), review.to)}
        >
          {#if !review.branches.some((b) => b.name === review.from)}
            <option value={review.from}>{short(review.from)}</option>
          {/if}
          {#each review.branches as branch}
            <option value={branch.name}>{branch.name}</option>
          {/each}
        </select>
        <span aria-hidden="true">←</span>
        <select
          aria-label="Reviewed branch"
          title="The reviewed branch"
          value={review.to}
          onchange={(e) =>
            compare(review.from, pickedIn(e.currentTarget, review.to))}
        >
          {#if !review.branches.some((b) => b.name === review.to)}
            <option value={review.to}>{short(review.to)}</option>
          {/if}
          {#each review.branches as branch}
            <option value={branch.name}>{branch.name}</option>
          {/each}
        </select>
        <button
          title="Leave the review"
          aria-label="Leave the review"
          onclick={() => compare()}
        >
          <Icon name="close" w={13} />
        </button>
      </div>
    {:else if showCity}
      <span class="city-size">{amount(play.files, "file")}</span>
      {#if asked.told?.stage === "making" || asked.told?.stage === "made"}
        <div
          class="past-coming"
          role="progressbar"
          aria-label="Making history"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={Math.round(asked.come * 100)}
        >
          <span>
            {asked.told.stage === "made"
              ? "Opening history"
              : (asked.told.what === "read"
                  ? "Reading commits "
                  : "Making history ") +
                asked.told.done.toLocaleString() +
                " / " +
                asked.told.all.toLocaleString()}
          </span>
          <i style="transform:scaleX({asked.come})"></i>
        </div>
      {:else if asked.told}
        <button
          class="past-ask"
          title={(asked.told.stage === "failed"
            ? "It could not be made. The terminal says why. Try again to make "
            : "Make ") +
            "the last " +
            amount(asked.told.commits, "commit") +
            " ready to play"}
          onclick={() => asked.ask(true)}
        >
          <Icon name="play" w={12} />{asked.told.stage === "failed"
            ? "Retry history"
            : "Load history"}
        </button>
      {/if}
    {/if}
    {#if !review && refs?.branches.length! > 1}
      <select
        class="review-pick"
        aria-label="Review a branch"
        title="Pick a branch to see what it changed"
        value=""
        onchange={(e) => compare("", pickedIn(e.currentTarget, ""))}
      >
        <option value="" disabled>Compare…</option>
        {#each refs!.branches.filter((b) => b.name !== refs!.main) as branch}
          <option value={branch.name}>{branch.name}</option>
        {/each}
      </select>
    {/if}
  </div>
  {#if review}
    {@const counts = project.compared!}
    <div class="past-about review-about">
      <div
        class="stages"
        role="radiogroup"
        aria-label="City shown"
      >
        {#each SIDES as [name, label, title], i}
          <button
            role="radio"
            aria-checked={play.side === name}
            title={title + " (" + (i + 1) + ")"}
            onclick={() => play.turnTo(name)}
          >
            {label}
          </button>
        {/each}
      </div>
      <span
        class="truncate"
        title={review.base.slice(0, 7) + " … " + review.head.slice(0, 7)}
      >
        {amount(review.ahead, "commit") +
          (review.behind
            ? " · " + review.behind.toLocaleString() + " behind"
            : "")}
      </span>
      <span class="review-counts">
        {#each CHANGES as [kind, sign, word]}
          {#if counts[kind].files}
            <button
              class="park-link"
              style="color:{CHANGE[kind]}"
              aria-pressed={only === kind}
              title={amount(counts[kind].files, "file") +
                " " +
                word +
                (only === kind ? " · list all" : " · list only these")}
              onclick={() => {
                only = only === kind ? "" : kind;
                listed = true;
              }}
            >
              {sign}{counts[kind].files.toLocaleString()}
            </button>
          {/if}
        {/each}
      </span>
    </div>
  {/if}
  {#if play.past.length > 1}
    {@const frame = play.past[play.at]}
    <div class="past-about">
      {#if refs && frame.revision && play.past[play.at - 1]?.revision}
        <a
          class="review-commit"
          title="See what this commit changed, building by building"
          href={"?" +
            new URLSearchParams({
              city: project.project,
              from: play.past[play.at - 1].revision!,
              to: frame.revision,
            })}
        >
          <code>{frame.revision.slice(0, 7)}</code>
        </a>
      {:else}
        <code>{frame.revision?.slice(0, 7) ?? "work tree"}</code>
      {/if}
      <span class="past-when" title={when(frame.time)}>
        {day(frame.time)}
      </span>
      <span class="truncate" title={frame.subject}>{frame.subject}</span>
      <!-- These keep their places and their width even when they are empty,
           so that nothing moves while the commits play. -->
      {#if showCity}
        <span
          class="city-size"
          style="min-width:calc({Math.max(play.most, play.files).toLocaleString()
            .length}ch + 2.4em)"
        >
          {amount(play.files, "file")}
        </span>
      {/if}
      <span class="past-changes">
        {#if play.changed?.added.length}<button
            class="park-link past-added"
            title="Go through the files this commit added"
            onclick={() => showChanged(play.changed!.added)}
          >
            +{play.changed.added.length}
          </button>{:else}<span></span>{/if}
        {#if play.changed?.modified.length}<button
            class="park-link past-modified"
            title="Go through the files this commit changed"
            onclick={() => showChanged(play.changed!.modified)}
          >
            ~{play.changed.modified.length}
          </button>{:else}<span></span>{/if}
        {#if play.changed?.removed.length}<span
            class="past-removed"
            title={"Removed: " +
              play.changed.removed.slice(0, 12).join(", ") +
              (play.changed.removed.length > 12 ? " …" : "")}
          >
            −{play.changed.removed.length}
          </span>{:else}<span></span>{/if}
      </span>
    </div>
  {/if}
</div>
