---
packages:
  drawz: patch
---

### `useDrawing` and `DrawingCanvas` call the latest render's callbacks

A rerender or a hot reload no longer leaves the drawing calling stale hooks or options; a new `viewport` refits the page, `pictureSources` follows the prop, and `configureInk` with the same source again is ignored rather than throwing.
