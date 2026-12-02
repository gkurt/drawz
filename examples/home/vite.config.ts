import react from '@vitejs/plugin-react';
import { drawzee } from 'drawzee/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // Relative, so the build serves from any path: GitHub Pages puts it under `/drawzee/`.
  base: './',
  plugins: [react(), drawzee()],
});
