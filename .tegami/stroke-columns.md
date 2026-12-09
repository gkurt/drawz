---
packages:
  drawzee: minor
---

### A stroke's points are stored and sent as rounded columns

`StrokeGeometry.points` and `StrokeProvisional.points` are now `StrokePoints`: `{ xy, p?, t? }`, one flat array per channel, rounded to a hundredth of a unit, a thousandth of pressure and a whole millisecond (`toStrokePoints`, `fromStrokePoints`). A drawing's document and its ops are about a quarter of the size, and documents saved with points as objects no longer load.
