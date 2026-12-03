// An app's Vite config with nothing for drawzee in it: two pages, the inlined wasm and the
// wasm as a file.
export default {
  build: { rollupOptions: { input: { index: 'index.html', file: 'file.html' } } },
};
