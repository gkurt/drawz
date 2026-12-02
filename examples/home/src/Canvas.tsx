// A blank canvas: a ground of its own, edgeless, with a sheet standing in it, and a camera.
import type { Surface } from 'drawzee/dom';
import { useDrawing } from 'drawzee/react';
import { Maximize, Scan } from 'lucide-react';
import { useState } from 'react';
import { CanvasPicker } from '@/components/drawzee/drawzee-canvas';
import type { ToolGroups } from '@/components/drawzee/drawzee-toolbar';
import { Board, IconButton } from './controls.tsx';

const TOOLS: ToolGroups = [['select'], ['pen', 'highlighter'], ['arrow', 'rect', 'ellipse'], ['text', 'image'], ['mosaic'], ['eraser']];

export function Canvas() {
  const drawing = useDrawing({
    author: 'you',
    emitOps: () => {},
    selectionBar: true,
    ground: { color: '#ffffff', pattern: 'dots', sheet: { w: 1200, h: 800 } },
  });
  const [surface, setSurface] = useState<Surface | null>(null);
  return (
    <div className="frame">
      <Board
        drawing={drawing}
        tools={TOOLS}
        camera
        onSurface={setSurface}
        style={{ height: 520 }}
        extra={
          <>
            <CanvasPicker side="top" />
            <IconButton icon={Maximize} tip="camera.fit()" onClick={() => surface?.camera?.fit()} />
            <IconButton icon={Scan} tip="camera.actualSize()" onClick={() => surface?.camera?.actualSize()} />
          </>
        }
      />
    </div>
  );
}
