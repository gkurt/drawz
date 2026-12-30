---
packages:
  drawz: minor
---

### Crop, turn, flip and resize the picture under a drawing, in the drawing's own undo history

`PictureEditor` in `drawz/web`: `crop` keeps the marks editable, `rotate`, `flip` and `resize` make them part of the picture, and Undo gives them back. `paint` and `backdrop` show the picture under a surface, `render` is the whole at its own size, and `stages` lists the steps with the ink laid before each.

### `controller.bakeInk(edit, place?)` and `controller.settle()`

The first takes every mark away as one action with an edit of the app's; the second submits an open text box, drops a gesture and lets go of the selection.

### `camera: { extent }` says what a camera fits
