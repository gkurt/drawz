---
packages:
  drawz: minor
---

### The Highlighter's ink can be multiplied with what is under it

`controller.setStyle({ blend: 'multiply' })` keeps writing under a marker as dark as it was: over ink, the ground and the surface's `backdrop`, in an exported picture, and in an SVG as `mix-blend-mode`. Laid over stays the default. In Rust it is `Style::blend`, and `MarkPath::multiply` for a surface drawing the paths itself.
