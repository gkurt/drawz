import type { ToolId } from 'drawzee';
import { DrawingCanvas, useDrawing, useDrawingState } from 'drawzee/react';
// The same drawing in React: the toolbar re-renders only when the tool it reads changes.
import { createRoot } from 'react-dom/client';
import 'drawzee/fonts.css';

const TOOLS: ToolId[] = ['select', 'pen', 'arrow', 'rect', 'text', 'eraser'];

function App() {
  const drawing = useDrawing({ author: 'example', emitOps: () => {} });
  const tool = useDrawingState(drawing, (c) => c.getTool());
  return (
    <>
      <nav>
        {TOOLS.map((t) => (
          <button key={t} type="button" aria-pressed={tool === t} onClick={() => drawing.controller.setTool(t)}>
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
