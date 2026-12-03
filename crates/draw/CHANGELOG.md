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
