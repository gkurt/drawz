---
packages:
  drawz: minor
---

### The tools as data for a native toolbar

`drawz::toolbar::tools` in Rust: `TOOLS` with each tool's id, name, default keys, SVG icon, colour role and size meaning, `ColorRole::presets`, `SizeMeaning::range` and `font_size_for`; `COLORS` and `BACKGROUNDS` in `model::palette`, and the parameter ranges in `model::shapes`. All are held to the TypeScript by the parity fixtures.

### Every tool's icon as SVG

`TOOL_GLYPHS` and `toolSvg(tool, color)` in `drawz/toolbar`.
