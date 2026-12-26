import { pastOf } from "./load.ts";

// How far the making of the past has come, as the server says it. `what` is
// "read" while the commits are read, `done` of `all` is how much of that part
// of the work is done, and `commits` is how many commits there will be.
interface Told {
  stage: string;
  what?: string;
  done: number;
  all: number;
  commits: number;
}

// The past of a city is made only when the user asks for it, since a long
// history takes a while. This asks the server for it and tells how far it has
// come. `grown` then puts the city with its past in the place of the one
// without.
export function pastAsked(city: string, grown: () => Promise<void>) {
  let told = $state.raw<Told | null>(null),
    // Whether an answer is being followed already: two clicks at once must not
    // open the city with its past twice.
    asking = false,
    ended = false;
  // Reading what the commits did is about a tenth of the work, and making
  // the city at each of them the rest.
  const come = $derived.by(() => {
    if (told?.stage === "made") return 1;
    if (told?.stage !== "making" || !told.all) return 0;
    const part = told.done / told.all;
    return told.what === "read" ? part * 0.1 : 0.1 + part * 0.9;
  });
  return {
    get told() {
      return told;
    },
    get come() {
      return come;
    },
    // Asks how far it is, or with `make` for it to be made, and follows it
    // to its end.
    async ask(make: boolean) {
      if (asking) return;
      asking = true;
      let found = await pastOf(city, make);
      while (!ended) {
        told = found ?? (told && { ...told, stage: "failed" });
        if (told?.stage !== "making") break;
        await new Promise((done) => setTimeout(done, 200));
        found = await pastOf(city);
      }
      if (!ended && told?.stage === "made")
        await grown().catch((error) => {
          console.error(error);
          told = { ...told!, stage: "failed" };
        });
      asking = false;
    },
    end() {
      ended = true;
    },
  };
}
export type PastAsked = ReturnType<typeof pastAsked>;
