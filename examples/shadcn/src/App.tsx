import type { Surface } from 'drawzee/dom';
import { DrawingCanvas, useDrawing } from 'drawzee/react';
import { ToolbarProvider } from 'drawzee/react/toolbar';
import { Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { DrawzeeSelectionBar } from '@/components/drawzee/drawzee-selection-bar';
import { StyleBar, ToolBar } from '@/components/drawzee/drawzee-toolbar';

// The bars float over the stage; the selection's bar keeps clear of them.
const INSET = { top: 64, bottom: 64 };

export function App() {
  const drawing = useDrawing({ author: 'you', emitOps: () => {}, selectionBar: true });
  const [surface, setSurface] = useState<Surface | null>(null);
  const [dark, setDark] = useState(false);
  return (
    <div className={dark ? 'dark' : undefined}>
      <main className="bg-muted text-foreground flex h-dvh flex-col gap-3 p-4">
        <header className="flex items-center justify-between">
          <h1 className="text-sm font-medium">
            drawzee <span className="text-muted-foreground">· shadcn registry</span>
          </h1>
          <button
            type="button"
            aria-label={dark ? 'Light theme' : 'Dark theme'}
            onClick={() => setDark(!dark)}
            className="hover:bg-accent inline-flex size-8 items-center justify-center rounded-md [&_svg]:size-4"
          >
            {dark ? <Sun /> : <Moon />}
          </button>
        </header>
        <ToolbarProvider drawing={drawing}>
          <div className="bg-background relative min-h-0 flex-1 overflow-hidden rounded-xl border bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[20px_20px]">
            <DrawingCanvas drawing={drawing} onSurface={setSurface} />
            <ToolBar className="absolute top-3 left-1/2 z-10 -translate-x-1/2" />
            <StyleBar className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2" />
            <DrawzeeSelectionBar surface={surface} inset={INSET} />
          </div>
        </ToolbarProvider>
      </main>
    </div>
  );
}
