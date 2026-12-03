---
packages:
  drawzee: minor
---

### A hold popover for any toolbar, and a toolbar in another window

- `HoldPopover` takes `slide`, `armOnLeaveTrigger`, `onOpen`, `openSignal`, `pressed`, `triggerProps` and `portal={false}` (laid beside the trigger), keeps a multi-panel popover's `POPOVER_SPINE_ATTR` panel level with the trigger, stays open when `onPick` answers `false`, and marks its wrapper `data-open`. `hitData`'s `sliding` passes over items marked `SLIDE_SKIP_ATTR`, and `holdSelection` is exported. It no longer lays its popover out: style it by its `data-side`, as the registry's items now do.
- `drawzee/toolbar`: `ToolbarCommand` and `applyCommand(controller, command)` run a toolbar's asks sent from another window; `shownParams` is the selection's parameters as they cross; `selectionBarAt` places a bar fixed in the viewport.
