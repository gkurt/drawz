import wasm from 'drawzee/drawzee_web_bg.wasm?url';
// The wasm served as a file of its own, as an app does to keep the inlined copy off its page.
import { configureInk } from 'drawzee/web';

// As a promise, as an app that resolves its URL lazily hands it over.
configureInk({ wasm: Promise.resolve(wasm) });
await import('./page.js');
