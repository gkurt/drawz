// Builds the wasm half into `wasm/pkg/`: cargo for `wasm32-unknown-unknown`, then wasm-bindgen
// for a page's ES module, then (for a release) wasm-opt when it is installed, then the module
// as base64 (`drawzee_web_inline.js`), which `drawzee/web` loads when the app hands it no wasm.
// Quick when nothing changed: cargo is incremental, and the binding is redone only when cargo
// wrote a module other than the one bound last. `scripts/build-package.ts` bundles the result.
//
//   node scripts/build.mjs          # what ships: LTO, wasm-opt
//   node scripts/build.mjs --dev    # what a dev server rebuilds on every edit: no LTO, no wasm-opt
//
// The examples' dev server runs it on every Rust edit (`scripts/vite-wasm.ts`). Needs the
// `wasm32-unknown-unknown` target (rust-toolchain.toml lists it) and wasm-bindgen-cli at the
// version `wasm/Cargo.toml` pins:
//   cargo install wasm-bindgen-cli --version 0.2.121
// `WASM_BINDGEN` names the CLI when the one on PATH is another version.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
/** This package's own module: every pointer the page does not paint is the plain dot. */
export const OWN_CRATE = join(root, 'wasm');
export const OWN_DIST = join(root, 'wasm', 'pkg');
const PINNED = '0.2.121';
/** The name every module is bound under, whichever crate it was built from, which is what
 *  `web/index.ts` imports. */
const OUT_NAME = 'drawzee_web';

/** Windows refuses a command line past 32K characters, and `web-sys` with this crate's
 *  features is one. Cargo passes rustc an argument file when the line is too long; a
 *  `RUSTC_WRAPPER` (CI's sccache) spawns rustc itself with the whole line and fails with
 *  "The filename or extension is too long". So no wrapper here, on Windows. */
const env = process.platform === 'win32' ? { ...process.env, RUSTC_WRAPPER: '' } : process.env;

function run(cmd, args, cwd) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, args, { stdio: 'inherit', cwd, env });
    child.on('error', fail);
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`${cmd} exited with ${code}`))));
  });
}

function bindgen() {
  const found = [process.env.WASM_BINDGEN, 'wasm-bindgen', join(homedir(), '.cargo', 'bin', 'wasm-bindgen')].filter(Boolean).find((cli) => {
    try {
      return execFileSync(cli, ['--version'], { encoding: 'utf8' }).trim().endsWith(PINNED);
    } catch {
      return false;
    }
  });
  if (!found) {
    throw new Error(
      `drawzee: wasm-bindgen ${PINNED} not found. Install it with\n` +
        `  cargo install wasm-bindgen-cli --version ${PINNED}\n` +
        'or name one with WASM_BINDGEN.',
    );
  }
  return found;
}

/** Where cargo builds `crate`: its workspace's target directory, which is the crate's own only
 *  when it is a workspace of its own (an app's), and honours `CARGO_TARGET_DIR`. */
function targetOf(crate) {
  const meta = execFileSync('cargo', ['metadata', '--format-version', '1', '--no-deps'], { cwd: crate, encoding: 'utf8', env });
  return JSON.parse(meta).target_directory;
}

/** The file cargo names a crate's module after: its package name, as an identifier. */
function artifactOf(crate) {
  const name = /^name\s*=\s*"([^"]+)"/m.exec(readFileSync(join(crate, 'Cargo.toml'), 'utf8'))?.[1];
  if (!name) throw new Error(`drawzee: no package name in ${crate}/Cargo.toml`);
  return `${name.replaceAll('-', '_')}.wasm`;
}

/**
 * Build `crate` (this package's own, or an app's over `drawzee-web`) into `dist`. `dev` trades
 * size and speed for a quick rebuild. Whether `dist` changed.
 */
export async function build({ dev = false, crate = OWN_CRATE, dist = OWN_DIST } = {}) {
  crate = resolve(crate);
  dist = resolve(dist);
  const profile = dev ? 'web-dev' : 'release';
  await run('cargo', ['build', '--profile', profile, '--target', 'wasm32-unknown-unknown'], crate);
  const target = targetOf(crate);
  const built = join(target, 'wasm32-unknown-unknown', profile, artifactOf(crate));
  /** What was bound last: the module's profile and when cargo wrote it. */
  const stamp = join(dist, '.built');
  const now = `${profile}:${statSync(built).mtimeMs}`;
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === now) return false;
  mkdirSync(dist, { recursive: true });
  await run(bindgen(), [built, '--out-dir', dist, '--out-name', OUT_NAME, '--target', 'web'], crate);
  if (!dev) {
    const bound = join(dist, `${OUT_NAME}_bg.wasm`);
    // The features are the ones rustc's wasm32 target emits by default.
    await run(
      'wasm-opt',
      [
        '-Oz',
        '--enable-bulk-memory',
        '--enable-nontrapping-float-to-int',
        '--enable-sign-ext',
        '--enable-mutable-globals',
        '--enable-reference-types',
        '--enable-multivalue',
        bound,
        '-o',
        bound,
      ],
      crate,
    ).catch(() => console.warn('drawzee: no wasm-opt, so the module ships unoptimised (brew install binaryen)'));
  }
  unbindDefault(join(dist, `${OUT_NAME}.js`));
  const wasm = readFileSync(join(dist, `${OUT_NAME}_bg.wasm`));
  writeFileSync(join(dist, `${OUT_NAME}_inline.js`), `export default ${JSON.stringify(wasm.toString('base64'))};\n`);
  writeFileSync(stamp, now);
  return true;
}

/** The bindings' own fallback, a URL beside them, taken out: the page always hands the module
 *  its wasm (`web/index.ts`), and a bundler that saw `new URL(…, import.meta.url)` would ship a
 *  second copy of it that nothing loads. */
function unbindDefault(glue) {
  const fallback = `new URL('${OUT_NAME}_bg.wasm', import.meta.url)`;
  const source = readFileSync(glue, 'utf8');
  if (!source.includes(fallback)) throw new Error(`drawzee: ${glue} no longer falls back to ${fallback}; check the wasm-bindgen output`);
  writeFileSync(glue, source.replace(fallback, `(() => { throw new Error('drawzee: the module was handed no wasm'); })()`));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  build({ dev: process.argv.includes('--dev') }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
