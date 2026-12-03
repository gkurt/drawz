// The types of `build.mjs`, which `web/vite.mjs` imports. An app type-checks this package's
// sources from `node_modules`, where its `allowJs` does not reach a `.mjs`.

/** This package's own module crate: every pointer the page does not paint is the plain dot. */
export declare const OWN_CRATE: string;
/** Where the package's own module is built. */
export declare const OWN_DIST: string;

/**
 * Build `crate` (this package's own, or an app's over `drawzee-web`) into `dist`. `dev` trades
 * size and speed for a quick rebuild. Whether `dist` changed.
 */
export declare function build(options?: { dev?: boolean; crate?: string; dist?: string }): Promise<boolean>;
