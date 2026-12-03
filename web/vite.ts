/**
 * The renderer's wasm, kept built for an app that loads it: built when the dev server or the
 * build starts, and in dev rebuilt when the Rust behind it changes, the page then reloaded.
 * Without it an edit to `crates/draw` reached no page until someone remembered to run the
 * build, and a page painting with yesterday's renderer looks just like one painting today's.
 *
 * It also lets an app use this package from a folder of its own (`link:`, a checkout beside
 * the app's): the dev server may serve its files, and React resolves to the app's one copy
 * rather than this package's own.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Plugin, searchForWorkspaceRoot, type ViteDevServer } from 'vite';
import { build, OWN_CRATE, OWN_DIST } from '#scripts/build.mjs';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
/** The page renderer, whose `../dist/` imports are the module's. */
const RENDERER = join(PACKAGE_DIR, 'web/index.ts');
const RUST = /(\.rs|Cargo\.toml)$/;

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

export function drawzee(options: DrawzeeOptions = {}): Plugin {
  const crate = options.crate ? resolve(options.crate) : OWN_CRATE;
  const dist = options.crate ? join(crate, 'dist') : OWN_DIST;
  /** Everything the module is compiled from: never a `target/`, which is all the watcher would see. */
  const sources = [
    join(crate, 'src'),
    join(crate, 'Cargo.toml'),
    join(OWN_CRATE, 'src'),
    join(PACKAGE_DIR, 'crates/canvas'),
    join(PACKAGE_DIR, 'crates/draw'),
    join(PACKAGE_DIR, 'crates/pointer'),
    ...(options.watch ?? []).map((dir) => resolve(dir)),
  ];
  let server: ViteDevServer | null = null;
  let building = false;
  let again = false;

  /** A dev rebuild, then every page reloaded onto it if the module changed. Edits during one
   *  queue one more. */
  const rebuild = async (on: ViteDevServer) => {
    if (building) {
      again = true;
      return;
    }
    building = true;
    try {
      let changed = false;
      do {
        again = false;
        if (await build({ dev: true, crate, dist })) changed = true;
      } while (again);
      if (changed) on.ws.send({ type: 'full-reload' });
    } catch (err) {
      on.config.logger.error(`drawzee: ${(err as Error).message}`);
    } finally {
      building = false;
    }
  };

  return {
    name: 'drawzee',
    // Before Vite's own resolver, which would answer the renderer's `../dist/` imports first.
    enforce: 'pre',

    config(config) {
      const root = resolve(config.root ?? process.cwd());
      return {
        // One React: a linked checkout has its own beside its sources, and two of them break
        // every hook.
        resolve: { dedupe: ['react', 'react-dom'] },
        // Installed, the package would be pre-bundled, which skips this plugin: its renderer
        // would then load the package's own module, never an app crate's, from a folder the
        // module's wasm is not beside.
        optimizeDeps: { exclude: ['drawzee'] },
        // This package's files, wherever it is, beside the app's own workspace (Vite's
        // default, which naming any folder replaces).
        server: { fs: { allow: [searchForWorkspaceRoot(root), PACKAGE_DIR] } },
      };
    },

    async buildStart() {
      // A build waits for what ships. A dev server waits only when there is nothing built to
      // serve: otherwise it starts on what is there, which a restart (any config edit) would
      // otherwise hold back for a whole cargo build, and reloads once the rebuild lands.
      if (!server) await build({ dev: false, crate, dist });
      else if (!existsSync(join(dist, 'drawzee_web.js'))) await build({ dev: true, crate, dist });
      else void rebuild(server);
    },

    resolveId(source, importer) {
      if (dist === OWN_DIST || importer !== RENDERER || !source.startsWith('../dist/')) return null;
      return join(dist, source.slice('../dist/'.length));
    },

    configureServer(on) {
      server = on;
      on.watcher.add(sources);
      on.watcher.on('change', (file) => {
        if (RUST.test(file) && !file.includes('/target/') && sources.some((dir) => file.startsWith(dir))) void rebuild(on);
      });
    },
  };
}
