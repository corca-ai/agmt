<script lang="ts">
  import type { MouseEventHandler } from "svelte/elements";
  import type { Usage } from "./inlineCalls.ts";
  import type { Fragment } from "./syntax.ts";

  // The name of a function where it is called. Pressing it unfolds the code of
  // the function below the line. A mark before the name stands for a function
  // that unusually many others call, or that calls unusually many (`tiers`).
  interface Props {
    // A piece of a line of code that is known to be a call.
    part: Fragment & { usage: Usage };
    id: string;
    chosen?: boolean;
    expanded: boolean;
    onclick: MouseEventHandler<HTMLButtonElement>;
  }
  let { part, id, chosen = false, expanded, onclick }: Props = $props();
</script>

<button
  class="seq-token"
  data-call={id}
  aria-current={chosen ? "location" : undefined}
  class:chosen
  data-fan-in={part.usage.inTier || undefined}
  data-fan-out={part.usage.outTier || undefined}
  data-usage={part.usage.summary}
  title={part.usage.summary}
  aria-expanded={expanded}
  {onclick}
>
  {part.text}
</button>
