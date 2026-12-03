---
packages:
  drawzee: minor
---

### Colour pickers without a drawing

- `ChromeProvider` (`drawzee/react/toolbar`) gives every part under it the app's words, eyedropper, kept colours, clipboard and layer attributes, with or without a drawing; a `ToolbarProvider` inside takes what it does not set from it, and a part with no provider gets the page's defaults.
- The registry's `ColorWheelButton` takes `onReset`, `showOpacity`, `wheelWhileClosed`, `diameter` and `portal`, and its button wears the chrome's layer attributes. `drawzee-color-picker` exports `CHEQUER` and `chequerUnder(image)` beside `overChequer`.
