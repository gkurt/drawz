// The one `?url` import this package makes, declared by its own name: a bare `*?url` would
// collide with `vite/client`'s in an app that loads both.
declare module '*/drawzee_web_bg.wasm?url' {
  const url: string;
  export default url;
}
