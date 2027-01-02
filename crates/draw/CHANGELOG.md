## drawz@0.8.1

### The highlighter shows an I-beam with its ink colour over text

Use `isTextAt` to tell the cursor where recognized text lies in a picture.

## drawz@0.8.0

### A picker's colour maths in Rust

`drawz::toolbar::color`: `Hsv` and hex both ways, `shade_corners`, `shade_at`, `shade_point`, `working_hue`, the nudges, `contrast_on`, `parse_color` and `format_color`, answering as `drawz/toolbar` does.

### A colour's tones in Rust

`drawz::model::palette::tones_of` and `shade`.

### The Rust crate without Skia

`drawz` paints behind a `render` feature, on by default. With `default-features = false`, `drawz::model`, `drawz::sync`, `drawz::pointer` and `drawz::toolbar` build with no Skia and no C++ toolchain; `drawz::render` and `drawz::export` need the feature.

### The size and history keys as data

`SIZE_GLYPHS`, `HISTORY_GLYPHS` and `glyphSvg` in `drawz/toolbar`; in Rust `SizeMeaning::glyph`, `HISTORY_KEYS` and `glyph_svg`.

### What a tool's colour and size start as, in Rust

`ColorRole::default_color` and `SizeMeaning::default_size`, as `brushDefaults` answers.

### `DEFAULT_TOOLS` is in `drawz/toolbar`

It moved out of the registry's `drawz-toolbar` item, so a bar of any kind lays out the same tools; import it from `drawz/toolbar`. `wornTool` is the tool a stack's key wears. Both are in Rust as `drawz::toolbar::layout`.

## drawz@0.7.0

### Crop, turn, flip and resize the picture under a drawing, in the drawing's own undo history

`PictureEditor` in `drawz/web`: `crop` keeps the marks editable, `rotate`, `flip` and `resize` make them part of the picture, and Undo gives them back. `paint` and `backdrop` show the picture under a surface, `render` is the whole at its own size, and `stages` lists the steps with the ink laid before each.

### `controller.bakeInk(edit, place?)` and `controller.settle()`

The first takes every mark away as one action with an edit of the app's; the second submits an open text box, drops a gesture and lets go of the selection.

### `camera: { extent }` says what a camera fits

### The Highlighter's ink can be multiplied with what is under it

`controller.setStyle({ blend: 'multiply' })` keeps writing under a marker as dark as it was: over ink, the ground and the surface's `backdrop`, in an exported picture, and in an SVG as `mix-blend-mode`. Laid over stays the default. In Rust it is `Style::blend`, and `MarkPath::multiply` for a surface drawing the paths itself.

### `useDrawing` and `DrawingCanvas` call the latest render's callbacks

A rerender or a hot reload no longer leaves the drawing calling stale hooks or options; a new `viewport` refits the page, `pictureSources` follows the prop, and `configureInk` with the same source again is ignored rather than throwing.

### The tools as data for a native toolbar

`drawz::toolbar::tools` in Rust: `TOOLS` with each tool's id, name, default keys, SVG icon, colour role and size meaning, `ColorRole::presets`, `SizeMeaning::range` and `font_size_for`; `COLORS` and `BACKGROUNDS` in `model::palette`, and the parameter ranges in `model::shapes`. All are held to the TypeScript by the parity fixtures.

### Every tool's icon as SVG

`TOOL_GLYPHS` and `toolSvg(tool, color)` in `drawz/toolbar`.

### A toolbar shows and changes the zoom

`ToolbarModel.state.zoom` is the camera's level and whether it is at an end, and `model.zoom('in' | 'out' | 'actual' | 'fit')` changes it. A toolbar in another window sends `{ kind: 'zoom', to }`, run with `applyCommand(controller, command, drawing.camera)`.

### The size control prints the font size of held text

`sizeShown` was a stroke's width for selected text; `sizeMeaning` is now `font` for it, as for the Text tool, and `selectionStyle().fontSize` is the size itself.

### A camera keeps the view it was set to before its surface had a size

The opening view no longer replaces it. `camera: { view: 'fit' }` opens on the whole drawing, as `surface.camera.fit()` does when called that early.

### The number keys can colour the selection, and Escape can return to Select

`keys: { colors: 'selection', escape: 'select' }`. The defaults stay: the keys colour the next mark, and Escape puts the tool down.

### A swatch keeps see-through ink see-through

Picking a toolbar swatch for a held highlighter stroke no longer lays it on opaque (`swatchChange`).

### An arrow's head is the same size at every zoom and when exported

