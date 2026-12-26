<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { fileSource, visibleRows, sizeInvocation } from "./projectCode.ts";
  import { fragments } from "./syntax.ts";
  import {
    inlineIndex,
    inlineBlocks,
    nameAt,
    selectedCallPath,
  } from "./inlineCalls.ts";
  import { unfold } from "./disclosure.ts";
  import CallToken from "./CallToken.svelte";
  import Icon from "./Icon.svelte";
  import type { Code, CodeLine, PanelBox } from "./projectCode.ts";
  import type { Anchor, Fragment } from "./syntax.ts";
  import type { ActiveCall, Block, Usage } from "./inlineCalls.ts";
  import type { Place, Project } from "./types.ts";

  // The code of one file, laid over its place on the map. As the camera comes
  // nearer it goes from the outline of the file to its full source, and a
  // call unfolds the code of what it calls below its line.
  interface Props {
    // Selects the call at a path, whose line ends `bottom` pixels down the
    // window.
    focusCall(owner: string, path: string, bottom: number): void;
    // The call that is selected, in whichever file it is.
    activeCall: ActiveCall | null;
    // Lists the places that call a function.
    showSites(key: string): void;
    showDefinition(key: string): void;
    // Asks for another frame, and for the links between lines to be drawn anew.
    schedule(): void;
    updateLinks(): void;
    project: Project;
    // The file, and where on the screen its lines are.
    point: Place;
    box: PanelBox;
    // Whether the file or something in it is selected.
    active: boolean;
    // The colour of its border where it is related to the selection.
    accent: string | undefined;
    selected: Place | null;
  }
  let {
    focusCall,
    activeCall,
    showSites,
    showDefinition,
    schedule,
    updateLinks,
    project,
    point,
    box,
    active,
    accent,
    selected,
  }: Props = $props();
  let code = $state.raw<Code | null>(null),
    error = $state(false);
  // The calls that are unfolded, by their path: "r.3" is the fourth call of the
  // file, and "r.3.0" the first call in the code unfolded there. They are kept
  // with the file, so that they are unfolded still when it is seen again.
  let levels = $state.raw<Record<string, number>>(
    untrack(() => point.openCalls ?? {}),
  );
  const index = $derived(
    code ? inlineIndex(project, project.byPath.get(point.id)!) : null,
  );
  const chosen = $derived(selectedCallPath(activeCall, point, index!));
  // The calls in each line that can be unfolded.
  const calls = $derived.by(() => {
    const lines = new Map<number, Anchor[]>();
    index?.fileCalls.forEach((call, i) => {
      const node = project.nodes[call.to],
        name = nameAt(code!.rows[call.line - 1], call.col, node.name);
      if (!node.body || !name) return;
      if (!lines.has(call.line)) lines.set(call.line, []);
      lines.get(call.line)!.push({ col: call.col, name, i });
    });
    return lines;
  });
  const opened = $derived.by(() => {
    if (!index || !Object.values(levels).some(Boolean)) return [];
    return inlineBlocks(index, levels);
  });
  function toggle(id: string, button?: HTMLElement) {
    const path = id.split(".");
    const call = index!.fileCalls[Number(path[1])];
    const bottom =
      !levels[id] && button
        ? button.getBoundingClientRect().bottom +
          (path.length === 2 ? (call.end - call.line) * box.pitch : 0)
        : 0;
    focusCall(call.owner, id, bottom);
    levels = { ...levels, [id]: levels[id] ? 0 : 1 };
    point.openCalls = levels;
  }
  // Tells the layout of the file how large the code unfolded under a call is,
  // so that the lines after it make room and the page is as wide as it needs.
  function measure(
    node: HTMLElement,
    { id, end }: { id: string; end: number },
  ) {
    const file = point;
    const observer = new ResizeObserver(([entry]) => {
      const { height, width } = entry.contentRect;
      if (sizeInvocation(file, id, end, height, width)) schedule();
    });
    observer.observe(node);
    return {
      destroy() {
        observer.disconnect();
        if (!file.openCalls?.[id] && sizeInvocation(file, id, end, 0))
          schedule();
      },
    };
  }
  // The parts of a line that are drawn differently: its syntax, its calls, and
  // the name that is selected. Where the outline of a file cuts a line short,
  // the parts after the cut are marked as its tail.
  function parts({ text, line, cut }: CodeLine): Fragment[] {
    const i = line - 1;
    const col = selected?.column! - 1;
    const name = selected?.name;
    const marked =
      !chosen &&
      selected?.parent === point &&
      selected.line === i + 1 &&
      text.slice(col, col + name!.length) === name;
    const anchors: Anchor[] =
      box.layout.body > 0.6 ? [...(calls.get(line) ?? [])] : [];
    if (marked) anchors.push({ col, name: name! });
    const tokens = fragments(
      text,
      code!.tones[i],
      anchors.sort((a, b) => a.col - b.col),
    );
    for (const token of tokens)
      if (token.i != null)
        token.usage = index!.usage(index!.fileCalls[token.i].to);
    if (cut == null || cut >= text.length) return tokens;
    let start = 0;
    return tokens.flatMap((token) => {
      const split = cut - start;
      start += token.text.length;
      if (split >= token.text.length) return token;
      const tail = {
        ...token,
        text: token.text.slice(Math.max(0, split)),
        tail: true,
      };
      return split <= 0
        ? [tail]
        : [{ ...token, text: token.text.slice(0, split) }, tail];
    });
  }
  // A page is made before it shows, so that the names in it can be measured. Where
  // no declaration of the file is known there are none, and its lines wait until
  // they show: whoever flies by would have thousands of them made for nothing.
  const rows = $derived(
    code && (box.opacity || point.children.length) ? visibleRows(box, code) : [],
  );
  onMount(() => {
    fileSource(project, point).then(
      async (result) => {
        code = result;
        await tick();
        updateLinks();
      },
      () => (error = true),
    );
  });
