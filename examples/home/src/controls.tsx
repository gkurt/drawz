// The page's chrome over a drawing: a floating tool bar, a style and history pill, and the
// panel that stands by the selection where `selectionBarPlace` says.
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
import type { Drawing, MountOptions, Surface } from 'drawzee/dom';
import { DrawingCanvas } from 'drawzee/react';
import { type CSSProperties, type ReactNode, useCallback, useRef, useState } from 'react';
import { ActionIcon, Icon, type OtherIcon, ToolIcon } from './icons.tsx';
import { chordOf, claimKeys, keysOf, touched, useValue } from './shared.ts';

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

/** Tool groups, a divider between each. */
export type ToolGroups = ToolId[][];

interface BoardProps extends Omit<MountOptions, 'keys'> {
  drawing: Drawing;
  tools: ToolGroups;
  /** The colour, size and history pill. */
  styled?: boolean;
  /** More buttons for the bottom pill. */
  extra?: ReactNode;
  /** What lies under the ink. */
  children?: ReactNode;
  /** What stands over it, under the page's chrome. */
  overlay?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Hears the surface once mounted. */
  onSurface?: (surface: Surface | null) => void;
}

/** A drawing in a stage with the page's chrome floating over it. */
export function Board({
  drawing,
  tools,
  styled = true,
  extra,
  children,
  overlay,
  className,
  style,
  onSurface,
  pointer,
  ...options
}: BoardProps) {
  const [surface, setSurface] = useState<Surface | null>(null);
  return (
    <div className={`stage ${className ?? ''}`} style={style}>
      {children}
      <DrawingCanvas
        drawing={drawing}
        keys={keysOf(drawing)}
        pointer={{ ...pointer, down: claimKeys(drawing, pointer?.down) }}
        onSurface={(s) => {
          setSurface(s);
          onSurface?.(s);
        }}
        {...options}
      />
      {overlay}
      {tools.length > 0 && <Toolbar drawing={drawing} groups={tools} />}
      {(styled || extra !== undefined) && (
        <div className="pill bottom">
          {styled && <Style drawing={drawing} />}
          {styled && <History drawing={drawing} />}
          {extra}
        </div>
      )}
      {surface && <SelectionPanel drawing={drawing} surface={surface} />}
    </div>
  );
}

function Toolbar({ drawing, groups }: { drawing: Drawing; groups: ToolGroups }) {
  const tool = useValue(drawing, (c) => c.getTool());
  const pointer = useValue(drawing, (c) => c.getPointer());
  return (
    <div className="pill top" role="toolbar">
      {groups.map((group) => (
        <div className="seg" key={group.join()}>
          {group.map((t) => (
            <button
              key={t}
              type="button"
              className="icon"
              aria-label={TOOL_NAMES[t]}
              aria-pressed={tool === t && pointer === null}
              data-tip={`${TOOL_NAMES[t]} ${chordOf(`tool.${t}` as DrawingAction)}`}
              onClick={() => {
                drawing.controller.setTool(t);
                touched(drawing);
              }}
            >
              <ToolIcon tool={t} />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Colour and size: the palette's when nothing is held, the selection's when something is. */
function Style({ drawing }: { drawing: Drawing }) {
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
  return (
    <div className="seg">
      {COLORS.map((c, i) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={opaqueOf(color).toLowerCase() === c.toLowerCase()}
          aria-label={c}
          className="swatch"
          style={{ background: c }}
          data-tip={`${c} ${i + 1}`}
          onClick={() => restyle({ color: c })}
        />
      ))}
      <input
        type="range"
        aria-label="Size"
        data-tip="Size [ ]"
        min={SIZE_MIN}
        max={SIZE_MAX}
        step={1}
        value={size}
        onChange={(e) => restyle({ size: Number(e.target.value) })}
      />
    </div>
  );
}

function History({ drawing }: { drawing: Drawing }) {
  const { controller } = drawing;
  const canUndo = useValue(drawing, (c) => c.canUndo());
  const canRedo = useValue(drawing, (c) => c.canRedo());
  return (
    <div className="seg">
      <IconButton name="undo" tip={`Undo ${chordOf('edit.undo')}`} disabled={!canUndo} onClick={() => controller.undo()} />
      <IconButton name="redo" tip={`Redo ${chordOf('edit.redo')}`} disabled={!canRedo} onClick={() => controller.redo()} />
      <IconButton name="clear" tip={`Clear ${chordOf('edit.clear')}`} onClick={() => controller.clear()} />
    </div>
  );
}

export function IconButton({
  name,
  tip,
  disabled,
  pressed,
  onClick,
}: {
  name: OtherIcon;
  tip: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="icon" aria-label={tip} aria-pressed={pressed} data-tip={tip} disabled={disabled} onClick={onClick}>
      <Icon name={name} />
    </button>
  );
}

const ACTION_NAMES: Record<SelectionAction, string> = {
  duplicate: 'Duplicate',
  crop: 'Crop',
  'crop-done': 'Done',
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
  'distribute-x': 'Distribute x',
  'distribute-y': 'Distribute y',
  'flip-x': 'Flip x',
  'flip-y': 'Flip y',
  'copy-style': 'Copy style',
  'paste-style': 'Paste style',
  lock: 'Lock',
  unlock: 'Unlock',
  resolve: 'Resolve',
  reopen: 'Reopen',
};

const GAP = 10;
/** Where the top toolbar ends: the panel stays clear of it. */
const TOOLBAR_BOTTOM = 64;
/** Half the panel's widest, so it stays on the stage. */
const HALF = 190;

/** The selection's verbs and parameters, standing beside it. */
function SelectionPanel({ drawing, surface }: { drawing: Drawing; surface: Surface }) {
  const { controller } = drawing;
  const place = useRead(drawing, (c) => c.selectionBarPlace(surface.viewport));
  const actions = useRead(drawing, (c) => c.selectionActions());
  const params = useRead(drawing, (c) => c.selectionParams());
  const [height, setHeight] = useState(0);
  // Its height decides whether it fits above, and changes with what is held.
  const measure = useCallback((el: HTMLDivElement) => {
    const observer = new ResizeObserver(() => setHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  if (!place || actions.length === 0) return null;
  const width = surface.element.clientWidth;
  const above = place.prefer === 'above' && place.top - GAP - height > TOOLBAR_BOTTOM;
  const style: CSSProperties = {
    left: Math.min(Math.max((place.left + place.right) / 2, HALF), width - HALF),
    top: above ? place.top - GAP : place.bottom + GAP,
    transform: `translate(-50%, ${above ? '-100%' : '0'})`,
  };
  return (
    <div className="panel" style={style} ref={measure}>
      <div className="seg wrap">
        {actions.map((a) => (
          <button
            key={a}
            type="button"
            className="icon"
            aria-label={ACTION_NAMES[a]}
            data-tip={ACTION_NAMES[a]}
            onClick={() => controller.selectionAction(a)}
          >
            <ActionIcon action={a} />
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
  return key.replace(/([A-Z])/g, ' $1').toLowerCase();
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
            <button type="button" className="mini" disabled={disabled || value === null} onClick={() => set(null)}>
              none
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