A thin line's head has a least size in page units, not in screen pixels, so it no longer changes against its line with the scale it is painted at.

### A mark as plain paths in Rust

`drawz::render::paths::mark_paths(&shape)` gives the fills and strokes a freehand stroke, a line, an arrow with its heads, a rectangle or an ellipse is painted with, in page units, with no canvas. `drawz_canvas::path` has the path builder and `path_data`.

## drawz@0.6.0

### A pointer is held like a tool: picking up a tool puts it away

### A stroke's points are stored and sent as rounded columns

`StrokeGeometry.points` and `StrokeProvisional.points` are now `StrokePoints`: `{ xy, p?, t? }`, one flat array per channel, rounded to a hundredth of a unit, a thousandth of pressure and a whole millisecond (`toStrokePoints`, `fromStrokePoints`). A drawing's document and its ops are about a quarter of the size, and documents saved with points as objects no longer load.

### Closing a thread's card keeps its pin selected

`Controller.closeThread` and `ThreadsSource.closeThread` close the open card and leave its note held.

### A hint's shortcut takes the hint's colour, whatever the app's `kbd` rule says

### No tool is a hand, the Arrow tool wears a solid head and the Mosaic a square gone to blocks

### An open thread's card sits beside its pin, near the bottom too, and the selection bar stays away while it is open

### The toolbar's colour key keeps the bar's square size

### A word written by hand and read as text is outlined, as typed text is

### A saved drawing is about a quarter smaller

`serializeDocument` writes a `drawz/scene@1` document with one stamp per record, `[counter, place in actors]`, a stamp of its own only for a field changed later, and no shape field that holds its default. `parseDocument` reads it back whole, and `embedDocument` keeps it in an SVG.

### A drawing exports as SVG and opens again from it

`exportSvg` and `renderSvg` (`drawz/web`) write the drawing as paths and text, painted by the ink renderer through the new `Paint` trait (`drawz-canvas`), with the `drawz/scene@1` document kept inside, which `parseDocument` reads back from an SVG as from JSON.

Nothing a mosaic hides is in the file's paths, text or pictures; the kept document holds the whole drawing, and `scene: false` leaves it out.

An SVG dropped or pasted on a surface adds the drawing it keeps (`controller.insertDocument`); any other is read into editable marks, its groups kept as groups (`svgMarks`, `controller.insertMarks`), with a picture of only the paint no mark draws, or lands as one picture with `arrivals.svg: 'picture'`.

### Selection actions and undo, redo and clear act under a tooltip

`SelectionBar.Action` and `DrawingToolbar.History` run a caller's `onClick` beside their own rather than in place of it, so a key wrapped in a tooltip trigger still acts.

### A tap past an open selection bar only closes it

With a selection bar, what the Counter, Stamp, Text, Callout and Image tools place is held without opening its bar, so a run is still a tap each; a press on it opens the bar, and a tap past a selection whose bar is open puts it away and places nothing.

### Text sits plain unless it wears the new Outline effect, which the Text tool starts with

`Finish` gains `'outline'`, an edge in the mark's contrasting colour unless one is chosen; writing with no effect is no longer haloed.

### `DEFAULT_TOOLS` offers the Ruler, behind the Mosaic

### A selection handle drags while a popover of the selection bar is open

`Controller.takesSelectionAt` says whether a press would take hold of the selection, and a press that would, on a handle or the held ink, goes through an open popover of the selection bar rather than only closing it.

### A text box being written in shows one dashed edge, not two

### A click on an open thread's pin closes its card, keeping the pin selected

### drawzee is now drawz

The npm package is `drawz` (`drawz/web`, `drawz/dom`, `drawz/react`, …), the crates are `drawz`, `drawz-canvas`, `drawz-pointer` and `drawz-web`, the registry's items are `drawz-*` under `components/drawz/`, and a saved drawing is a `drawz/scene@1` document. Exported `Drawzee*` names are now `Drawz*`.

### A hold popover opens in place, fading in

It is centred by `translate` until measured, so a popup that transitions its transform no longer slides sideways as it opens, and it says `data-starting-style` and `--transform-origin` as a Base UI popup does.

### The Line tool is a segment between two set-down ends

## drawzee@0.5.0

### A tool bar laid out in groups, stacks and the app's own keys

