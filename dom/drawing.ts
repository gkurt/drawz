import { Controller, type ControllerHooks, type Point } from '#src/index.ts';
import type { Camera } from './camera.ts';
import { placePicture } from './pick.ts';
import { fileSource } from './sources.ts';
import { mountSurface, type Surface, type SurfaceOptions } from './surface.ts';

/** The hooks a page answers itself once a drawing is mounted: the repaint, the text box, the
 *  picture picker and the pictures the Eraser bakes. Pass the rest. */
export type DrawingHooks = Omit<ControllerHooks, 'onChange' | 'openTextEditor' | 'closeTextEditor' | 'pickImage' | 'pictures'> & {
  /** Heard after the surface has scheduled its repaint: a toolbar refreshing what it shows. */
  onChange?: () => void;
};

export interface MountOptions extends SurfaceOptions {
  /** Ask for a picture the Image tool marked a place for; absent, the surface's picture
   *  source places one, or with several on offer the page's chooser is asked
   *  (`Controller.pictureAsk`); `false` leaves the Image tool placing nothing. */
  pickImage?: ((at: Point, box: { w: number; h: number } | null) => void) | false;
}

/**
 * A drawing that outlives the elements it is shown in: one {@link Controller}, and the
 * surface mounted on it now. A toolbar of the page's own drives `controller` (`setTool`,
 * `setStyle`, `undo`, ...) and reads it back in `subscribe`.
 */
export interface Drawing {
  readonly controller: Controller;
  /** The mounted surface's camera, where it asked for one: what a toolbar zooms. */
  readonly camera: Camera | null;
  /** Show the drawing in `container`, taking over from any surface mounted before. */
  mount(container: HTMLElement, options?: MountOptions): Surface;
  /** Hear every change to the drawing, a tool or colour a shortcut picked, and a surface
   *  mounted or gone; the answer stops. A tool the page sets on `controller` itself is the page's to show. */
  subscribe(listener: () => void): () => void;
}

export function createDrawing(hooks: DrawingHooks): Drawing {
  let mounted: Surface | null = null;
  let pick: MountOptions['pickImage'] = undefined;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const controller: Controller = new Controller({
    ...hooks,
    onChange: () => {
      mounted?.repaint();
      hooks.onChange?.();
      notify();
    },
    openTextEditor: (id) => mounted?.openText(id),
    closeTextEditor: () => mounted?.closeText(),
    pickImage: (at, box) => {
      if (pick === false) return;
      if (pick) {
        pick(at, box);
        return;
      }
      const sources = mounted ? mounted.pictureSources() : [fileSource()];
      const only = sources.length === 1 ? sources[0] : undefined;
      // Several: which one is the user's to say, in the page's chooser.
      if (!only) {
        if (sources.length > 1) controller.askPicture({ at, box });
        return;
      }
      // Straight from the press that placed it, which a dialog needs to open.
      void only.pick().then((file) => {
        if (!file) return;
        if (mounted) void mounted.placePicture(file, at, box);
        else void placePicture(controller, file, at, box);
      });
    },
    pictures: { images: () => mounted?.images ?? null, keep: () => null },
  });
  return {
    controller,
    get camera() {
      return mounted?.camera ?? null;
    },
    mount(container, options = {}) {
      mounted?.unmount();
      pick = options.pickImage;
      const keys = options.keys;
      const surface = mountSurface(container, controller, {
        ...options,
        keys:
          keys === false
            ? false
            : {
                ...keys,
                onChange: () => {
                  keys?.onChange?.();
                  notify();
                },
              },
      });
      mounted = surface;
      notify();
      return {
        ...surface,
        get viewport() {
          return surface.viewport;
        },
        get writing() {
          return surface.writing;
        },
        unmount() {
          surface.unmount();
          if (mounted !== surface) return;
          mounted = null;
          notify();
        },
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
