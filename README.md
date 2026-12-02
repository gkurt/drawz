# drawzee

A collaborative drawing engine and its renderer.

- `src/`: the engine, in TypeScript and free of any UI: an op-based last-writer-wins scene that
  merges between peers, and the `Controller` a surface drives with pointer and key events. What
  only the app around it can do (read handwriting, read the text under a pen, pick a file, open
  a text box) it asks through optional `ControllerHooks`, and does without where they are absent.
- `web/`: the renderer for a page, `crates/draw` compiled to wasm, painting straight onto the
  page's canvas (`drawzee/web`), and a Vite plugin that keeps it built (`drawzee/vite`).
- `crates/`: the renderer natively (`draw`), on a Canvas 2D over Skia (`canvas`).
- `wasm/`: the crate the page's module is built from (`scripts/build.mjs`).
- `dom/`: a ready surface for a page (`drawzee/dom`): the two canvases, the pointer and keys,
  the text box and a file picker for the Image tool. The toolbar is the page's own.
- `react/`: the same for React (`drawzee/react`).
- `examples/basic`: both, with a toolbar of plain buttons (`bun run dev`, port 36591).
- `examples/home`: the homepage, every part working: each tool over a picture, two peers
  syncing, ink that follows the windows it was drawn on, comment threads and pointers
  painted by the page (`bun run dev`, port 36592).

## A surface

```ts
import { createDrawing } from 'drawzee/dom';

const drawing = createDrawing({}); // the ControllerHooks the page answers
const surface = drawing.mount(container, {}); // viewport, keys, cursor, pickImage, ...
drawing.subscribe(() => show(drawing.controller.getTool()));
toolButton.onclick = () => drawing.controller.setTool('pen');
```

The drawing outlives the surface: `mount` again elsewhere and the scene comes too. A page
that draws its own text box, cursor or picker passes it in `SurfaceOptions`, and a page that
wants none of this drives the `Controller` itself.

A page that owns its controller calls `mountSurface(container, controller, options)` and
points the controller's `openTextEditor`/`closeTextEditor` at the surface. Its options take
the page's say over the pointer first (`pointer`: a pan or a pinch returns `true`), clip the
ink (`clip`), choose what the scene canvas paints (`scene`), paint over the live layer
(`overLive`) and hear each frame (`frame`). A page whose canvases are laid out its own way
still takes the press handling (`PointerInput`) and the text box (`TextBox`).

```tsx
import { DrawingCanvas, useDrawing, useDrawingState } from 'drawzee/react';

const drawing = useDrawing({});
const tool = useDrawingState(drawing, (c) => c.getTool());
return <DrawingCanvas drawing={drawing} style={{ height: 400 }} />;
```

## Pointers

The engine keeps every pointer's history (`PointerHistory`) and draws the ones nobody paints as
a plain dot. An app draws its own:

- `ControllerHooks.pointerStyle(kind)` says how much history a kind needs, whether it is still
  animating, and the id it is drawn as.
- Natively, and inside the page's module: a crate over `drawzee-web` calls
  `paint_pointers_with(paint)` from its `#[wasm_bindgen(start)]`, and the app builds it with
  `drawzee({ crate: "path/to/that/crate" })` in place of this package's module.
- In the page: `setPointerPainter(paint)` (`drawzee/web`) for what the module leaves.

```bash
bun test             # the engine
bun run build        # the wasm renderer into dist/
cargo test --manifest-path crates/Cargo.toml
```
