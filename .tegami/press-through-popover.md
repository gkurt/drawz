---
packages:
  drawzee: patch
---

### A selection handle drags while a popover of the selection bar is open

`Controller.takesSelectionAt` says whether a press would take hold of the selection, and a press that would, on a handle or the held ink, goes through an open popover of the selection bar rather than only closing it.
