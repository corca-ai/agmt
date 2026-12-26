What everything on the map says about the code. A city is a repository, a district a folder and a building a file; nothing can be read from what is listed here as having no meaning.

## Land

| Map      | Code                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Island   | One repository. Its size follows the number of files. The name of the city decides how it bends, and the coast changes as it grows.                           |
| Region   | A large part with few dependencies to the others, set apart by rivers                                                                                         |
| District | One folder that directly holds files                                                                                                                          |
| Block    | Files of a district that direct dependencies hold together                                                                                                    |
| River    | A border with few dependencies across it for how connected both sides are. The wider, the fewer. A narrow canal is only the place where the land was divided. |
| Bridge   | Where dependencies really cross a river                                                                                                                       |
| Park     | No meaning. It gives the eye a rest in a district of many files.                                                                                              |

Two files on opposite banks are not necessarily unrelated, since the water follows the border of a whole region. A repository that gives too little evidence may have no rivers.

## Buildings

| Sign           | Reading                                                                                                                                                                                                                           |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ground area    | Proportional to the number of lines, blank lines and comments included. It moves in steps to keep the layout steady, and is a little smaller where few files depend on the file.                                                  |
| Height         | How many files depend on this one ([`fanIn()`](../ui/mapRender.ts#fanIn)). Each doubling adds a floor, up to a limit set by the size of the lot. A file nothing depends on has the lowest building, or an empty lot in a village. |
| Style          | The age of the file. Cool, pale concrete is new; warm stone under a brown roof is old. In a village new houses have flat roofs and old ones ridges.                                                                               |
| Tower crane    | Among the files that changed most of late ([`hotspots()`](../ui/cranes.ts#hotspots))                                                                                                                                              |
| Red beacon     | A file that several others depend on and that keeps changing ([`unstable()`](../ui/beacons.ts#unstable))                                                                                                                          |
| Landmark       | A file that many depend on and that has long stayed the same ([`landmarks()`](../ui/landmarks.ts#landmarks)). The opposite of a beacon.                                                                                           |
| House, village | A small repository. As it grows, city buildings replace the houses, the most depended-on files first. They are read the same way.                                                                                                 |

The meaning of height cannot be switched. A city can be read at a glance only if a tall building always says the same thing.

Age is the day the middle line of the file was written, not the day it was last touched. A formatter that passes once should not turn the whole city into new construction. The styles split the files of a repository into quarters by rank, so a repository three months old has an old town as well.

Cranes and beacons do not mark defects. A crane marks much change and a beacon change that reaches several files; both only suggest where to look first. Uncommitted changes have no date and always count as recent. A merge counts as one change along its first parent. What the first commit of a repository brought in does not count as change.

## Roads

| Sign          | Reading                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| Road          | A way for calls, references, inheritance and imports. Many dependencies share one road.                       |
| Road width    | The size of the land the road divides, not its traffic                                                        |
| Moving lights | They run from the file that depends to the file it depends on. The denser, the more dependencies go that way. |
| Street lamps  | A busy road that many routes share                                                                            |
| Bends         | No meaning                                                                                                    |

If A calls B, the lights always run from A to B. They come from static analysis and say nothing about how often code runs or under what load. Two files on the same road are not necessarily connected, which is why a click on a road lists the files whose dependencies pass there.

## Colours

| Colour          | Meaning                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------- |
| Light grey      | Code: buildings                                                                                 |
| Dark grey       | Between code: roads and ground                                                                  |
| White           | What is selected                                                                                |
| Blue            | Dependencies coming in, from what uses the selection                                            |
| Orange          | Dependencies going out, to what the selection uses                                              |
| Purple          | Connected both ways                                                                             |
| Pink            | Found by a search                                                                               |
| Gold            | Cranes                                                                                          |
| Red             | Beacons only, except for deleted files in a review                                              |
| Green and amber | Files that the commit being played adds and changes. They step back once something is selected. |
| Greens and teal | Parks and water                                                                                 |

[Change review](<Change review.md>) lists the colours of a review.

## What has no meaning

The shade between buildings, glow, reflections on the water, the coastline, hills, woods and the islets offshore are scenery. Buildings grow slightly paler the more files depend on them, which only repeats their height.
