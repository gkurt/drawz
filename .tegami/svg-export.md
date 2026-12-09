---
packages:
  drawzee: minor
---

### A drawing exports as SVG and opens again from it

`exportSvg` and `renderSvg` (`drawzee/web`) write the drawing as paths and text, painted by the ink renderer through the new `Paint` trait (`drawzee-canvas`), with the `drawzee/scene@1` document kept inside, which `parseDocument` reads back from an SVG as from JSON.

Nothing a mosaic hides is in the file's paths, text or pictures; the kept document holds the whole drawing, and `scene: false` leaves it out.
