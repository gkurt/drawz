import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
// oxlint-disable-next-line no-restricted-imports -- the repo's dev loop, outside any package on purpose (never shipped)
import { drawzeeDev } from '../../scripts/vite-wasm.ts';

export default defineConfig({
  plugins: [react(), drawzeeDev()],
  build: {
    rollupOptions: { input: { index: resolve(__dirname, 'index.html'), react: resolve(__dirname, 'react.html') } },
  },
});
