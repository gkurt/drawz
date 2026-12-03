---
packages:
  drawzee: minor
---

### One answer for what a palette's colour and size controls show and change

- `brushControls(tool, style, selection)` says which colour the colour control edits (a mosaic's ground carries its scrim as opacity) and what the size control stands for (`size`, `font`, `eraser` or a mosaic's `strength`, on its own range). `colorChange` and `sizeChange` turn a pick into one write, and `Controller.brush()` and `Controller.applyBrushChange()` read and make them.
- `ToolbarState` gains `sizeMeaning` and `sizeShown`; with a mosaic in hand or held, `ToolbarModel.setSize` sets its strength and `color` includes the scrim. `ColorRole` is now exported from `drawzee`, not `drawzee/toolbar`.
