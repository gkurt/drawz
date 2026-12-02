# AGENTS.md

drawzee is a collaborative drawing engine (TypeScript, `src/`) and its ink renderer (Rust,
`crates/`), which paints natively on Skia or, compiled to wasm (`wasm/`, `web/`), straight onto
a page's canvas. `dom/` and `react/` are an optional ready surface with no toolbar. README.md
has the layout and the extension points.

## Standing decisions (the owner's)

- **Never publish** to npm or crates.io until the owner says so. `private: true` stays.
- **Nothing here names Drasyn**, the app it was extracted from, or leans on its vocabulary:
  say "the user", "the app", "an export". Drasyn is one consumer among others. What only an
  embedding app can do goes through `ControllerHooks` (or a `drawzee/dom` option) with a
  sensible web default, never an import of the app's code.
- **Backwards compatibility is not a constraint** yet: rename APIs and formats freely. The
  saved format is `drawzee/scene@1`.
- **Pointers paint natively.** drawzee keeps every pointer's history and draws unknown kinds
  as a dot; an app paints its own through `pointerStyle`, a crate over `drawzee-web` calling
  `paint_pointers_with` (built with `drawzee({ crate })` from `drawzee/vite`), and
  `setPointerPainter` for what only the page can paint.
- `crates/draw` is the only ink renderer. A browser gets it as wasm over its own canvas,
  never Skia.

## Working here

- **Bun**, never npm or pnpm. `bun install`, `bun run typecheck`, `bun test`,
  `bun run build` (the wasm into `dist/`), `cargo test --manifest-path crates/Cargo.toml`.
  The example runs with `bun run --cwd examples/basic dev` (port 36591).
- **Never run a TypeScript formatter** (prettier, biome, dprint): the code is laid out by
  hand. `cargo fmt` is fine for Rust.
- **The TypeScript and Rust twins are held together by fixtures.** `src/render/parity.*`
  and `src/model/scene.*` are written by their `*.gen.ts` (`bun run src/render/parity.fixtures.gen.ts`)
  and asserted on both sides. A failing side means they drifted: port the change, never
  regenerate to make a test pass. `src/render/golden/` holds reference pictures the same way.
- **`drawzee/vite` must run `enforce: "pre"`**: without it Vite's resolver wins and an app
  silently bundles this package's plain module instead of its own crate's.

## Code style

- Comments say why, never what or how: the reason, the hazard, the constraint. No history,
  dates, measurements, emoji, bold or banners. Under two lines unless it is a public API.
- TypeScript strict (`erasableSyntaxOnly`: no parameter properties, no enums). Rust
  clippy-clean.
- A test verifies a rule, never a value: what the code derives from its input, an invariant,
  or a format something else depends on.
