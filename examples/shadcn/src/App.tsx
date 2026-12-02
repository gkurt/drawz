import { snapshotBackdrop } from 'drawzee/backdrop';
import type { Surface } from 'drawzee/dom';
import { DrawingCanvas, useDrawing } from 'drawzee/react';
import { ToolbarProvider } from 'drawzee/react/toolbar';
import { Moon, Sun } from 'lucide-react';
import { domToCanvas } from 'modern-screenshot';
import { useEffect, useMemo, useState } from 'react';
import { DrawzeeSelectionBar } from '@/components/drawzee/drawzee-selection-bar';
import { StyleBar, ToolBar } from '@/components/drawzee/drawzee-toolbar';

// The bars float over the stage; the selection's bar keeps clear of them.
const INSET = { top: 64, bottom: 64 };

/** Part of the page under the drawing, for a mosaic to hide and a lens to enlarge. Its clock
 *  ticks, and the mosaic over it follows. */
function Receipt() {
  const [now, setNow] = useState(() => new Date());
  // The clock is an outside system: time passing.
  useEffect(function tick() {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="bg-background text-foreground w-80 rounded-xl border p-5 shadow-sm">
      <p className="text-muted-foreground text-xs">Order #1042 · {now.toLocaleTimeString()}</p>
      <p className="mt-2 text-2xl font-semibold">$129.00</p>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Card</dt>
        <dd>4242 4242 4242 4242</dd>
        <dt className="text-muted-foreground">Email</dt>
        <dd>ada@example.com</dd>
      </dl>
    </div>
  );
}

export function App() {
  const drawing = useDrawing({ author: 'you', emitOps: () => {}, selectionBar: true });
  const [surface, setSurface] = useState<Surface | null>(null);
  const [dark, setDark] = useState(false);
  const [page, setPage] = useState<HTMLDivElement | null>(null);
  // The page under the drawing, as modern-screenshot pictures it.
  const backdrop = useMemo(
    () => (page ? snapshotBackdrop(page, (el, filter) => domToCanvas(el, { filter, scale: devicePixelRatio })) : undefined),
    [page],
  );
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
            <div ref={setPage} className="absolute inset-0 flex items-center justify-center">
              <Receipt />
            </div>
            <DrawingCanvas drawing={drawing} onSurface={setSurface} backdrop={backdrop} />
            <ToolBar className="absolute top-3 left-1/2 z-10 -translate-x-1/2" />
            <StyleBar className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2" />
            <DrawzeeSelectionBar surface={surface} inset={INSET} />
          </div>
        </ToolbarProvider>
      </main>
    </div>
  );
}
