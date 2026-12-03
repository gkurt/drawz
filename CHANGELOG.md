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
