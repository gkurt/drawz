// An app's webpack config with nothing for drawzee in it.
import { fileURLToPath } from 'node:url';

export default {
  mode: 'production',
  entry: './page.js',
  output: { path: fileURLToPath(new URL('dist', import.meta.url)), clean: true },
  performance: { hints: false },
};
