// The toolbar pieces the demos share. drawzee ships no chrome, so all of this is the page's:
// buttons that call the controller, re-rendered from what they read back.
import {
  alphaOf,
  COLORS,
  type Controller,
  type DrawingAction,
  opaqueOf,
  type ParamState,
  type SelectionAction,
  SIZE_MAX,
  SIZE_MIN,
  type ToolId,
  withOpacity,
} from 'drawzee';
import type { Drawing } from 'drawzee/dom';
import { useRef } from 'react';
import { chordOf, touched, useValue } from './shared.ts';

export const TOOL_NAMES: Record<ToolId, string> = {
  none: 'Idle',
  select: 'Select',
  pen: 'Pen',
  brush: 'Brush',
  highlighter: 'Highlighter',
  line: 'Line',
  arrow: 'Arrow',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  text: 'Text',
  callout: 'Callout',
  counter: 'Counter',
  stamp: 'Stamp',
  mosaic: 'Mosaic',
  spotlight: 'Spotlight',
  magnifier: 'Magnifier',
  ruler: 'Ruler',
  eraser: 'Eraser',
  deleter: 'Deleter',
  image: 'Image',
  comment: 'Comment',
};

/** Reads an answer that is an object, kept the same until its JSON changes, so the component
 *  renders again only then. */
export function useRead<T>(drawing: Drawing, read: (c: Controller) => T): T {
  const kept = useRef<{ key: string; value: T } | null>(null);
  return useValue(drawing, (c) => {
    const value = read(c);
    const key = JSON.stringify(value) ?? '';
    if (kept.current?.key !== key) kept.current = { key, value };
    return kept.current.value;
  });
}

