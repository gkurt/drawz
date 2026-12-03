/**
 * The examples' dev loop, never shipped: `drawzee` resolves to its sources (`drawzee@dev`), and
 * the ink module (`wasm/pkg/`) is built when the dev server or a build starts and rebuilt when
 * the Rust behind it changes, every page then reloaded. An app using the package needs none of
 * this: the published module is built and inlined.
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultClientConditions, type Plugin, type ViteDevServer } from 'vite';
import { build, OWN_DIST } from './build.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
/** Everything the module is compiled from: never a `target/`, which is all the watcher would see. */
const SOURCES = ['wasm/src', 'wasm/Cargo.toml', 'crates/canvas', 'crates/draw', 'crates/pointer'].map((dir) => join(ROOT, dir));
const RUST = /(\.rs|Cargo\.toml)$/;

export function drawzeeDev(): Plugin {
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
        if (await build({ dev: true })) changed = true;
      } while (again);
      if (changed) on.ws.send({ type: 'full-reload' });
    } catch (err) {
      on.config.logger.error(`drawzee: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      building = false;
    }
  };

  return {
    name: 'drawzee-dev',
    config: () => ({ resolve: { conditions: ['drawzee@dev', ...defaultClientConditions] } }),
    async buildStart() {
      // A build waits for the release module. A dev server waits only when there is nothing
      // built to serve, and otherwise starts on what is there and reloads once it is rebuilt.
      if (!server) await build({ dev: false });
      else if (!existsSync(join(OWN_DIST, 'drawzee_web.js'))) await build({ dev: true });
      else void rebuild(server);
    },
    configureServer(on) {
      server = on;
      on.watcher.add(SOURCES);
      on.watcher.on('change', (file) => {
        if (RUST.test(file) && !file.includes('/target/') && SOURCES.some((dir) => file.startsWith(dir))) void rebuild(on);
      });
    },
  };
}