</script>

<div
  data-file={point.id}
  class="graph-code"
  class:interactive={box.opacity > 0.6 && box.layout.body > 0.6}
  class:active
  style:border-color={active ? null : accent}
  style:transform={"translate(" +
    box.left +
    "px," +
    box.top +
    "px) scale(" +
    box.scale +
    ")"}
  style:width={box.width / box.scale + "px"}
  style:height={box.height / box.scale + "px"}
  style:opacity={box.opacity}
>
  <div class="caption">
    <b>{point.name}</b>
    <!-- Of a commit just gone to only the numbers are known, and its source
         may still come. -->
    <span>
      {error
        ? project.sketch
          ? "Source not loaded"
          : "Source unavailable"
        : code
          ? point.id
          : "Loading…"}
    </span>
  </div>
  <div class="implementation">
    <!-- Each line ends with a newline of its own. They are placed one by one,
         and would be copied as a single line without. -->
    {#each rows as row (row.line)}
      <div
        class="source-row"
        data-hidden={row.opacity < 0.6 ? "true" : undefined}
        style:transform={"translateY(" +
          row.top +
          "px) scaleY(" +
          row.weight +
          ")"}
        style:opacity={row.opacity}
        class:declared={!chosen &&
          selected?.parent === point &&
          selected.line === row.line}
      >
        <span class="number">{row.line}</span><span
          data-line={row.line}
          data-cut={box.layout.body < 0.6 ? row.cut : undefined}
        >
          {#each parts(row) as part}{#if part.i != null && box.layout.body > 0.6 && row.opacity > 0.6}
              {@render call(part, "r." + part.i)}
            {:else if !part.tail || box.layout.body > 0}<span
                style:opacity={part.tail ? box.layout.body : null}
                class={part.span
                  ? "source-selection"
                  : part.tone
                    ? "syn-" + part.tone
                    : undefined}
              >
                {part.text}
              </span>{/if}{/each}
        </span>{"\n"}
      </div>
    {/each}

    {#each opened as block (block.id)}
      {@const end = index!.fileCalls[Number(block.id.slice(2))].end}
      {@const offset =
        box.layout.slots?.get(block.id) ?? box.layout.offset(end)}
      <div
        class="call-slot"
        use:measure={{ id: block.id, end }}
        style:transform={"translateY(" +
          ((box.firstY - box.top + offset) / box.scale - 30) +
          "px) scaleY(" +
          box.layout.body +
          ")"}
        style:opacity={box.layout.body}
      >
        <div
          class="call-block"
          data-invocation={block.id}
          transition:unfold|global
        >
          {@render children(block.children)}
        </div>
      </div>
    {/each}
  </div>
</div>

{#snippet call(part: Fragment, id: string)}
  <CallToken
    part={part as Fragment & { usage: Usage }}
    {id}
    chosen={chosen === id}
    expanded={!!levels[id]}
    onclick={(event) => toggle(id, event.currentTarget)}
  />
{/snippet}

{#snippet children(blocks: Block[])}
  {#each blocks as row (row.id)}
    {#if row.children}
      <div class="call-block" data-invocation={row.id} transition:unfold>
        {@render children(row.children)}
      </div>
    {:else if row.code}
      <div
        class="seq-row"
        class:ends-call={row.endsCall}
        data-message={row.start?.id}
      >
        <div class="seq-source inline-source" style:--depth={row.depth}>
          {#if row.start}
            {@const node = project.nodes[row.key]}
            {@const fn = index!.get(row.key)}
            {@const location =
              node.file +
              ":" +
              fn.first +
              (fn.source.length > 1
                ? "–" + (fn.first + fn.source.length - 1)
                : "")}
            {@const count = index!.usage(row.key).count}
            <div class="inline-origin" data-definition={row.key}>
              <button
                class="inline-close"
                aria-label={"Collapse " + node.name}
                title={"Collapse " + node.name}
                onclick={() => toggle(row.path)}
              >
                <Icon name="down" w={13} />
              </button>
              <button
                class="inline-jump"
                title={"Open " + location}
                onclick={() => showDefinition(row.key)}
              >
                {location}
              </button>
              {#if count > 1}
                <button
                  class="site-count"
                  aria-label={count + " call sites for " + node.name}
                  onclick={() => showSites(row.key)}
                >
                  ↖ {count} sites
                </button>
              {/if}
            </div>
          {/if}
          {#each row.code as line}
            <div class="seq-line">
              <span class="seq-no">
                {line.number}
              </span><span class="seq-text">{#each line.parts as part}{#if part.i != null}{@render call(
                    part,
                    row.path + "." + part.i,
                  )}{:else}<span
                    class={part.tone ? "syn-" + part.tone : undefined}
                  >
                    {part.text}
                  </span>{/if}{/each}</span>
            </div>
          {/each}
        </div>
      </div>
    {/if}
  {/each}
{/snippet}
