import type { Engine, Project, Steps } from "./types.ts";
import { mount, unmount } from "svelte";
import ProjectGraph from "./ProjectGraph.svelte";
import { loadProject } from "./load.ts";
import { beside } from "./cityEngine.ts";
import { wake } from "./cityGpu.ts";
import { cityMeshSteps } from "./cityMesh.ts";
import { buildingsOf } from "./mapRender.ts";
import { projectGraphSteps } from "./projectGraph.ts";
import { sliced } from "./pause.ts";
import { plainly } from "./projectView.ts";

// Opens the page: fetches the city, lays it out and shows it.
//
// The worker that finds the streets (`beside`) and the GPU (`wake`) are
// started before the city is there, so that they get ready while it is
// fetched. The layout is done in slices, and its streets are found by the
// worker, since they take most of the time a city takes to open and would
// hold up the page for as long. What the mesh has without the streets is made
// meanwhile. The worker is closed afterwards to give its memory back. A city
// that is played starts its own.
let shown: Record<string, any>;
function aside(steps: Steps<any>) {
  const done = sliced(steps);
  // A failure is told where the mesh waits for the streets.
  done.catch(() => {});
  return done;
}
async function open(project: Project, engine: Engine) {
  const plan = {},
    model = await sliced(
      projectGraphSteps(
        project,
        project.timeline || project.review ? plan : undefined,
        engine,
        aside,
      ),
    ),
    shapes = buildingsOf(model),
    mesh = await sliced(cityMeshSteps(model, shapes, engine));
  engine.close?.();
  return { project, plan, model, shapes, mesh };
}

// Called when the past of the city shown has been made. The city with its
// past takes the place of the one without, and the view stays where it was.
async function grown() {
  const project = (await loadProject(undefined, plainly))!;
  // An error here lets the user ask for the past again.
  if (!project.timeline)
    throw new Error("The history was made, but the city came without it");
  wake();
  const props = await open(project, beside());
  const left = shown.leaving();
  await unmount(shown);
  shown = mount(ProjectGraph, {
    target: document.body,
    props: { ...props, left },
  });
}

document.body.setAttribute("aria-busy", "true");
const engine = beside();
wake();
loadProject(undefined, plainly)
  .then((project) => open(project!, engine))
  .then((props) => {
    document.title = "Dependencies · " + props.project.project;
    shown = mount(ProjectGraph, {
      target: document.body,
      props: { ...props, grown },
    });
  })
  .catch((error) => {
    engine.close?.();
    console.error(error);
    document.body.textContent = error.message;
    // A review may fail because of a branch that is gone by now.
    const params = new URLSearchParams(location.search);
    if (params.has("to")) {
      const city = params.get("city"),
        back = document.createElement("a");
      back.href = city ? "?" + new URLSearchParams({ city }) : "?";
      back.textContent = "Show the city";
      document.body.append(" ", back);
    }
  })
  .finally(() => document.body.removeAttribute("aria-busy"));
