WebGPU draws the city and its names; a Canvas 2D layer on top draws the cranes, and code is laid over it as part of the page. While the camera moves everything is redrawn, and at rest the finished picture stays and only what moves is drawn. [Design principles](<Design principles.md>) covers what it should look like.

## Decisions

- No rendering engine or 3D library is used.
- There is no WebGL or Canvas version of the city. Without WebGPU the page only explains what is missing.
- Panning and zooming have to cost the same. No finished picture is stretched, so nothing blurs while zooming.
- The shape of the city is made once and stays on the GPU. A new selection changes only a light value per building, and a new commit at first only two heights.
- The browser shapes the letters. Each name is drawn once onto a sheet and the GPU places its part ([`nameSprites()`](../ui/nameSprites.ts#nameSprites)). At their real size this is the sharpest way.
- What the pointer is on is worked out on the CPU.

## A frame

The comment at the top of [cityGpu.ts](../ui/cityGpu.ts) lists the pictures a frame is made of, and names the modules that make them. The shaders come from [`shaders()`](../ui/cityShaders.ts#shaders) and the vertices from [`cityMesh()`](../ui/cityMesh.ts#cityMesh).

- Buildings are drawn before the ground, so that ground hidden by them is never computed.
- Pixels with costly colours are drawn without `discard`. With it, the GPU would also compute pixels that end up hidden.
- Buildings are not sorted, not even those that fade in front of highlighted ones. Depth is compared per pixel.
- Costly things that stand still, such as how much sky is hidden from each place, are worked out apart from the frame. A frame only reads them.
- Fast playback lowers the resolution and details that go unnoticed. They return when it stops.
- A city at rest smooths its edges over several frames and is then drawn no more.

If the browser takes the GPU device away, the page asks for another and uploads the city again. After repeated losses in a short time it gives up and asks the user to reload the page.

## Measuring

With `?meter` in the address, [`meter()`](../ui/meter.ts#meter) moves the map by itself and times the frames. It leaves out one thing at a time, which shows on the device itself where the time goes.
