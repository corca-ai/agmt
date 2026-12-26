The decisions about how the page looks, moves and is used, with their reasons. The goal behind them is a city whose streets grow familiar the more often it is visited. [Map legend](<Map legend.md>) defines what each element means.

## Reading order

- From afar the city shows large modules and where change gathers; closer, files and their relations; closer still, declarations and code. Each zoom answers the next question.
- The relations of a selected file are read before the terrain. Buildings in front of them fade only where they overlap, and the names of related files show even when hidden.
- The everyday lights are always dimmer and smaller than those of the selection.
- A name stands only on its own building. Where there is no room it is left out: no name is better than one that seems to belong to another building.
- Names of places are widely spaced capitals and names of files keep their spelling. The shape of the letters alone has to tell them apart.
- When there is room for only some names, the files with more dependents keep theirs. Those are the tall buildings.

## Looks

- A city building is its lot raised into a prism. There are no windows, floor lines, rooftop equipment or cast shadows. More forms make the city restless and blur the two values that matter, ground area and height.
- Monuments keep their special forms in villages only. A landmark in a city differs just by a slightly brighter material and a light at its foot.
- It is night and the moon is the only light. It is fixed to the screen, so light comes from the upper left however the city is turned. If the shading changed with every turn, the same building would look like another.
- Depth is read from a soft darkness where the sky is hidden, not from shadows. It has neither direction nor edge, so it draws no shapes on other buildings.
- Only what emits light glows. A glow that reached the roofs would soften the edges that separate the forms.
- Street lamps are a cool white. Warm colours already have a meaning.
- Ground and buildings share one camera ([`cityCamera()`](../ui/cityCamera.ts#cityCamera)). It is turned by 45° against the map, so that the long lines dividing the land do not run along the faces of the buildings.

## Motion

- Only what changes appears to change. A building moves, grows or sinks; it does not vanish and reappear.
- Highlights and names change with a short fade. Panning alone never makes a name flicker.
- Details appear gradually with the zoom, without a step where they suddenly switch.
- Things of one kind thin out with distance. Street lamps must not merge into lines of light.
- A still scene is not redrawn, and the user can turn off the lights that move by themselves.

## Controls

- Whatever covers the map has to be worth what it covers. Only the commit bar, the search box with its two buttons for the view, `Legend` and `?` are always there. They keep their size and place during playback.
- The top bar shows the name of the current city only, without links to other cities.
- Text on the top bar that leads somewhere has a dotted underline, to tell it from text that is only read.
- An explanation appears where the pointer is ([`tips()`](../ui/tips.ts#tips)). The one line shown to newcomers does not return once anything has been selected.
- What is pointed at shows in a small card by the pointer, and what is selected in the panel at the lower left. If they looked alike, it would be unclear what a click did.
- A button says what it does: Used by and Uses, not incoming and outgoing.
- The wheel pans, and Shift with the wheel or a pinch zooms, because reading code needs scrolling.
- The rotation is not saved. A familiar place should always start from the same side.
- Pressing a call opens its implementation below it, so that readers do not lose their place.

## Reviewing a new feature

1. Which structure or change does it make quicker to notice?
2. Does it conflict with what size, height or colour already mean?
3. Can familiar places still be found after a small change to the code?
4. Can the same thing be followed while zooming in and out?
5. Does the same explanation hold for other repositories, and is the sign left out where there is no evidence?
