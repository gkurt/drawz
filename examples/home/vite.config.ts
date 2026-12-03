import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
// oxlint-disable-next-line no-restricted-imports -- the repo's dev loop, outside any package on purpose (never shipped)
import { drawzeeDev } from '../../scripts/vite-wasm.ts';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // Relative, so the build serves from any path: GitHub Pages puts it under `/drawzee/`.
  base: './',
  plugins: [react(), tailwindcss(), drawzeeDev()],
  resolve: {
    // The registry's components, where `shadcn add` would put them.
    alias: {
      '@/components/drawzee': here('../../registry/drawzee'),
      '@/components/ui': here('src/components/ui'),
      '@/lib': here('src/lib'),
    },
    // The registry lives outside this app, so its imports must resolve from here.
    dedupe: ['react', 'react-dom', 'drawzee', '@base-ui/react', 'lucide-react'],
  },
});
