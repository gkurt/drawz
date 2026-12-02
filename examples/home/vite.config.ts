import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { drawzee } from 'drawzee/vite';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // Relative, so the build serves from any path: GitHub Pages puts it under `/drawzee/`.
  base: './',
  plugins: [react(), tailwindcss(), drawzee()],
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
