---
packages:
  drawz: minor
---

### The Rust crate without Skia

`drawz` paints behind a `render` feature, on by default. With `default-features = false`, `drawz::model`, `drawz::sync`, `drawz::pointer` and `drawz::toolbar` build with no Skia and no C++ toolchain; `drawz::render` and `drawz::export` need the feature.
