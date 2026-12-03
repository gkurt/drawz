// A tool bar fed tools the app holds itself: the bar drawn in a window other than the
// drawing's reads them as it would a drawing's model, and a stack wears the right tool.
import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import { renderToString } from 'react-dom/server';
import { brushControls, DEFAULT_STYLE, type ToolId } from '#src/index.ts';
import { DrawingToolbar, type ToolSource, useToolStack } from './toolbar.tsx';

function held(over: Partial<ToolSource> = {}): ToolSource {
  return {
    tool: 'pen',
    pointer: null,
    nextCounter: 1,
    canUndo: false,
    canRedo: true,
    empty: false,
    controls: brushControls('pen', DEFAULT_STYLE, null),
    style: DEFAULT_STYLE,
    setTool: () => {},
    history: () => {},
    brush: () => {},
    ...over,
  };
}

/** Whether the tool's key reads as pressed. */
function pressed(source: ToolSource, tool: ToolId): boolean {
  const html = renderToString(
    <DrawingToolbar.Root held={source}>
      <DrawingToolbar.Tool tool={tool} />
    </DrawingToolbar.Root>,
  );
  return /aria-pressed="true"/.test(html);
}

function Worn({ tools }: { tools: readonly ToolId[] }) {
  const { worn, inHand } = useToolStack(tools);
  return <pre data-worn={worn} data-in-hand={String(inHand)} />;
}

function stack(source: ToolSource, tools: readonly ToolId[]): { worn: string; inHand: boolean } {
  const html = renderToString(
    <DrawingToolbar.Root held={source}>
      <Worn tools={tools} />
    </DrawingToolbar.Root>,
  );
  return { worn: /data-worn="([^"]*)"/.exec(html)?.[1] ?? '', inHand: /data-in-hand="true"/.test(html) };
}

describe('a tool bar given held tools', () => {
  it('presses the tool in hand, and none while a pointer is out', () => {
    assert.equal(pressed(held(), 'pen'), true);
    assert.equal(pressed(held(), 'rect'), false);
    assert.equal(pressed(held({ pointer: 'laser' }), 'pen'), false);
  });

  it('leaves a history button with nothing to do disabled', () => {
    const html = renderToString(
      <DrawingToolbar.Root held={held()}>
        <DrawingToolbar.History action="undo" />
        <DrawingToolbar.History action="redo" />
      </DrawingToolbar.Root>,
    );
    assert.match(html, /aria-disabled="true"[^>]*data-action="undo"/);
    assert.match(html, /aria-disabled="false"[^>]*data-action="redo"/);
  });
});

describe('a stack of tools', () => {
  it('wears the tool in hand when it is one of them', () => {
    assert.deepEqual(stack(held({ tool: 'highlighter' }), ['brush', 'pen', 'highlighter']), { worn: 'highlighter', inHand: true });
  });

  it('wears its first while none of it is in hand', () => {
    assert.deepEqual(stack(held({ tool: 'rect' }), ['brush', 'pen', 'highlighter']), { worn: 'brush', inHand: false });
  });

  it('is not in hand while a pointer is out', () => {
    assert.equal(stack(held({ pointer: 'laser' }), ['brush', 'pen']).inHand, false);
  });
});
