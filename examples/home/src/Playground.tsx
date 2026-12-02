// The hero: every tool over a picture, with a selection bar, a parameter inspector, and the
// drawing saved, loaded and exported.
import { exportAnnotations, parseDocument, type ToolId } from 'drawzee';
import { DrawingCanvas, useDrawing } from 'drawzee/react';
import { useEffect, useState } from 'react';
import { History, Selection, Style, Tools } from './controls.tsx';
import { SCREEN, Screen } from './screen.ts';
import { claimKeys, keysOf, setActive, touched } from './shared.ts';

const GROUPS: [string, ToolId[]][] = [
  ['Hold', ['select', 'none']],
  ['Ink', ['pen', 'brush', 'highlighter']],
  ['Shapes', ['line', 'arrow', 'rect', 'ellipse']],
  ['Notes', ['text', 'callout', 'counter', 'stamp', 'image']],
  ['Cover', ['mosaic', 'spotlight', 'magnifier']],
  ['Measure', ['ruler']],
  ['Remove', ['eraser', 'deleter']],
];

export function Playground() {
  const [screen] = useState(() => new Screen());
  const [picture] = useState(() => screen.canvas.toDataURL());
  const drawing = useDrawing({
    author: 'you',
    emitOps: () => {},
    readTextRun: (from, to) => Promise.resolve(screen.readTextRun(from, to)),
    sourcePixels: () => screen.sourcePixels(),
  });
  const [output, setOutput] = useState<{ title: string; text: string } | null>(null);

  // The playground is the drawing the keys go to until another is pressed in, and starts with the pen out.
  useEffect(() => {
    setActive(drawing);
    drawing.controller.setTool('pen');
    touched(drawing);
  }, [drawing]);

  const save = () => {
    const doc = drawing.controller.toDocument({ savedAt: new Date().toISOString() });
    download('drawing.drawzee.json', JSON.stringify(doc, null, 2));
  };
  const load = async (file: File | undefined) => {
    if (!file) return;
    try {
      drawing.controller.loadDocument(parseDocument(await file.text()));
    } catch (err) {
      setOutput({ title: 'That file is not a drawing', text: String(err) });
    }
  };
  const show = (title: string, value: unknown) => setOutput({ title, text: JSON.stringify(value, null, 2) });

  return (
    <div className="playground">
      <div className="bar">
        <Tools drawing={drawing} groups={GROUPS} />
      </div>
      <div className="bar secondary">
        <Style drawing={drawing} />
        <History drawing={drawing} />
        <div className="file">
          <button type="button" onClick={save}>
            Save
          </button>
          <label className="button">
            Open…
            <input type="file" accept=".json,application/json" hidden onChange={(e) => void load(e.target.files?.[0])} />
          </label>
          <button type="button" onClick={() => show('drawzee/scene@1', drawing.controller.toDocument())}>
            Document
          </button>
          <button type="button" onClick={() => show('exportAnnotations(scene)', exportAnnotations(drawing.controller.scene))}>
            Export
          </button>
        </div>
      </div>
      <div className="stage" style={{ aspectRatio: `${SCREEN.w} / ${SCREEN.h}` }}>
        <img src={picture} alt="A made-up retail dashboard to draw over" draggable={false} />
        <DrawingCanvas drawing={drawing} keys={keysOf(drawing)} mosaic={screen} pointer={{ down: claimKeys(drawing) }} />
      </div>
      <div className="bar inspector">
        <Selection drawing={drawing} />
      </div>
      {output && (
        <div className="output">
          <div className="output-head">
            <strong>{output.title}</strong>
            <button type="button" onClick={() => setOutput(null)}>
              Close
            </button>
          </div>
          <pre>{output.text}</pre>
        </div>
      )}
    </div>
  );
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
