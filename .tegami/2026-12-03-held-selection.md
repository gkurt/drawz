---
packages:
  drawzee: minor
---

### A selection bar the app feeds

`SelectionBar.Root` and `DrawzeeSelectionBar` take `held` (`HeldSelection`: parameters, actions, setters and the selection's place in the viewport) in place of a surface and a provider's model, and every part inside reads `useSelectionSource()`. `ChromeProvider` takes `labels`, which the label hooks now read with no `ToolbarProvider` round them; `usePalette` falls back to `DEFAULT_PALETTE`, and the parameter hooks and `ToolbarLabels.param` take a `ShownParam`. The registry bar steps a closed colour key with the wheel, names text-only options in the app's words, and opens its align submenu on tap at `md`.
