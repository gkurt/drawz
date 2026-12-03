/**
 * The package as an app gets it: packed, installed from the tarball into a bare Vite app and a
 * bare webpack app (no Rust, no plugin, no config for drawzee), built, and each page loaded in
 * Chromium, where the ink module must load. `bun run build` first.
 *
 *   bun scripts/consumers/check.ts
 */
import { cpSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const ROOT = resolve(import.meta.dir, '../..');
const HERE = import.meta.dir;

function run(cmd: string[], cwd: string): void {
  const result = Bun.spawnSync(cmd, { cwd, stdout: 'inherit', stderr: 'inherit', env: { ...process.env, NO_COLOR: '1' } });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(' ')} exited with ${result.exitCode} in ${cwd}`);
}

const work = mkdtempSync(join(tmpdir(), 'drawzee-consumers-'));
// `--ignore-scripts`: the package was just built; packing must not build it again.
run(['npm', 'pack', '--ignore-scripts', '--pack-destination', work], ROOT);
const tarball = join(
  work,
  readdirSync(work).find((f) => f.endsWith('.tgz'))!,
);

/** Each app's pages, and for each whether it may fetch the inlined copy. */
const apps = [
  {
    name: 'vite',
    deps: ['vite@8'],
    build: ['bunx', 'vite', 'build'],
    out: 'dist',
    pages: [
      { path: '/', inline: true },
      { path: '/file.html', inline: false },
    ],
  },
  {
    name: 'webpack',
    deps: ['webpack@5', 'webpack-cli@7'],
    build: ['bunx', 'webpack', '--config', 'webpack.config.mjs'],
    out: 'dist',
    pages: [{ path: '/', inline: true }],
  },
];

const browser = await chromium.launch();
const failures: string[] = [];
try {
  for (const app of apps) {
    const dir = join(work, app.name);
    cpSync(join(HERE, app.name), dir, { recursive: true });
    cpSync(join(HERE, 'page.js'), join(dir, 'page.js'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `consumer-${app.name}`, private: true, type: 'module' }));
    run(['npm', 'install', '--no-audit', '--no-fund', tarball, ...app.deps], dir);
    run(app.build, dir);
    const out = join(dir, app.out);
    if (app.name === 'webpack') cpSync(join(dir, 'index.html'), join(out, 'index.html'));
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        return new Response(Bun.file(join(out, path === '/' ? 'index.html' : path)));
      },
    });
    try {
      for (const { path, inline } of app.pages) {
        const page = await browser.newPage();
        const errors: string[] = [];
        const fetched: string[] = [];
        /** The inlined copy, by its size: a bundler renames its chunk (webpack's `267.js`). */
        let inlined = false;
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('request', (req) => fetched.push(new URL(req.url()).pathname));
        page.on('response', async (res) => {
          if (!res.url().endsWith('.js')) return;
          const body = await res.body().catch(() => null);
          if (body && body.length > 400_000) inlined = true;
        });
        await page.goto(new URL(path, server.url).href);
        await page.waitForFunction(() => document.title !== 'ink: loading', null, { timeout: 30_000 });
        const title = await page.title();
        const wasmFile = fetched.some((f) => f.endsWith('.wasm'));
        console.log(
          `${app.name} ${path}: ${title}; inline chunk ${inlined ? 'fetched' : 'not fetched'}, .wasm ${wasmFile ? 'fetched' : 'not fetched'}${errors.length > 0 ? ` (${errors.join('; ')})` : ''}`,
        );
        if (title !== 'ink: loaded') failures.push(`${app.name} ${path}: ${title}`);
        if (inlined !== inline || wasmFile === inline) failures.push(`${app.name} ${path}: loaded the wrong copy of the wasm`);
        await page.close();
      }
    } finally {
      void server.stop(true);
    }
  }
} finally {
  await browser.close();
}
if (failures.length > 0) {
  console.error(`An app could not load the ink module:\n${failures.join('\n')}`);
  process.exit(1);
}
