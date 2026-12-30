// What both apps run: drawz/web's ink module, loaded with no setup, then a picture edited with a
// mark painted by it. The page's title is the verdict the check reads.
import { Controller } from 'drawz';
import { inkLoaded, loadInk, PictureEditor } from 'drawz/web';

/** A red mark on the left of a blue picture, turned with it: it is at the top, and one Undo
 *  makes it a mark again. */
async function turned() {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [200, 100];
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0000ff';
  ctx.fillRect(0, 0, 200, 100);
  const controller = new Controller({ author: 'me', emitOps: () => {}, onChange: () => {} });
  controller.setStyle({ color: '#ff0000', fill: '#ff0000' });
  controller.setTool('rect');
  controller.pointerDown({ x: 50, y: 50 });
  controller.pointerMove({ x: 250, y: 450 });
  controller.pointerUp({ x: 250, y: 450 });
  const editor = new PictureEditor(controller, canvas);
  await editor.rotate(90);
  const out = (await editor.render()).getContext('2d');
  const at = (x, y) => [...out.getImageData(x, y, 1, 1).data].join();
  const seen = [at(50, 30), at(50, 150), controller.isEmpty()].join(' ');
  if (seen !== '255,0,0,255 0,0,255,255 true') throw new Error(`a turned picture is ${seen}`);
  controller.undo();
  if (controller.isEmpty() || editor.size.width !== 200) throw new Error('Undo left the picture turned');
}

loadInk()
  .then(turned)
  .then(
    () => {
      document.title = inkLoaded() ? 'ink: loaded' : 'ink: not loaded';
    },
    (err) => {
      document.title = `ink: failed: ${err instanceof Error ? err.message : String(err)}`;
    },
  );
