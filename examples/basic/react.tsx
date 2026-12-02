import type { ToolId } from 'drawzee';
import { DrawingCanvas, useDrawing, useDrawingState } from 'drawzee/react';
// The same drawing in React: the toolbar re-renders only when the tool it reads changes.
import { useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import 'drawzee/fonts.css';

const TOOLS: ToolId[] = ['select', 'pen', 'arrow', 'rect', 'text', 'eraser'];

function App() {
  const drawing = useDrawing({ author: 'example', emitOps: () => {} });
  const tool = useDrawingState(drawing, (c) => c.getTool());
  // A drawing announces the tools its shortcuts pick, not one the page sets itself, so a
  // click renders the bar again to read it back.
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  return (
    <>
      <nav>
        {TOOLS.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={tool === t}
            onClick={() => {
              drawing.controller.setTool(t);
              rerender();
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      <main>
        <DrawingCanvas drawing={drawing} />
      </main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
