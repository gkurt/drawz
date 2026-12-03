// The package as it is published: every entry bundled to ESM with its types into `dist/`,
// the ink module's bindings and its inlined wasm as chunks of their own that `drawzee/web`
// imports only when it loads the module. `scripts/build-package.ts` builds the wasm first.
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    web: 'web/index.ts',
    dom: 'dom/index.ts',
    edges: 'edges/index.ts',
    backdrop: 'backdrop/index.ts',
    toolbar: 'toolbar/index.ts',
    'react/index': 'react/index.tsx',
    'react/threads': 'react/threads.tsx',
    'react/toolbar': 'react/toolbar.tsx',
  },
  format: 'esm',
  platform: 'browser',
  dts: true,
  clean: true,
  sourcemap: true,
  copy: [{ from: 'wasm/pkg/drawzee_web_bg.wasm', to: 'dist' }],
});
