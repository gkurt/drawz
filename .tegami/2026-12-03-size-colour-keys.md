---
packages:
  drawzee: minor
---

### Size and colour keys for the tool bar

`SizeKey` (drawzee-slider-button) and `ColorKey` (drawzee-color-picker) are the size and colour of the next mark or the selection as keys for a `ToolBar` layout, named for what they stand for (`ChromeWords`' `sizeLabel`, `sizeDetail`, `colorLabel`). `ToolSource` carries the brush (`controls`, `style`, `brush`), `ToolbarModel.applyBrush` makes a pick as it is, and `brushPresets` and `brushDefaults` say what each offers and reverts to; a marker's swatches are now its thin inks. `SIZE_ICONS` joins the icons.
