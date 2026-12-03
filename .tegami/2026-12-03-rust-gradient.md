---
packages:
  drawzee: minor
---

### Gradients in the Rust crates

`drawzee::model::gradient` holds the gradient model (`Gradient::from_json`, `stops`, `to_json`), and `drawzee::render::ramp::ramp_for` paints one over a box on a `Canvas2d`, matching `gradientCss`.
