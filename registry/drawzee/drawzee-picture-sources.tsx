'use client';

import { Menu } from '@base-ui/react/menu';
import { fileSource, type PictureSource, type Surface, webPictureSources } from 'drawzee/dom';
import { type PictureAsk, useChromeWords, useLayerProps, usePictureAsk } from 'drawzee/react/toolbar';
import { Camera, Image as ImageIcon, ImagePlus, Images, ScreenShare } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/utils';

/** Every source a browser has: a file, the camera on a touch device, a screen where it can
 *  share one. */
const WEB_SOURCES = webPictureSources();
/** What a surface offers with no chooser to ask: the file dialog alone. */
const FILE_ONLY = [fileSource()];

const popupClass =
  'bg-popover text-popover-foreground origin-(--transform-origin) rounded-xl border shadow-lg outline-none transition-[transform,opacity] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0';

const itemClass =
  'data-highlighted:bg-accent data-highlighted:text-accent-foreground flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none [&_svg]:size-4 [&_svg]:shrink-0';

/**
 * Where the Image tool's picture comes from, asked where it will land: a file (the photo
 * library beside a camera), the camera on a touch device, a screen, window or tab where the
 * browser can share one, or the app's own sources. Rendering it is what makes `surface` ask:
 * with only one source on offer the Image tool goes straight to it, and without this the
 * surface offers the file dialog alone.
 */
export function DrawzeePictureSources({
  surface,
  sources = WEB_SOURCES,
  className,
}: {
  surface: Surface | null;
  /** Where a picture may come from, in the order offered; `webPictureSources()` by default.
   *  Keep it the same array between renders. */
  sources?: readonly PictureSource[];
  className?: string;
}) {
  useEffect(
    function offerTheSources() {
      if (!surface) return undefined;
      surface.setPictureSources(sources);
      return () => surface.setPictureSources(FILE_ONLY);
    },
    [surface, sources],
  );
  const ask = usePictureAsk(surface);
  const words = useChromeWords();
  const layer = useLayerProps();
  // What the menu shows while it fades out, after the ask itself is gone.
  const [shown, setShown] = useState<PictureAsk | null>(null);
  if (ask && ask !== shown) setShown(ask);
  const anchor = useMemo(
    () => (shown ? { getBoundingClientRect: () => DOMRect.fromRect({ x: shown.client.x, y: shown.client.y, width: 0, height: 0 }) } : null),
    [shown],
  );
  const camera = shown?.sources.some((source) => source.kind === 'camera') ?? false;
  return (
    <Menu.Root
      open={ask !== null}
      onOpenChange={(open) => {
        if (!open) ask?.dismiss();
      }}
    >
      <Menu.Portal>
        <Menu.Positioner {...layer} anchor={anchor} side="bottom" align="center" sideOffset={10} className="z-50">
          <Menu.Popup className={cn(popupClass, 'min-w-44 p-1', className)}>
            <Menu.Group>
              <Menu.GroupLabel className="text-muted-foreground px-2 py-1.5 text-xs">{words.pictureFrom}</Menu.GroupLabel>
              {shown?.sources.map((source) => (
                <Menu.Item key={`${source.kind}:${source.label ?? ''}`} className={itemClass} onClick={() => shown.choose(source)}>
                  <SourceIcon kind={source.kind} camera={camera} />
                  {source.label ?? words.pictureSource(source.kind, camera)}
                </Menu.Item>
              ))}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

function SourceIcon({ kind, camera }: { kind: string; camera: boolean }) {
  switch (kind) {
    case 'file':
      return camera ? <Images aria-hidden /> : <ImageIcon aria-hidden />;
    case 'camera':
      return <Camera aria-hidden />;
    case 'screen':
      return <ScreenShare aria-hidden />;
    default:
      return <ImagePlus aria-hidden />;
  }
}
