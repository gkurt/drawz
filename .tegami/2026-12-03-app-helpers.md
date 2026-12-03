---
packages:
  drawzee: minor
---

### Helpers an app was writing itself

- `drawzee/react/toolbar`: `pickColorInZone`, `scrollPick`, `stepPresetTone` and `hueAt` read a colour picker laid out in pick zones.
- `drawzee/edges`: `areaTargets(field, areas)` is what a crop snaps to, the picture's lines and the edges of the areas on offer.
- `drawzee/dom`: `embedPicture`'s `keep` stores the whole file the app's way and puts only a preview in the op; `grabScreenPicture`'s `failed` tells a failed capture from one the user turned down.
- `drawzee`: `viewportForSource` takes a drawing's own `logicalWidth`, and `builtinPointerAtRest(kind)` gives a built-in pointer's resting box and the room its marks keep.