`ToolBar`'s `tools` is a `ToolLayout` (was `ToolGroups`): groups of tools, arrays of tools stacked behind one key, `'undo'`, `'redo'`, `'clear'` and elements, and `DEFAULT_TOOLS` now offers every tool stacked by kind. A bar can instead be composed of `ToolGroup`, `ToolKey`, `ToolStack`, `StackKey`, `HistoryKey`, `ToolSeparator` and `ToolGroups`, and fed `held` tools (`ToolSource`, `useToolSource`, `useToolStack`) in place of a drawing. `CounterIcon` and `ToolIcon` show the Counter's next number; a hold popover's wrapper says `data-hold-popover`; the toolbar's model hooks render on a server.

### Gradients in the Rust crates

`drawzee::model::gradient` holds the gradient model (`Gradient::from_json`, `stops`, `to_json`), and `drawzee::render::ramp::ramp_for` paints one over a box on a `Canvas2d`, matching `gradientCss`.

### A selection bar the app feeds

`SelectionBar.Root` and `DrawzeeSelectionBar` take `held` (`HeldSelection`: parameters, actions, setters and the selection's place in the viewport) in place of a surface and a provider's model, and every part inside reads `useSelectionSource()`. `ChromeProvider` takes `labels`, which the label hooks now read with no `ToolbarProvider` round them; `usePalette` falls back to `DEFAULT_PALETTE`, and the parameter hooks and `ToolbarLabels.param` take a `ShownParam`. The registry bar steps a closed colour key with the wheel, names text-only options in the app's words, and opens its align submenu on tap at `md`.

### One answer for what a palette's colour and size controls show and change

- `brushControls(tool, style, selection)` says which colour the colour control edits (a mosaic's ground carries its scrim as opacity) and what the size control stands for (`size`, `font`, `eraser` or a mosaic's `strength`, on its own range). `colorChange` and `sizeChange` turn a pick into one write, and `Controller.brush()` and `Controller.applyBrushChange()` read and make them.
- `ToolbarState` gains `sizeMeaning` and `sizeShown`; with a mosaic in hand or held, `ToolbarModel.setSize` sets its strength and `color` includes the scrim. `ColorRole` is now exported from `drawzee`, not `drawzee/toolbar`.

### The ladder panel in the Rust crates

`drawzee::toolbar::ladder` holds `ladder_window`, `peek_strength`, `PEEK_DEPTH` and `rung_icon`, held to `toolbar/ladder.ts` by a shared parity fixture (`toolbar/parity.fixtures.json`).

### Gradients and a gradient picker

`drawzee` exports a gradient model (`Gradient`, `gradientCss`, `addStop`, `moveStop`, `settleStop`, `normalizeGradient`, …), `ChromeProvider` takes `keptGradients` (read with `useKeptGradients`), and the registry's `drawzee-gradient-picker` item adds `GradientButton`, `AngleDial` and `PositionDial`.

### `LogFollower` keeps a drawing in step with an op log

`LogFollower` applies pushed and pulled `DrawSyncEnvelope`s to a controller and heals holes through a `pull` hook that answers at once, with a promise, or by a later `deliver`.

### Size and colour keys for the tool bar

`SizeKey` (drawzee-slider-button) and `ColorKey` (drawzee-color-picker) are the size and colour of the next mark or the selection as keys for a `ToolBar` layout, named for what they stand for (`ChromeWords`' `sizeLabel`, `sizeDetail`, `colorLabel`). `ToolSource` carries the brush (`controls`, `style`, `brush`), `ToolbarModel.applyBrush` makes a pick as it is, and `brushPresets` and `brushDefaults` say what each offers and reverts to; a marker's swatches are now its thin inks. `SIZE_ICONS` joins the icons.

### A ladder panel over a ladder you follow

`drawzee-ladder` exports `LadderPanel`, which draws a ladder handed to it, and `DrawzeeLadder` takes `options` (such as `rungs`) for the ladder it follows.

### Panel rows in drawzee-controls

`drawzee-controls` adds `TextRow`, `SelectRow`, `SegmentRow` and a fuller `SegmentedControl` (`wrap`, `stretch`, `alias`, removable options, `segmentClass`); `ValueSlider` takes `onReset`, rows wear the chrome's layer props, `OptionGlyph` takes the app's `label`, `ChromeWords` has `forgetOption`, and `drawzee-toolbar` exports `popupClass` and `menuItemClass`.

### A slider behind one button

The registry gains `drawzee-slider-button`: `SliderButton` wears a number's icon and value and opens a slider in a hold popover (a hold slides straight onto it, the wheel steps it), with `sizeSliderTrack` and `opacitySliderTrack`. The registry's `Hint` takes a `detail` line.

### `viewport_for_source` in Rust

The `drawzee` crate's `render::viewport` gains `viewport_for_source`, `SourceView`, `SourceKind` and `WINDOW_CANVAS_WIDTH`, the TypeScript `viewportForSource` with a window's fixed sheet.

### A tool bar that lays out nothing of its own

`ToolBar`'s `flat` makes the bar and its groups `display: contents`, so its keys and separators are laid out by the element it is in, as a grid folding them into rows; `ToolBarKeys` takes `flat` too.

### The map and zoom menu over any view

- `DrawzeeMinimap` and `DrawzeeViewMenu` take a `map` (`useSurfaceMap(surface)` for a drawzee canvas, or a page's own pan and zoom) in place of `surface`. The map takes an `underlay` drawn under the ink (the picture a page draws over), a `region` it shows, a `crop` it outlines and a `label`; the menu opens on a `target`'s right-click, asks `opens` which ones are its, and offers Zoom to crop for a `crop`. Both take `words` for a page with no `ToolbarProvider`, and a press on the map no longer reaches the canvas under it.
- `ViewControls` and `ViewMap` (`drawzee/react/toolbar`) replace `SurfaceMap`, whose `frame` is now `size`. `paintMap` takes any `{ images }` cache, and `useChromeWords` answers the default words outside a provider. `ChromeWords` gains `zoomToCrop`.

### Colour pickers without a drawing

- `ChromeProvider` (`drawzee/react/toolbar`) gives every part under it the app's words, eyedropper, kept colours, clipboard and layer attributes, with or without a drawing; a `ToolbarProvider` inside takes what it does not set from it, and a part with no provider gets the page's defaults.
- The registry's `ColorWheelButton` takes `onReset`, `showOpacity`, `wheelWhileClosed`, `diameter` and `portal`, and its button wears the chrome's layer attributes. `drawzee-color-picker` exports `CHEQUER` and `chequerUnder(image)` beside `overChequer`.

## drawzee@0.4.0

### A hold popover for any toolbar, and a toolbar in another window

- `HoldPopover` takes `slide`, `armOnLeaveTrigger`, `onOpen`, `openSignal`, `pressed`, `triggerProps` and `portal={false}` (laid beside the trigger), keeps a multi-panel popover's `POPOVER_SPINE_ATTR` panel level with the trigger, stays open when `onPick` answers `false`, and marks its wrapper `data-open`. `hitData`'s `sliding` passes over items marked `SLIDE_SKIP_ATTR`, and `holdSelection` is exported. It no longer lays its popover out: style it by its `data-side`, as the registry's items now do.
- `drawzee/toolbar`: `ToolbarCommand` and `applyCommand(controller, command)` run a toolbar's asks sent from another window; `shownParams` is the selection's parameters as they cross; `selectionBarAt` places a bar fixed in the viewport.

## drawzee@0.3.0

### Helpers an app was writing itself

- `drawzee/react/toolbar`: `pickColorInZone`, `scrollPick`, `stepPresetTone` and `hueAt` read a colour picker laid out in pick zones.
- `drawzee/edges`: `areaTargets(field, areas)` is what a crop snaps to, the picture's lines and the edges of the areas on offer.
- `drawzee/dom`: `embedPicture`'s `keep` stores the whole file the app's way and puts only a preview in the op; `grabScreenPicture`'s `failed` tells a failed capture from one the user turned down.
- `drawzee`: `viewportForSource` takes a drawing's own `logicalWidth`, and `builtinPointerAtRest(kind)` gives a built-in pointer's resting box and the room its marks keep.

## drawzee@0.2.0

### The package ships built, with the ink module inlined: no plugin, no Rust

`drawzee` now publishes compiled JavaScript and types, and `drawzee/web` loads its wasm from a copy inlined in the package, so it works in any bundler with no setup. `configureInk({ wasm })` loads it as a file instead (`drawzee/drawzee_web_bg.wasm`), and `configureInk({ bindings, wasm })` loads an app's own build over the `drawzee-web` crate, which must match the package's release. `drawzee/vite` is gone.

## drawzee@0.1.2

### `drawzee/vite` loads from an installed package

The Vite plugin ships as JavaScript (`web/vite.mjs`, typed by `web/vite.d.mts`): Node strips no types under `node_modules`, so a Vite config importing the TypeScript plugin failed to load.

## drawzee@0.1.1

### `drawzee/vite` type-checks in an app

The package ships `scripts/build.d.mts`, the types of the build script `web/vite.ts` imports, so an app's type check no longer fails on it.

## drawzee@0.1.0

### First release

The npm package `drawzee` and the crates `drawzee-canvas`, `drawzee`, `drawzee-pointer` and `drawzee-web`, published together at one version.
