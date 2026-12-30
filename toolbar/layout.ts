import type { ToolId } from '#src/index.ts';

/**
 * Which tools a bar shows, in what order, and which stand behind one key. A toolbar drawn
 * natively lays out the same (`crates/draw/src/toolbar/layout.rs`).
 */

/** Every tool, in groups with a separator between each two, the kinds of one thing stacked
 *  behind one key: a stack wears the first until another of it is picked. */
export const DEFAULT_TOOLS: readonly (readonly (ToolId | readonly ToolId[])[])[] = [
  [
    'none',
    'select',
    ['brush', 'pen', 'highlighter'],
    ['arrow', 'line'],
    // The Callout and the Stamp each stand behind the tool they are a kind of.
    ['ellipse', 'rect'],
    // What acts on the picture under it rather than drawing on it.
    ['mosaic', 'spotlight', 'magnifier', 'ruler'],
    ['text', 'callout'],
    'image',
    ['counter', 'stamp'],
    'comment',
    // The Eraser takes ink away in part, the Deleter whole.
    ['eraser', 'deleter'],
  ],
];

/** The tool a stack's key wears: the one in hand if it is one of the stack, else the `last` of
 *  the stack in hand, else its first. `undefined` for an empty stack only. */
export function wornTool(stack: readonly ToolId[], inHand: ToolId | null, last: ToolId | null): ToolId | undefined {
  if (inHand !== null && stack.includes(inHand)) return inHand;
  if (last !== null && stack.includes(last)) return last;
  return stack[0];
}
