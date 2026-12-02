// A drawing with a toolbar of the page's own: plain buttons driving the controller.
import type { ToolId } from 'drawzee';
import { createDrawing } from 'drawzee/dom';
import 'drawzee/fonts.css';

const drawing = createDrawing({ author: 'example', emitOps: () => {} });
const { controller } = drawing;
drawing.mount(document.getElementById('page')!);
controller.setTool('pen');

const bar = document.getElementById('bar')!;
const tools: ToolId[] = ['select', 'pen', 'highlighter', 'arrow', 'rect', 'ellipse', 'text', 'counter', 'mosaic', 'eraser', 'image'];
const buttons = new Map<ToolId, HTMLButtonElement>();
for (const tool of tools) {
  const button = document.createElement('button');
  button.textContent = tool;
  button.addEventListener('click', () => {
    controller.setTool(tool);
    sync();
  });
  buttons.set(tool, button);
  bar.append(button);
}
for (const [label, act] of [
  ['undo', () => controller.undo()],
  ['redo', () => controller.redo()],
  ['clear', () => controller.clear()],
] as const) {
  const button = document.createElement('button');
  button.textContent = label;
  button.addEventListener('click', act);
  bar.append(button);
}
const color = document.createElement('input');
color.type = 'color';
color.value = '#e03131';
color.addEventListener('input', () => controller.setStyle({ color: color.value }));
bar.append(color);
controller.setStyle({ color: color.value });

function sync(): void {
  for (const [tool, button] of buttons) button.ariaPressed = String(controller.getTool() === tool);
}
drawing.subscribe(sync);
sync();