export function Tools({ drawing, groups }: { drawing: Drawing; groups: [string, ToolId[]][] }) {
  const tool = useValue(drawing, (c) => c.getTool());
  const pointer = useValue(drawing, (c) => c.getPointer());
  return (
    <div className="tools">
      {groups.map(([group, tools]) => (
        <div className="group" key={group}>
          <span className="group-name">{group}</span>
          {tools.map((t) => (
            <button
              key={t}
              type="button"
              className="tool"
              aria-pressed={tool === t && pointer === null}
              title={`${TOOL_NAMES[t]} (${chordOf(`tool.${t}` as DrawingAction)})`}
              onClick={() => {
                drawing.controller.setTool(t);
                touched(drawing);
              }}
            >
              {TOOL_NAMES[t]}
              <kbd>{chordOf(`tool.${t}` as DrawingAction)}</kbd>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Colour and size: the palette's when nothing is held, the selection's when something is. */
export function Style({ drawing }: { drawing: Drawing }) {
  const { controller } = drawing;
  const style = useRead(drawing, (c) => c.getStyle());
  const held = useRead(drawing, (c) => c.selectionStyle());
  const color = held ? held.color.value : style.color;
  const size = held ? held.size.value : style.size;
  const restyle = (patch: { color?: string; size?: number }) => {
    if (held) controller.styleSelection(patch);
    else controller.setStyle(patch);
    touched(drawing);
  };
  const setColor = (color: string) => restyle({ color });
  const setSize = (size: number) => restyle({ size });
  return (
    <div className="style">
      <div className="swatches" role="radiogroup" aria-label="Colour">
        {COLORS.map((c, i) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={opaqueOf(color).toLowerCase() === c.toLowerCase()}
            className="swatch"
            style={{ background: c }}
            title={`${c} (${i + 1})`}
            onClick={() => setColor(c)}
          />
        ))}
        <input type="color" aria-label="Any colour" value={opaqueOf(color)} onChange={(e) => setColor(e.target.value)} />
      </div>
      <label className="size">
        {held ? 'Selection size' : 'Size'}
        <input type="range" min={SIZE_MIN} max={SIZE_MAX} step={1} value={size} onChange={(e) => setSize(Number(e.target.value))} />
        <output>{Math.round(size)}</output>
      </label>
    </div>
  );
}

export function History({ drawing, clear = true }: { drawing: Drawing; clear?: boolean }) {
  const { controller } = drawing;
  const canUndo = useValue(drawing, (c) => c.canUndo());
  const canRedo = useValue(drawing, (c) => c.canRedo());
  return (
    <div className="history">
      <button type="button" disabled={!canUndo} onClick={() => controller.undo()} title={`Undo (${chordOf('edit.undo')})`}>
        Undo
      </button>
      <button type="button" disabled={!canRedo} onClick={() => controller.redo()} title={`Redo (${chordOf('edit.redo')})`}>
        Redo
      </button>
      {clear && (
        <button type="button" onClick={() => controller.clear()} title={`Clear (${chordOf('edit.clear')})`}>
          Clear
        </button>
      )}
    </div>
  );
}

const ACTION_NAMES: Record<SelectionAction, string> = {
  duplicate: 'Duplicate',
  crop: 'Crop',
  'crop-done': 'Done cropping',
  group: 'Group',
  ungroup: 'Ungroup',
  delete: 'Delete',
  front: 'To front',
  forward: 'Forward',
  backward: 'Backward',
  back: 'To back',
  'align-left': 'Align left',
  'align-center': 'Align centre',
  'align-right': 'Align right',
  'align-top': 'Align top',
  'align-middle': 'Align middle',
  'align-bottom': 'Align bottom',
  'distribute-x': 'Space across',
  'distribute-y': 'Space down',
  'flip-x': 'Flip across',
  'flip-y': 'Flip down',
  'copy-style': 'Copy style',
  'paste-style': 'Paste style',
  lock: 'Lock',
  unlock: 'Unlock',
  resolve: 'Resolve',
  reopen: 'Reopen',
};

/** The verbs the selection answers to, and every parameter it shares, as the engine declares them. */
export function Selection({ drawing }: { drawing: Drawing }) {
  const { controller } = drawing;
  const actions = useRead(drawing, (c) => c.selectionActions());
  const count = useValue(drawing, (c) => c.getSelectedIds().length);
  const params = useRead(drawing, (c) => c.selectionParams());
  if (count === 0) return <p className="hint">Nothing selected. Pick Select (V) and press or sweep over ink to hold it.</p>;
  return (
    <div className="selection">
      <div className="actions">
        <span className="count">{count} held</span>
        {actions.map((a) => (
          <button key={a} type="button" onClick={() => controller.selectionAction(a)}>
            {ACTION_NAMES[a]}
          </button>
        ))}
      </div>
      {params.length > 0 && (
        <div className="params">
          {params.map((p) => (
            <Param key={p.decl.key} state={p} set={(v) => controller.setParam(p.decl.key, v)} />
          ))}
        </div>
      )}
    </div>
  );
}

function nameOf(key: string): string {
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}

function Param({ state, set }: { state: ParamState; set: (v: string | number | boolean | null) => void }) {
  const { decl, value, mixed, disabled } = state;
  const label = decl.label ?? nameOf(decl.alias ?? decl.key);
  const control = decl.control;
  switch (control.kind) {
    case 'color': {
      const hex = typeof value === 'string' ? value : '#000000';
      const alpha = alphaOf(hex);
      return (
        <label className="param" data-mixed={mixed}>
          {label}
          <input
            type="color"
            disabled={disabled}
            value={opaqueOf(hex).slice(0, 7)}
            onChange={(e) => set(withOpacity(e.target.value, alpha))}
          />
          {control.alpha && (
            <input
              type="range"
              aria-label={`${label} opacity`}
              min={0}
              max={1}
              step={0.05}
              disabled={disabled}
              value={alpha}
              onChange={(e) => set(withOpacity(hex, Number(e.target.value)))}
            />
          )}
          {control.none === true && (
            <button type="button" disabled={disabled || value === null} onClick={() => set(null)}>
              None
            </button>
          )}
        </label>
      );
    }
    case 'number':
      return (
        <label className="param" data-mixed={mixed}>
          {label}
          <input
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            disabled={disabled}
            value={typeof value === 'number' ? value : control.min}
            onChange={(e) => set(Number(e.target.value))}
          />
        </label>
      );
    case 'choice':
      return (
        <label className="param" data-mixed={mixed}>
          {label}
          <select disabled={disabled} value={mixed ? '' : String(value)} onChange={(e) => set(e.target.value)}>
            {mixed && <option value="">mixed</option>}
            {control.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
      );
    case 'toggle':
      break;
  }
  return (
    <label className="param" data-mixed={mixed}>
      <input type="checkbox" disabled={disabled} checked={value === true} onChange={(e) => set(e.target.checked)} />
      {label}
    </label>
  );
}
