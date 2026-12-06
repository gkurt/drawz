---
packages:
  drawzee: patch
---

### Selection actions and undo, redo and clear act under a tooltip

`SelectionBar.Action` and `DrawingToolbar.History` run a caller's `onClick` beside their own rather than in place of it, so a key wrapped in a tooltip trigger still acts.
