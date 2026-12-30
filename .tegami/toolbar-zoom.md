---
packages:
  drawz: minor
---

### A toolbar shows and changes the zoom

`ToolbarModel.state.zoom` is the camera's level and whether it is at an end, and `model.zoom('in' | 'out' | 'actual' | 'fit')` changes it. A toolbar in another window sends `{ kind: 'zoom', to }`, run with `applyCommand(controller, command, drawing.camera)`.

### The size control prints the font size of held text

`sizeShown` was a stroke's width for selected text; `sizeMeaning` is now `font` for it, as for the Text tool, and `selectionStyle().fontSize` is the size itself.
