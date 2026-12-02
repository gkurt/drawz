import {
  applyTransform,
  cmdOrCtrlHeld,
  type Controller,
  look,
  type Point,
  textEditorBox,
  textEntryStyle,
  type TextGeometry,
  toScreen,
  typeTab,
  type Viewport,
  viewportScale,
} from '#src/index.ts';
import { DRAWZEE_ATTR } from './attr.ts';

export interface TextBoxOptions {
  /** The box's accessible name. */
  label?: string;
  /** Classes that give the box its look (tint, caret, outline). Absent, the box wears the
   *  selection's accent; either way its writing is transparent and set as the canvas sets it. */
  className?: string;
  /** Set on the box last, over everything else. */
  style?: Partial<CSSStyleDeclaration>;
  /** Attributes the box carries, for a page that finds its interactive parts by one. */
  attributes?: Record<string, string>;
  /** A bare Enter finishes too (Shift+Enter is a newline), where nobody writes paragraphs. */
  submitOnEnter?: boolean;
  /** Give the box the caret. Absent, it is focused at once; a window that must first be
   *  made key, or a press still to settle, does this its own way. */
  focus?: (area: HTMLTextAreaElement) => void;
  /** Heard as a box opens and as the last one closes. */
  onOpen?: (open: boolean) => void;
  /** Where the viewport's origin is in the box's container, in CSS px; absent, its corner. */
  origin?: () => Point;
}

/**
 * The box a text node is written in: a textarea over the canvas (where an OS handwriting
 * engine engages), its writing transparent, set as the canvas sets the glyphs under it so the
 * caret sits on them. Every keystroke commits; Escape, Ctrl/⌘+Enter, the next press on the
 * canvas and a tool change finish. Not closed on blur: the press that opens the box moves
 * focus to the document after it, which would close it in the click that placed it.
 */
export class TextBox {
  private area: HTMLTextAreaElement | null = null;
  private id: string | null = null;
  private readonly container: HTMLElement;
  private readonly controller: Controller;
  private readonly viewport: () => Viewport;
  private readonly options: TextBoxOptions;

  constructor(container: HTMLElement, controller: Controller, viewport: () => Viewport, options: TextBoxOptions = {}) {
    this.container = container;
    this.controller = controller;
    this.viewport = viewport;
    this.options = options;
  }

  get open(): boolean {
    return this.id !== null;
  }

  /** The node being written into, or null. */
  get editing(): string | null {
    return this.id;
  }

  /** Put the box over a text node and give it the caret, after what is already written. */
  openOn(id: string): void {
    const shape = this.controller.scene.resolvedShape(id);
    if (!shape || shape.type !== 'text') return;
    const was = this.open;
    this.close(false);
    this.controller.setTextEditing(id);
    this.id = id;
    const area = document.createElement('textarea');
    area.setAttribute(DRAWZEE_ATTR, '');
    area.value = (shape.geometry as TextGeometry).text;
    area.wrap = 'off';
    area.spellcheck = false;
    area.autocapitalize = 'off';
    area.setAttribute('autocorrect', 'off');
    area.setAttribute('aria-label', this.options.label ?? 'Text');
    if (this.options.className) area.className = this.options.className;
    for (const [name, value] of Object.entries(this.options.attributes ?? {})) area.setAttribute(name, value);
    area.addEventListener('keydown', (e) => {
      if (typeTab(e, area)) {
        e.stopPropagation();
        return;
      }
      const enter = e.key === 'Enter' && (cmdOrCtrlHeld(e) || (this.options.submitOnEnter && !e.shiftKey));
      if (e.key === 'Escape' || enter) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });
    area.addEventListener('input', () => {
      // The box holds all that is written; a browser scrolling to the caret anyway would
      // take every glyph off the painted ones.
      area.scrollTop = 0;
      area.scrollLeft = 0;
      if (this.id) this.controller.setText(this.id, area.value);
      this.follow();
    });
    this.area = area;
    this.container.append(area);
    this.follow();
    area.setSelectionRange(area.value.length, area.value.length);
    if (this.options.focus) this.options.focus(area);
    else area.focus();
    if (!was) this.options.onOpen?.(true);
  }

  /** Set the box where its node is now: the writing grows it, and a pan or zoom moves it. */
  follow(): void {
    const area = this.area;
    const shape = this.id ? this.controller.scene.resolvedShape(this.id) : null;
    if (!area || !shape || shape.type !== 'text') return;
    const v = this.viewport();
    const scale = viewportScale(v);
    const box = textEditorBox(shape);
    const origin = applyTransform(shape.transform, 0, 0);
    const at = toScreen(v, origin.x, origin.y);
    const shift = this.options.origin?.() ?? { x: 0, y: 0 };
    Object.assign(
      area.style,
      textEntryStyle(box.fontSize * scale, box.face, box.align, box.spare * scale),
      {
        position: 'absolute',
        left: `${shift.x + at.x}px`,
        top: `${shift.y + at.y}px`,
        width: `${box.w * scale}px`,
        height: `${box.h * scale}px`,
        transform: `rotate(${box.angle}rad)`,
        transformOrigin: '0 0',
        color: 'transparent',
        touchAction: 'auto',
        userSelect: 'text',
      },
      this.options.className
        ? {}
        : {
            background: 'transparent',
            caretColor: look().accent,
            outline: `1px dashed ${look().accent}`,
            outlineOffset: '4px',
          },
      this.options.style ?? {},
    );
  }

  /** Submit what was written: an empty node goes, a written one is selected. `tell` false
   *  when another box opens straight after, so the page never hears writing stop. */
  close(tell = true): void {
    const id = this.id;
    if (!id) return;
    this.id = null;
    this.area?.remove();
    this.area = null;
    this.controller.setTextEditing(null);
    const shape = this.controller.scene.resolvedShape(id);
    const text = shape?.type === 'text' ? (shape.geometry as TextGeometry).text : '';
    if (text.trim().length === 0) this.controller.erase([id]);
    else this.controller.selectPlaced(id);
    if (tell) this.options.onOpen?.(false);
  }
}
