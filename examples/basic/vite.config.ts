import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { drawzee } from 'drawzee/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), drawzee()],
  build: {
    rollupOptions: { input: { index: resolve(__dirname, 'index.html'), react: resolve(__dirname, 'react.html') } },
  },
});
