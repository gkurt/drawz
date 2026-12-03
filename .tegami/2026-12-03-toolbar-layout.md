---
packages:
  drawzee: minor
---

### A tool bar laid out in groups, stacks and the app's own keys

`ToolBar`'s `tools` is a `ToolLayout` (was `ToolGroups`): groups of tools, arrays of tools stacked behind one key, `'undo'`, `'redo'`, `'clear'` and elements, and `DEFAULT_TOOLS` now offers every tool stacked by kind. A bar can instead be composed of `ToolGroup`, `ToolKey`, `ToolStack`, `StackKey`, `HistoryKey`, `ToolSeparator` and `ToolGroups`, and fed `held` tools (`ToolSource`, `useToolSource`, `useToolStack`) in place of a drawing. `CounterIcon` and `ToolIcon` show the Counter's next number; a hold popover's wrapper says `data-hold-popover`; the toolbar's model hooks render on a server.
