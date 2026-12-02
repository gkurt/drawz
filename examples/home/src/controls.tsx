// The page's chrome over a drawing: the registry's tool bar, style bar and selection bar, as an
// app that ran `shadcn add` would use them.
import type { Controller } from 'drawzee';
import type { Drawing, MountOptions, Surface } from 'drawzee/dom';
import { DrawingCanvas } from 'drawzee/react';
import { ToolbarProvider } from 'drawzee/react/toolbar';
import type { LucideIcon } from 'lucide-react';
import { type CSSProperties, type ReactNode, useRef, useState } from 'react';
import { DrawzeeSelectionBar } from '@/components/drawzee/drawzee-selection-bar';
import { barClass, buttonClass, Hint, StyleBar, ToolBar, type ToolGroups } from '@/components/drawzee/drawzee-toolbar';
import { cn } from '@/lib/utils';
import { claimKeys, keysOf, sourceOf, useValue } from './shared.ts';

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

// The bars float over the stage; the selection's bar keeps clear of them.
const INSET = { top: 56, bottom: 56 };

interface BoardProps extends Omit<MountOptions, 'keys'> {
  drawing: Drawing;
  tools: ToolGroups;
  /** The colour, size and history bar. */
  styled?: boolean;
  /** A bar of the page's own buttons, beside the style bar. */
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
    <ToolbarProvider drawing={sourceOf(drawing)}>
      <div className={cn('stage', className)} style={style}>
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
        {tools.length > 0 && <ToolBar tools={tools} className="absolute inset-x-2.5 top-2.5 z-10 mx-auto w-fit flex-wrap justify-center" />}
        {(styled || extra !== undefined) && (
          <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 z-10 flex flex-wrap items-end justify-center gap-2 *:pointer-events-auto">
            {styled && <StyleBar className="flex-wrap justify-center" />}
            {extra !== undefined && <div className={cn(barClass, 'flex-wrap justify-center')}>{extra}</div>}
          </div>
        )}
        <DrawzeeSelectionBar surface={surface} inset={INSET} />
      </div>
    </ToolbarProvider>
  );
}

/** A button of the page's own, drawn like the registry's. */
export function IconButton({
  icon: Icon,
  tip,
  disabled,
  pressed,
  onClick,
}: {
  icon: LucideIcon;
  tip: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Hint label={tip} side="top">
      <button
        type="button"
        className={buttonClass}
        aria-label={tip}
        aria-pressed={pressed}
        data-pressed={pressed || undefined}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon />
      </button>
    </Hint>
  );
}
