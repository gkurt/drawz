---
packages:
  drawzee: minor
---

### A saved drawing is about a quarter smaller

`serializeDocument` writes a `drawzee/scene@1` document with one stamp per record, `[counter, place in actors]`, a stamp of its own only for a field changed later, and no shape field that holds its default. `parseDocument` reads it back whole, and `embedDocument` keeps it in an SVG.
