// The types of `vite.mjs`, drawzee's Vite plugin.
import type { Plugin } from 'vite';

export interface DrawzeeOptions {
  /**
   * An app's own crate over `drawzee-web`, whose start function installs the pointers it paints
   * natively (`paint_pointers_with`); built into its `dist/` and loaded in place of this
   * package's module, which paints drawzee's own pointers and the plain dot.
   */
  crate?: string;
  /** More Rust the app's crate is built from, watched in dev beside it. */
  watch?: string[];
}

/** Keeps the renderer's wasm built for the app, and rebuilt in dev when its Rust changes. */
export declare function drawzee(options?: DrawzeeOptions): Plugin;
