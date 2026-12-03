// What the published package holds: an app type-checks these sources from `node_modules`,
// where this repo's `allowJs` does not reach, so every JavaScript file a shipped source imports
// needs its declaration shipped beside it.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Glob } from 'bun';

const ROOT = resolve(import.meta.dir, '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { files: string[] };
const shipped = pkg.files.filter((f) => !f.startsWith('!'));
const SOURCE_DIRS = shipped.filter((f) => /^[a-z]+$/.test(f) && existsSync(join(ROOT, f)));

/** Whether `files` ships `path` (a path from the root): listed itself or under a listed folder. */
function ships(path: string): boolean {
  return shipped.some((f) => path === f || path.startsWith(`${f}/`));
}

/** Every `.js`/`.mjs` a shipped TypeScript source imports, as a path from the root. */
function importedScripts(): string[] {
  const out = new Set<string>();
  const specifier = /(?:from|import)\s*\(?\s*['"]([^'"]+\.m?js)['"]/g;
  for (const dir of SOURCE_DIRS) {
    for (const file of new Glob('**/*.{ts,tsx}').scanSync(join(ROOT, dir))) {
      if (/\.(test|gen)\.tsx?$/.test(file)) continue;
      const path = join(ROOT, dir, file);
      for (const [, spec] of readFileSync(path, 'utf8').matchAll(specifier)) {
        if (!spec) continue;
        // `#x` is `./x` from the root (`imports`); `../dist/` is built, never shipped.
        const target = spec.startsWith('#') ? join(ROOT, spec.slice(1)) : spec.startsWith('.') ? resolve(dirname(path), spec) : null;
        if (!target || relative(ROOT, target).startsWith('dist/')) continue;
        out.add(relative(ROOT, target));
      }
    }
  }
  return [...out];
}

describe('the published package', () => {
  test('ships a declaration beside every script a shipped source imports', () => {
    const scripts = importedScripts();
    expect(scripts).toContain('scripts/build.mjs');
    for (const script of scripts) {
      const declaration = script.replace(/\.mjs$/, '.d.mts').replace(/\.js$/, '.d.ts');
      expect({ script, ships: ships(script) }).toEqual({ script, ships: true });
      expect({ declaration, exists: existsSync(join(ROOT, declaration)) }).toEqual({ declaration, exists: true });
      expect({ declaration, ships: ships(declaration) }).toEqual({ declaration, ships: true });
    }
  });
});
