---
packages:
  drawzee: minor
---

### The map and zoom menu over any view

- `DrawzeeMinimap` and `DrawzeeViewMenu` take a `map` (`useSurfaceMap(surface)` for a drawzee canvas, or a page's own pan and zoom) in place of `surface`. The map takes an `underlay` drawn under the ink (the picture a page draws over), a `region` it shows, a `crop` it outlines and a `label`; the menu opens on a `target`'s right-click, asks `opens` which ones are its, and offers Zoom to crop for a `crop`. Both take `words` for a page with no `ToolbarProvider`, and a press on the map no longer reaches the canvas under it.
- `ViewControls` and `ViewMap` (`drawzee/react/toolbar`) replace `SurfaceMap`, whose `frame` is now `size`. `paintMap` takes any `{ images }` cache, and `useChromeWords` answers the default words outside a provider. `ChromeWords` gains `zoomToCrop`.
