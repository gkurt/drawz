---
packages:
  drawz: minor
---

### `DEFAULT_TOOLS` is in `drawz/toolbar`

It moved out of the registry's `drawz-toolbar` item, so a bar of any kind lays out the same tools; import it from `drawz/toolbar`. `wornTool` is the tool a stack's key wears. Both are in Rust as `drawz::toolbar::layout`.
