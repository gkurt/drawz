# drawz

A collaborative drawing engine and its renderer.

- `src/`: the engine, in TypeScript and free of any UI: an op-based last-writer-wins scene that
  merges between peers, and the `Controller` a surface drives with pointer and key events. What
  only the app around it can do (read handwriting, read the text under a pen, pick a file, open
  a text box) it asks through optional `ControllerHooks`, and does without where they are absent.
- `web/`: the renderer for a page, `crates/draw` compiled to wasm, painting straight onto the
  page's canvas (`drawz/web`). The package ships it built and inlined, so it loads in any
  bundler with no setup ([The ink module](#the-ink-module)).
- `crates/`: the renderer natively (`draw`), on a Canvas 2D over Skia (`canvas`), and the
  pointers it paints (`pointer`). `drawz` with `default-features = false` leaves the renderer
  out: the model, the ops, the pointer history and the toolbar, with no Skia to build.
- `wasm/`: the crate the page's module is built from (`scripts/build.mjs`), published as
  `drawz-web`.
- `dom/`: a ready surface for a page (`drawz/dom`): the two canvases, the pointer and keys,
  the text box, where the Image tool's picture comes from, and the lines in its backdrop a
  mark snaps onto. It has no toolbar.
- `edges/`: the lines in a picture and the areas they close (`drawz/edges`).
- `react/`: the same for React (`drawz/react`).
- `toolbar/`: a toolbar's state and commands over a drawing, with no DOM (`drawz/toolbar`).
- `react/toolbar.tsx`: that toolbar as unstyled React parts on Base UI (`drawz/react/toolbar`).
- `react/threads.tsx`: a drawing's comment threads as chrome reads and acts on them, wherever
  they are held (`drawz/react/threads`).
- `backdrop/`: what a mosaic or magnifier reads under the ink, from a picture, a video, a
  canvas or the page itself (`drawz/backdrop`).
- `registry/`: the same parts styled with Tailwind, as shadcn registry items (`registry.json`).
- `examples/basic`: a surface with a toolbar of plain buttons (`bun run dev`, port 36591).
- `examples/home`: the homepage, every part running under the registry's bars: drawing over a
  screen of windows round a blank canvas (tools, backdrop, frames, pointers), synced to a
  watching machine beside it (port 36592).
- `examples/shadcn`: the registry items in a Tailwind app, light and dark (port 36593).

## The ink module

The renderer is a wasm module, published inside the package: `loadInk()` (or the first paint)
loads it with no setup, in Vite, webpack, Rollup, Parcel, esbuild or no bundler at all, since it
is inlined as base64 in a chunk of its own. To serve it as a file instead, which keeps the
~700 KB of base64 off the page, hand it over before the first paint:

```ts
import wasm from 'drawz/drawz_web_bg.wasm?url'; // or your bundler's way to a file's URL
import { configureInk } from 'drawz/web';

configureInk({ wasm }); // a URL, a Response, the bytes or a WebAssembly.Module
```

An app that paints its own pointers natively builds its own module over the `drawz-web`
crate (see [Pointers](#pointers)) and hands both halves of that build over:

```ts
configureInk({ bindings: () => import('./ink/pkg/my_ink.js'), wasm: myInkWasmUrl });
```

The module must be built from the same drawz release as the package; `loadInk()` refuses
another one, naming both. Once it is loading, the same source handed over again (a hot reload
running the setup again) is ignored, and another one throws.

## A surface

```ts
import { createDrawing } from 'drawz/dom';

const drawing = createDrawing({}); // the ControllerHooks the page answers
const surface = drawing.mount(container, {}); // viewport, keys, cursor, pickImage, ...
drawing.subscribe(() => show(drawing.controller.getTool()));
toolButton.onclick = () => drawing.controller.setTool('pen');
```

`keys` tunes the shortcuts, or is `false` for a page with its own. The number keys colour the
next mark and Escape puts the tool down; an editor of one picture wants
`keys: { colors: 'selection', escape: 'select' }`: the keys then change what the toolbar's
colour control stands for (what is held, else the ink of the tool in hand), and Escape lets go
of what is held and returns to the Select tool.

The drawing outlives the surface: `mount` again elsewhere and the scene comes too. A page
that draws its own text box, cursor or picker passes it in `SurfaceOptions`, and a page that
wants none of this drives the `Controller` itself.

The pointer wears a drawn cursor for each tool (`toolCursor`): a placing tool's crosshair
carries its glyph, a brush is a ring the size of its tip in its ink, the eraser a small ring,
the highlighter an I-beam with an ink dot over writing (including picture text reported by `isTextAt`),
each white over a dark outline so it reads over any picture. `cursor: cursorKit(glyphs)` keeps
them with an app's own icons (Lucide's by default, as the toolbar's); `browserCursor` is the
platform's own.

A page that owns its controller calls `mountSurface(container, controller, options)` and
points the controller's `openTextEditor`/`closeTextEditor` at the surface. Its options take
the page's say over the pointer first (`pointer`: a pan or a pinch returns `true`), clip the
ink (`clip`), choose what the scene canvas paints (`scene`), paint over the live layer
(`overLive`) and hear each frame (`frame`). A page whose canvases are laid out its own way
still takes the press handling (`PointerInput`) and the text box (`TextBox`).

What only the app knows, each with a web default:

- `createDrawing({ palette: { colors, backgrounds } })`: the colours the drawing offers. The
  toolbar's swatches, the number keys and the selection bar all read `controller.palette()`,
  and the first ink is the one the drawing starts with.
- `controller.setStyle({ blend: 'multiply' })`: the Highlighter's ink multiplied with what is
  under it, as a real marker's is, so writing stays as dark as it was, whatever the ink's
  opacity (`highlight`). Marks already made keep the way they were laid. Over a picture the
  page shows under the drawing, the surface needs that picture as its `backdrop` to blend with
  it. An SVG says it as `mix-blend-mode`, which a reader that knows none of it lays over.
- `setLook({ accent, handle, hover, dot, fonts })` (`drawz`): the accent the selection, caret
  and grid wear, and the font stack for each face (`hand`, `sans`, `mono`), for both renderers.
  One per page; every surface repaints, so a theme switch sets it again. Peers wrap the same
  words alike only when they resolve the same faces, so an app ships the faces it names.
- `arrivals`: pictures and words pasted or dropped from outside land on the drawing, a paste
  in the middle and a drop under the pointer; a paste the drawing has its own copy for stays
  its own. An SVG, as a file or pasted as its words, adds the drawing it keeps as marks, and
  any other is read into marks (`svg: 'picture'` keeps it one picture). `readClipboard` reads the app's clipboard where the page gets no `paste` event (a
  webview), and the container wears `data-drawz-drop` while something is held over it.
- `placeImage(file, at, box)`: where a pasted, dropped or picked picture goes; absent, it is
  embedded in the op (`embedPicture` in `drawz/dom`: at most `EMBEDDED_PX` on its longest
  side, a JPEG kept a JPEG, named by its SHA-256; with `keep`, an app that stores the whole file
  itself puts only a preview in the op, named as it kept it). `decode(src)`: how an image shape's `src` becomes pixels; absent,
  the document fetches it.

```tsx
import { DrawingCanvas, useDrawing, useDrawingState } from 'drawz/react';

const drawing = useDrawing({});
const tool = useDrawingState(drawing, (c) => c.getTool());
return <DrawingCanvas drawing={drawing} style={{ height: 400 }} />;
```

The drawing lives as long as the component, through rerenders and hot reloads. The callbacks
handed to `useDrawing` and `DrawingCanvas` (`emitOps`, `viewport`, `pointer`, `onSurface`, ...)
are always the latest render's, so they may read state; a new `viewport` refits the page.
`interactive`, `backdrop` and `pictureSources` follow their props; other values, and which
callbacks are given at all, are read once.

## A toolbar

Three layers, each usable without the next:

- `drawz/toolbar`: `ToolbarModel` reads what a toolbar shows (`state`: the tool, the
  colour and size of the selection or of the next mark, the palette, history, the selection's
  actions and parameters, the camera's `zoom`) and changes it (`setTool`, `setColor`, `setSize`,
  `setParam`, `act`, `undo`, `zoom('in' | 'out' | 'actual' | 'fit')`, ...). `sizeShown` is the
  number to print beside the size: a font size for the Text tool and for held text. A controller says nothing about changes the page makes on it directly,
  so a page that calls the controller itself calls `refresh()`. A toolbar in another window
  than the drawing sends `ToolbarCommand`s, which the drawing's side runs with
  `applyCommand(controller, command, drawing.camera)`; `shownParams` is the selection's parameters as they
  cross, and `selectionBarAt` stands that window's bar beside the selection. How a selection bar lays out
  (`layoutParams`, `layoutActions`, `placeSelectionBar`, `popoverSide`), colour maths for a
  picker, and the English labels are here too, with each tool's icon as SVG (`TOOL_GLYPHS`,
  `toolSvg`) and the size and history keys' (`SIZE_GLYPHS`, `HISTORY_GLYPHS`, `glyphSvg`).
  A toolbar drawn natively reads the same from the `drawz` crate:
  `drawz::toolbar::tools::TOOLS` has each tool's id, name, default keys, icon and what the
  colour and size controls stand for, with their presets, ranges and defaults, and
  `font_size_for`; `HISTORY_KEYS` is undo, redo and clear the same way. `toolbar::color` is the
  picker's colour maths, `toolbar::layout` the default layout and what a stack's key wears
  (`DEFAULT_TOOLS` and `wornTool` here), and `model::palette::tones_of` a colour's five tones.
- `drawz/react/toolbar`: the model as Base UI parts with no look of their own:
  `DrawingToolbar` (`Tool`, `History`, `Swatches`, `Swatch`), `Size`, `SelectionBar`
  (fixed beside the selection, in a portal), `Param` and `HoldPopover` (a button whose
  popover is picked from by a tap, a hold-and-slide or the wheel, portalled or laid beside
  the trigger, a key's `openSignal` toggling it; `pickColorInZone` and
  `scrollPick` read a colour picker laid out in its zones). Each forwards Base UI's props and says its state
  in data attributes (`data-pressed`, `data-mixed`, `data-side`). `ToolbarProvider` takes
  the app's words (`labels`, `labels.words` for the chrome's own) and what only the app can
  do, each with a web default: `sampleColor` (the browser's eyedropper), `keptColors` (the
  page's `localStorage`), `clipboard` (write only; an app that can read its own passes `read`
  for ⌘V) and `layer` (attributes on every layer floated in a portal, for a click-through
  window telling its interface apart); hooks (`useToolbarState`, `useParam`, `useParamLayout`,
  `useSelectionPopoverSide`, `useCloseOnSurfacePress`, ...) serve parts the page draws itself.
- `registry.json`: shadcn items over those parts, styled with the theme's tokens, which an app
  copies in and edits: `drawz-toolbar` (`ToolBar`, `StyleBar`), `drawz-selection-bar`,
  `drawz-color-picker` (a hue ring and shade triangle with typed values, presets and kept
  colours) and `drawz-icons` (Lucide, and a picture of every built-in option). The
  selection bar stands a primary colour as a colour wheel, a group of one choice as a button
  wearing it, and any other group as a popover of rows; then its main actions, and a menu of
  the rest. A press on the drawing while one of its popovers is open only closes it
  (`useCloseOnSurfacePress`, `useSwallowSurfacePress`), unless it takes hold of the
  selection, a handle or the held ink (`Controller.takesSelectionAt`), which goes on to the
  drawing; presses elsewhere are untouched.
  A bar drawn where the drawing is not (another window, a page with no surface) is handed a
  `held` selection instead (`HeldSelection`: its parameters, actions, setters and place), and
  reads the app's names from `labels` on `ChromeProvider`.
  `drawz-slider-button` is a number behind one key (its icon and value on it, a slider in a
  hold popover, with `sizeSliderTrack` and `opacitySliderTrack`), the slider's counterpart of
  `ColorWheelButton` for a palette with no room for a track. `drawz-gradient-picker` is a
  gradient behind one key: a strip of stops to add, drag, clone and colour, its shape, angle
  (`AngleDial`) and centre (`PositionDial`), presets and kept gradients (`keptGradients` on
  `ChromeProvider`). The model (`Gradient`, `gradientCss`, `addStop`, `settleStop`, …) is in
  `drawz`. `drawz-controls` holds a panel's named rows: `ValueSlider`, `SwitchRow`,
  `TextRow`, `SelectRow` (a menu, optionally searched), `SegmentRow`, `ChoiceRow` and
  `SegmentedControl`; `drawz-toolbar` exports the `popupClass` and `menuItemClass` every
  popover and menu shares.
  `ToolBar` lays out `tools`, groups of entries with a separator between each two: a tool, an
  array of tools stacked behind one key (it wears the one last in hand; a hold, a right-click
  or the wheel reaches the rest), `'undo'`, `'redo'` or `'clear'`, or an element of the app's
  own. `DEFAULT_TOOLS` (`drawz/toolbar`) offers every tool, stacked by kind. Composed `children` take the
  layout's place: `ToolGroup`, `ToolKey`, `ToolStack`, `HistoryKey`, `ToolSeparator`,
  `ToolGroups` (a layout inside a composed bar), and `StackKey` for a stack of the app's own;
  `useToolBarKeys` gives a key of the app's own the bar's look and side, and `ToolBarKeys` sets
  them for keys in a strip of the app's own. A bar fed by the app
  rather than a drawing takes `held` tools (`ToolSource`, the brush included).
  `SizeKey` and `ColorKey` are the size and colour as keys, named for what they stand for now
  (`sizeLabel`, `colorLabel`) and offered the palette's colours for it (`brushPresets`). `flat` lays out nothing of its own: its
  keys and separators are laid out by the element it is in, for a container that folds them itself.

```tsx
import { ToolbarProvider } from 'drawz/react/toolbar';
import { DrawzSelectionBar } from '@/components/drawz/drawz-selection-bar';
import { StyleBar, ToolBar } from '@/components/drawz/drawz-toolbar';

<ToolbarProvider drawing={drawing}>
  <div className="relative">
    <DrawingCanvas drawing={drawing} onSurface={setSurface} />
    <ToolBar className="absolute top-3 left-1/2 -translate-x-1/2" />
    <StyleBar className="absolute bottom-3 left-1/2 -translate-x-1/2" />
    <DrawzSelectionBar surface={surface} inset={{ top: 64, bottom: 64 }} />
  </div>
</ToolbarProvider>;

// A shorter bar: groups, and a stack of shapes behind one key.
<ToolBar tools={[['select'], ['pen', ['rect', 'ellipse', 'arrow'], 'text'], ['undo', 'redo']]} />;

// The whole palette (`DEFAULT_TOOLS` from drawz/toolbar): tools, then the size and colour of the next mark or the selection
// (`SizeKey` from drawz-slider-button, `ColorKey` from drawz-color-picker), then history.
<ToolBar tools={[...DEFAULT_TOOLS, [<SizeKey key="size" />, <ColorKey key="color" />], ['clear', 'undo', 'redo']]} />;

// The same, composed, with a key of the app's own.
<ToolBar>
  <ToolGroup>
    <ToolKey tool="select" />
    <ToolStack tools={['rect', 'ellipse', 'arrow']} />
    <ShareKey />
  </ToolGroup>
  <ToolSeparator />
  <ToolGroups layout={[['undo', 'redo']]} />
</ToolBar>;
```

## A blank canvas

A drawing over a picture has no ground: the page shows through. A blank canvas gives its drawing
one, and its surface a camera:

```ts
const drawing = createDrawing({ ground: { color: '#ffffff', pattern: 'dots', sheet: { w: 1200, h: 800 } } });
const surface = drawing.mount(container, { camera: true });
surface.camera?.fit();
```

- **The ground** (`controller.ground()`, `setGround(change)`) is a colour, a pattern (`none`,
  `dots`, `grid`, `graph`, `lines`, `isometric`), its spacing in page units, and an optional
  sheet. It is part of the drawing: it syncs to peers, undoes, and saves with the document.
  `ControllerHooks.ground` is the default until someone chooses another.
- **The renderer paints it** behind the marks, natively too. Only the colour is part of the
  picture: a mosaic or a lens over it shows the colour and the ink. The pattern and the sheet's
  outline are guides for drawing, never read by a mosaic, and left out of a picture made to keep
  (`drawScene(..., ground, false)`, `GroundPaint.guides`). The pattern is ruled in page units, so
  it pans and zooms with the ink, fades out where it is too fine to read, and is drawn dark on a
  light ground and light on a dark one. A pattern of the app's own is
  `setGroundPainter(name, paint)` (`drawz/web`).
- **The sheet** stands in the ground as an outline: the size the canvas suggests, what the
  camera opens on and fits, and what `controller.extent()` answers (else the marks' box).
- **The camera** (`SurfaceOptions.camera`) pans with the wheel, a drag with Space held or the
  middle button, and two fingers; it zooms about the pointer with ⌘ or Ctrl and the wheel, and
  with a pinch. `surface.camera` has `fit()`, `actualSize()`, `zoomBy()`, `panBy()`, `set()` and
  `subscribe()`. It opens on the drawing at actual size, or whole where that is too big, once
  its container has a size; `camera: { view }` or a `set()` before then is where it opens
  instead, and `camera: { view: 'fit' }` or an early `fit()` opens it on the whole drawing. `extent` answers
  what a fit shows where that is not the drawing's own.
- **`CanvasPicker`** (`drawz-canvas` in the registry) offers the background from
  `palette.backgrounds`, the patterns drawn small, and three spacings, in the chrome's words.
- **`DrawzMinimap`** (`drawz-map` in the registry) shows the drawing small in a corner while
  some of it is out of view, with the part on screen outlined: a press or a drag aims the view,
  a double-click fits, and its grip walks it round the corners clear of the page's `inset`.
  **`DrawzViewMenu`** is the zoom menu a right-click on its `target` opens. Both take a
  `ViewMap` (`drawz/react/toolbar`): `useSurfaceMap(surface)` for a drawz canvas, or a
  page's own pan and zoom as `ViewControls` with the mapped `size`, `cut`, `painted` and
  `paint`. The map takes an `underlay` (the picture the ink is drawn over), a `region` it shows
  and a `crop` it outlines; the menu offers Zoom to crop for a `crop` and a view's `frameRegion`.

## A picture to keep

`exportPicture(controller, options)` (`drawz/web`) is the drawing as a PNG (or `type` and
`quality` for JPEG and WebP); `renderPicture` is the same as a canvas. Every placed picture and
the text face arrive before it paints, and the ground's colour is in it, its guides are not.

```ts
// A blank canvas: its sheet, else its marks with `margin` round them, at `scale` px a unit.
const png = await exportPicture(controller, { scale: 2 });
// Over a picture: that picture's size, with it under the ink and under every mosaic.
const shot = await exportPicture(controller, { size: { width: 2880, height: 1800 }, backdrop });
```

`region` keeps another part of the page, `pictures` resolves blob pictures at full size, and
`maxPixels` (4096² by default, iOS Safari's limit) lowers the scale rather than fail.
`pictureFrame` says what would be kept, and at what scale, before anything is painted.

## Editing the picture under a drawing

`PictureEditor` (`drawz/web`) crops, turns, flips and resizes the picture a drawing is over,
each step in the drawing's own history, so Undo walks through marks and steps as they were made:

```ts
const editor = new PictureEditor(drawing.controller, image); // loaded: an image, a canvas, a bitmap
let surface: Surface | null = null;
surface = drawing.mount(container, {
  camera: { view: 'fit', extent: () => editor.region },
  backdrop: editor.backdrop(() => surface?.viewport ?? null),
});
await editor.crop({ x: 40, y: 0, width: 640, height: 480 }); // pixels of the picture as it stands
await editor.rotate(90); // clockwise; also flip('x' | 'y') and resize({ width, height })
const file = await editor.render(); // the picture and its marks, a canvas at its own size
```

A crop only moves the part of the page that is kept (`region`), so the marks stay marks. The
other steps make them part of the picture and start the page afresh; a comment thread stays and
moves with what it is about, and Undo gives the marks back. The page paints the picture under
the ink with `editor.paint(ctx, surface.viewport)`, on `surface.onPaint` and `editor.subscribe`.
A step leaves the camera where it was; `surface.camera?.fit()` shows the new whole.
`stages()` is every picture on the way with the ink laid on it and the step then taken, for an
app that does the same to a file of its own. An app with another kind of edit that swallows the
marks makes it with `controller.bakeInk(edit)`, and keeps one that does not with `recordEdit`.

## A drawing to keep as SVG

`exportSvg(controller, options)` (`drawz/web`) is the drawing as an SVG file; `renderSvg` is
the same as text. The same renderer writes it as it paints a canvas, so it shows what the
screen shows, as paths and text that stay sharp at any size and open in any vector editor.
What only pixels show is laid in as pictures: a mosaic's blocks and a lens's enlargement
clipped to their outline, and the edge or shadow a finish casts under the mark. Text in the
bundled face carries the face.

The drawing itself is kept in the file's `<metadata>` as a `drawz/scene@1` document, so
`parseDocument` reads the SVG back as it reads the JSON, and the file opens again whole:

```ts
const file = await exportSvg(controller, { scene: { savedAt: new Date().toISOString() } });
// Later, from a picked or dropped file, JSON or SVG alike:
controller.loadDocument(parseDocument(await file.text()));
```

It takes `exportPicture`'s options but `size`: `scale` is file units a page unit (1 by
default), `rasterScale` canvas pixels a unit for what is laid in as pictures (2 by default,
lowered past `maxPixels`), and `scene: false` writes the picture alone. An edit made to the
picture in another app is not read back: the kept document is the drawing. `embedDocument`
keeps a document in any SVG.

`serializeDocument(doc)` is a document as the text of a file. Each record is written with one
stamp, `[counter, place in actors]`, and a stamp of its own only for a field changed later;
a shape's field holding its default is left out. `parseDocument` reads it back whole, and also
reads a document written with `JSON.stringify`, which is only larger.

A stroke's samples are kept, in documents, ops and live previews alike, as `StrokePoints`:
`{ xy, p?, t? }`, one flat array per channel, rounded to a hundredth of a unit, a thousandth
of pressure and a whole millisecond. `fromStrokePoints` reads them back as points and
`toStrokePoints` writes them.

Dropped or pasted on a surface, an SVG that keeps a drawing adds its marks to this one,
centred where it lands and held, as `controller.insertDocument(doc, at)` does.

Any other SVG is read into marks by `svgMarks(svg)` (`drawz/dom`) and put down as one undo
with `controller.insertMarks(items, at)`, where `{ group: [...] }` lands as a group, nested as
given. The page's own SVG engine lays the file out off screen, so its CSS, transforms and
units resolve as a browser draws them, and each part becomes the mark that draws it: `rect`
and `circle`/`ellipse` boxes, filled and outlined, a `line` an arrow with its markers, a
path or polyline of straight pieces that many lines (dashes kept), a curved one even ink,
`text` text in the nearest face, an embedded picture a picture. Every `<g>` is a group, and so
is a part that lands as more than one mark.

Only what no mark draws becomes a picture, and only that much of the part: a gradient fill
under its outline, still a mark, and the fill of a filled path under its outline as lines or
ink. A part with a filter, a mask or a clip is a picture whole, since that acts on all of it;
so is text painted with a gradient or outlined. Pictures that touch, one after the other, are
one, so an icon in a diagram is one picture rather than a picture for each of its paths, and a
file with nothing a mark draws is one picture. Before it is laid out, a file loses its scripts,
embedded pages, handlers, animation and every address pointing out of it, so it runs nothing
and fetches nothing.

A mosaic is a redaction in the picture: a mark it covers part of is laid in as a picture with
that part cut out, as is the backdrop, so nothing it hides is in the file's paths, text or
pictures. The kept document is the whole drawing, hidden marks included, so a file to share
with what a mosaic hides kept from its reader is written with `scene: false`.

A native surface that draws marks itself (onto a PDF's page, say) takes them as plain geometry:
`drawz::render::paths::mark_paths(&shape)` is the paths a stroke, a line or an arrow with its
heads, a rectangle or an ellipse is painted with, in page units and in order, each filled or
stroked (`Pen`) in its colour, recorded from the same painter with no canvas. `path_data`
writes one as SVG path data.

## Pointers

The engine keeps every pointer's history (`PointerHistory`), and `controller.setPointer(kind)`
makes the hand one. drawz paints its own kinds natively (`crates/pointer`, in the page's
module):

- `aim`: a translucent dot.
- `laser`: a lit dot, a fading streak behind every held button, a pulse for a tap.
- `arrowhead`: a dart that leans into its travel, flaps a wing for a press and sends copies of
  itself for a scroll.
- `os`: nothing, for a hand whose own arrow is on the screen.

`pointerStyles({ marks })` draws the gestures round them: a ripple for a press (left for the
primary button, right for the secondary), a caret for the wheel, a halo for a held modifier.
Off by default, as a pen on a drawing wants; on, or per kind, for a presenter. A pointer sent
no colour wears the look's `dot`. `builtinPointerAtRest(kind)` is one's resting box and the
room its marks keep, for placing it like a sprite.

```ts
const styles = pointerStyles({ marks: (kind) => kind === 'laser' });
createDrawing({ ...hooks, pointerStyle: (kind) => (kind === 'ring' ? RING : styles(kind)) });
```

Any other kind is the app's: `ControllerHooks.pointerStyle(kind)` says how much history it
reads and whether it is still moving, and it is painted

- natively, by a crate over `drawz-web` whose `#[wasm_bindgen(start)]` calls
  `paint_pointers_with(paint)`, built by the app (`wasm-bindgen --target web`) and handed to
  `configureInk({ bindings, wasm })`; asked
  first, so it may restyle drawz's kinds too, and hand them on to
  `drawz_pointer::live::paint_live`;
- or in the page, by `setPointerPainter(paint)` (`drawz/web`), for what the module leaves.

What nobody paints is the plain dot. A native surface passes `paint_live` to `draw_live`.

A pointer the app draws itself, such as another machine's mouse over a picture of its screen,
goes to `drawLive(ctx, viewport, { pointers }, images)` (`drawz/web`) with three more fields:
`picture` (that machine's own arrow, `{ src, width, height, hotspot }`, drawn under the body
with its hotspot on the pointer, and cleared by the gestures), `size` (a multiple of its
natural size) and `over` (what it points at, in logical coordinates).

## Backdrops

A mosaic or a magnifier reads the pixels under the ink from the surface's `backdrop`: a
`Backdrop` paints them into the box the canvas covers on the page, and says through `subscribe`
when they change, so the surface repaints with no input. One with no `subscribe` is asked
again on every paint. `createDrawing(el, { backdrop })`, `<DrawingCanvas backdrop={…}>` or
`surface.setBackdrop(…)` swaps it. `drawz/backdrop` has three:

- `mediaBackdrop(source, { place })`: an image, a video (every frame), a canvas or a bitmap;
  `changed()` for a canvas the page drew into.
- `snapshotBackdrop(element, capture)`: a part of the page as a library pictures it, e.g.
  modern-screenshot's `(el, filter) => domToCanvas(el, { filter, scale: devicePixelRatio })`;
  taken again after the element changes, throttled, and only while something reads it.
  drawz's own elements (`data-drawz`) are left out.
- `drawableBackdrop(canvas)`: a canvas the browser renders elements into (HTML-in-Canvas),
  exact and synchronous; `null` where the browser has none.

## Snapping

⌘ (Ctrl off a Mac) pulls the edge of a mark being moved, resized or drawn onto the lines near
it: the other marks' boxes, the elements the attachment ladder offers, the app's own lines
(`ControllerHooks.snapLines`), and the lines in the surface's backdrop. The surface finds those
itself (`drawz/edges`): the backdrop read small when a gesture first snaps, read again once it
changes, never when nobody snaps. `controller.setSnapping(change)` says the rest:

```ts
controller.setSnapping({
  when: 'always', // 'held' (the default) | 'always', ⌘ letting go | 'never'
  reach: 6, // page units, at a view as wide as the page; 4 by default
  marks: true, // the other marks' boxes
  ladder: true, // the elements the ladder offers
  lines: true, // the app's lines and the backdrop's
});
// The backdrop's lines: `false` off, or how they are found.
drawing.mount(el, { backdrop, edges: { width: 1000, minConfidence: 0.5, every: 500 } });
```

`width` is how wide the backdrop is read: 640 by default, about a unit off on a page-wide
surface; the page's own width puts the lines exactly, at about twice the cost.
`surface.pictureEdges()` is what was found, for an app offering the areas those lines close:
`findRegions(field)` ranks them, and `offerAreas`/`freshAreas` merge them with areas the app
knows some exact way. `analyze` takes any luma plane, `sampleLuma` reads one off anything a
canvas draws, and `fieldLines` turns the edges into lines in any space; `areaTargets(field,
areas)` adds the areas' own edges, for a crop dragged over the picture.

## Where a picture comes from

The Image tool marks a place and asks for a picture. A surface offers it from its
`pictureSources` (`drawz/dom`): with one that can give a picture now, the tool goes straight
to it; with several, the page's chooser asks which. The sources:

- `fileSource()`: the file dialog, the photo library on a phone. The only one by default.
- `cameraSource()`: a photo from the camera, offered on a touch device.
- `screenSource()`: a screen, window or tab, chosen in the browser's sharing dialog, where it
  has one; one frame is kept and the share stops. `thisTab`, `prefer`, `type` and `quality`
  tune it; `grabScreenPicture` is the same without a surface, `failed` telling it a capture
  that went wrong from one the user turned down.
- Any of the app's own: `{ kind, label?, offered?(), pick() }`, such as a desktop app's area
  picker. `pick` runs inside the press that chose it, which a dialog needs.

**`DrawzPictureSources`** (`drawz-picture-sources` in the registry) is the chooser: a menu
where the picture will land. Rendering it offers its `sources` (`webPictureSources()` by
default: file, camera, screen) and answers `usePictureAsk(surface)`. A page with its own chooser
reads `controller.pictureAsk()`, which the tool keeps when the app takes no `pickImage`.

## What a shape belongs to

Over a picture of windows and controls, `ControllerHooks.ladderAt(x, y)` answers the things
under a point, outermost first, and `setAttachLadder` offers them as a ladder: a shape placed
belongs to the rung in effect and follows it. A wheel walks it (`stepAttachRung`); a pen and a
finger see it unasked. **`DrawzLadder`** (`drawz-ladder` in the registry) is its chrome: an
outline on the rung, the writing a stroke joins underlined, and a panel naming the rung that a
hand swipes to step, keeping out from under the pointer. It reads `useAttachLadder(surface,
options)`, which follows the ladder at the rate the surface paints (`surface.onPaint`); an app
that reads the ladder itself too follows it once and hands it to **`LadderPanel`**. The rules are in
`drawz/toolbar` (`ladderWindow`, `rungsSwiped`, `ladderCorner`, `rungIcon`, `ladderMarks`).

## Comment threads

The Comment tool pins a point or marks out an area, and a thread is a record of its own: its
messages, nested under what they answer, sync, undo and save like everything else
(`controller.addThread`, `reply`, `editMessage`, `resolveThread`, ...). A message is made of
parts: words, pictures, videos, files and voice notes with what was said in them.

**`DrawzThreads`** (`drawz-threads` in the registry, on shadcn/ui's Message, Bubble, Message
Scroller, Attachment, Marker and Input Group) draws them over a surface: each one's pin, the
card a pressed pin opens, and the box the Comment tool asks for, which takes words, pasted or
dropped files and voice notes. **`DrawzThreadList`** is the same threads as a list. They write
as `controller.setThreadAuthor(author)`, and read `useThreads(surface)`. With no
`ControllerHooks.placeComment` of the app's own, the controller keeps the tool's draft
(`commentDraft()`) for the layer to open its box on.

Under a `ToolbarProvider` the threads are its drawing's. Threads held elsewhere (a drawing in
another window, a store with no drawing open) go through `ThreadsProvider` in
`drawz/react/threads`, with a `ThreadsSource` of the app's: what they are now (`read`,
`subscribe`) and the same acts a controller has. `useThreads` places them over anything with a
`viewport`, an `element` and `onPaint`, a `Surface` or the app's own.

What only the app can do goes through either provider, with web defaults:

- `media` (`ThreadMedia`): where a message's files are kept and loaded from. By default
  `memoryMedia()`, the page's memory, named by SHA-256 and shared by every drawing on the page.
  One with no `keep` shows files and takes none, and a message is words.
- `recorder` (`VoiceRecorder`): what records a voice note. By default `browserRecorder()`:
  `MediaRecorder` and the microphone's level, with the Web Speech API transcribing on the
  device where the browser can (`transcribe: 'any'` allows a speech service; `false`, none).
  `null` offers no microphone. A recorder that keeps its clips itself answers a clip's `blob`
  rather than its `file`.
- `labels.threadWords` (`words` on `ThreadsProvider`): every word the threads show.

```bash
bun test             # the engine
bun run build        # the package into dist/: the wasm module, then the JavaScript and types
bun scripts/consumers/check.ts  # the built package in a bare Vite and webpack app, in Chromium
cargo test
cargo test -p drawz --no-default-features  # the crate without Skia
```
