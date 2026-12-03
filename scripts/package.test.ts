// What the published package is: every entry built into `dist/` (JavaScript and its types) by
// tsdown, its source behind the `drawzee@dev` condition, and no Rust: an app needs no toolchain
// to load the ink module, which is built and inlined. `bun run build` and the consumer check in
// CI (`scripts/consumers/`) prove the built files themselves.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  files: string[];
  exports: Record<string, string | Record<string, string>>;
};
const tsdown = readFileSync(join(ROOT, 'tsdown.config.ts'), 'utf8');

describe('the published package', () => {
  const entries = Object.entries(pkg.exports).filter((entry): entry is [string, Record<string, string>] => typeof entry[1] === 'object');

  test('builds every entry: its source in development, its JavaScript and types from dist/', () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, entry] of entries) {
      const dev = entry['drawzee@dev'];
      const shape = {
        name,
        dev: dev !== undefined && existsSync(join(ROOT, dev)),
        built: tsdown.includes(`'${dev?.replace(/^\.\//, '')}'`),
        types: entry.types?.startsWith('./dist/') && entry.types.endsWith('.d.ts'),
        default: entry.default?.startsWith('./dist/') && entry.default.endsWith('.js'),
        order: Object.keys(entry).join(','),
      };
      expect(shape).toEqual({ name, dev: true, built: true, types: true, default: true, order: 'drawzee@dev,types,default' });
    }
  });

  test('ships the wasm as a file for an app that serves it itself', () => {
    expect(pkg.exports['./drawzee_web_bg.wasm']).toBe('./dist/drawzee_web_bg.wasm');
  });

  test('ships no Rust and no TypeScript source', () => {
    for (const file of pkg.files) {
      expect({ file, source: /^(src|web|dom|edges|backdrop|toolbar|react|wasm|scripts)\b|Cargo|crates\/[^/]+\/src/.test(file) }).toEqual({
        file,
        source: false,
      });
    }
    expect(pkg.files).toContain('dist');
  });
});
