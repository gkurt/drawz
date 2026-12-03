---
packages:
  drawzee: patch
---

### `drawzee/vite` loads from an installed package

The Vite plugin ships as JavaScript (`web/vite.mjs`, typed by `web/vite.d.mts`): Node strips no types under `node_modules`, so a Vite config importing the TypeScript plugin failed to load.
