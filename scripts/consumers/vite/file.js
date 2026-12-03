import wasm from 'drawzee/drawzee_web_bg.wasm?url';
// The wasm served as a file of its own, as an app does to keep the inlined copy off its page.
import { configureInk } from 'drawzee/web';

configureInk({ wasm });
await import('./page.js');
