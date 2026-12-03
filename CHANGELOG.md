## drawzee@0.1.2

### `drawzee/vite` loads from an installed package

The Vite plugin ships as JavaScript (`web/vite.mjs`, typed by `web/vite.d.mts`): Node strips no types under `node_modules`, so a Vite config importing the TypeScript plugin failed to load.

## drawzee@0.1.1

### `drawzee/vite` type-checks in an app

The package ships `scripts/build.d.mts`, the types of the build script `web/vite.ts` imports, so an app's type check no longer fails on it.

## drawzee@0.1.0

### First release

The npm package `drawzee` and the crates `drawzee-canvas`, `drawzee`, `drawzee-pointer` and `drawzee-web`, published together at one version.
