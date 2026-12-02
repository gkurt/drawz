import react from '@vitejs/plugin-react';
import { drawzee } from 'drawzee/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), drawzee()],
});
