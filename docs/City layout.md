The place of a file follows only from what its commit knows. One commit is always the same city, however it is opened, and most buildings stay where they are from one commit to the next.

## Decisions

- The previous layout is not remembered. A city reached by playing commits and the same city opened directly have to be equal.
- There are no settings per repository.
- Buildings may move, when a commit or the layout rules change. What matters is not a fixed position but that the eye can follow the motion.

## Staying in place

- Land is given out in steps rather than by the exact number of lines ([`rung()`](../ui/parcels.ts#rung)). An edit within a step moves nothing. In return, the land per line is not exactly equal.
- Borders between districts go by steps too, a quarter of a lot long ([`partition()`](../ui/parcels.ts#partition)), and so do the width of a river and how much is built per line. Without this nearly every commit would move the whole city by a hair, and no district could be kept from the city before. In return, what crosses a step moves by a quarter of a lot at once.
- Within a block, files follow the order in which they first appeared ([`arrival()`](../ui/streets.ts#arrival)). A new file joins a block or stands beside it without breaking it up. For this reason callers are not placed above what they call.
- A district that grows past a step still pushes its neighbours. That cannot be avoided without remembering the previous layout.

## Dividing the land

- [`layoutSteps()`](../ui/mapLayout.ts#layoutSteps) halves the land again and again along the folder tree. Each file gets land for its lines plus a small constant share, since a small building needs a pavement and a road too.
- A road is not drawn as a line but is the land left between blocks. It therefore has an even width, ends at another road and never has a building on it.
- Roads within a neighbourhood are parallel or at right angles. Only those between large areas run askew.
- Several small folders share one block.
- A river is as wide as its two regions are unrelated ([`regions()`](../ui/rivers.ts#regions)).

## The island

The land is divided with straight lines on a flat board and then bent as a whole into an island ([`lie()`](../ui/lie.ts#lie)). The bend keeps areas, so every file keeps its land, and its shape comes from the name of the repository alone. A stronger bend looks more like an island, but rectangular buildings no longer fit their slanted lots; the present strength is the compromise.

A lot has about the same size in every city. A small repository is a small island, and only for very large ones do the lots shrink instead.

## Finding roads

A route prefers to go straight. Between districts the busy roads are then made cheaper and the search is repeated, so that dependencies gather on shared roads. A route to another district is searched from gate to gate, and shortcuts leave out the detour to a gate. [streets.rs](../city/src/streets.rs) implements this with the search in [router.rs](../city/src/router.rs). Districts that are the same as in the city before keep their roads, and the result has to equal, road by road, a city built from nothing.
