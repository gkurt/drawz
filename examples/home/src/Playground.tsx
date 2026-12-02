// Every tool over a picture the page can see through: backdrop, text runs, source pixels.
import { exportAnnotations, parseDocument } from 'drawzee';
import { useDrawing } from 'drawzee/react';
import { Braces, FileOutput, FolderOpen, Save } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ToolGroups } from '@/components/drawzee/drawzee-toolbar';
import { Board, IconButton } from './controls.tsx';
import { SCREEN, Screen } from './screen.ts';
import { setActive, touched } from './shared.ts';

const TOOLS: ToolGroups = [
  ['select', 'none'],
  ['pen', 'brush', 'highlighter'],
  ['line', 'arrow', 'rect', 'ellipse'],
  ['text', 'callout', 'counter', 'stamp', 'image'],
  ['mosaic', 'spotlight', 'magnifier', 'ruler'],
  ['eraser', 'deleter'],
];

export function Playground() {
  const [screen] = useState(() => new Screen());
  const [picture] = useState(() => screen.canvas.toDataURL());
  const drawing = useDrawing({
    author: 'you',
    emitOps: () => {},
    selectionBar: true,
    readTextRun: (from, to) => Promise.resolve(screen.readTextRun(from, to)),
    sourcePixels: () => screen.sourcePixels(),
  });
  const [output, setOutput] = useState<{ title: string; text: string } | null>(null);
  const file = useRef<HTMLInputElement | null>(null);

  // The keys go here until another drawing is pressed in; the pen starts out.
  useEffect(() => {
    setActive(drawing);
    drawing.controller.setTool('pen');
    touched(drawing);
  }, [drawing]);

  const show = (title: string, value: unknown) => setOutput({ title, text: JSON.stringify(value, null, 2) });
  const load = async (picked: File | undefined) => {
    if (!picked) return;
    try {
      drawing.controller.loadDocument(parseDocument(await picked.text()));
    } catch (err) {
      setOutput({ title: 'SceneFormatError', text: String(err) });
    }
  };

  return (
    <div className="frame">
      <Board
        drawing={drawing}
        tools={TOOLS}
        backdrop={screen}
        style={{ aspectRatio: `${SCREEN.w} / ${SCREEN.h}` }}
        extra={
          <>
            <IconButton
              icon={Save}
              tip="toDocument() → .json"
              onClick={() => download(JSON.stringify(drawing.controller.toDocument({ savedAt: new Date().toISOString() }), null, 2))}
            />
            <IconButton icon={FolderOpen} tip="loadDocument()" onClick={() => file.current?.click()} />
            <IconButton icon={Braces} tip="drawzee/scene@1" onClick={() => show('toDocument()', drawing.controller.toDocument())} />
            <IconButton
              icon={FileOutput}
              tip="exportAnnotations()"
              onClick={() => show('exportAnnotations(scene)', exportAnnotations(drawing.controller.scene))}
            />
            <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => void load(e.target.files?.[0])} />
          </>
        }
      >
        <img src={picture} alt="" draggable={false} />
      </Board>
      {output && (
        <div className="output">
          <div className="output-head">
            <code>{output.title}</code>
            <button type="button" className="mini" onClick={() => setOutput(null)}>
              close
            </button>
          </div>
          <pre>{output.text}</pre>
        </div>
      )}
    </div>
  );
}

function download(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'drawing.drawzee.json';
  a.click();
  URL.revokeObjectURL(url);
}
