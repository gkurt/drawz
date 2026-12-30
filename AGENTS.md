# AGENTS.md

drawz is a collaborative drawing engine (TypeScript, `src/`) and its ink renderer (Rust,
`crates/`), which paints natively on Skia or, compiled to wasm (`wasm/`, `web/`), straight onto
a page's canvas. `dom/` and `react/` are an optional ready surface; `toolbar/`, `react/toolbar.tsx`
and the shadcn registry (`registry/`) are the toolbar over it, model, unstyled parts and styled
items. README.md
has the layout and the extension points.

## Commands

```bash
bun run test       # Run all TypeScript tests
bun check          # Type check (Bun's built-in checker, same errors as TypeScript 7 tsc)
bun fmt            # Format (Bun's built-in formatter)
bun run lint       # Lint + format check
bun run fix        # Lint autofix + format
bun run checks     # Everything: lint + type check + test
bun run build      # The package into dist/ (wasm module, then tsdown)
bun run build:wasm # Only the ink module, into wasm/pkg/, for the tests and examples
bun scripts/consumers/check.ts  # The packed package in bare Vite + webpack apps, in Chromium
cargo test         # The Rust half
cargo test -p drawz --no-default-features  # The crate without Skia
bun run --cwd examples/basic dev                  # The example, on port 36591
bun dev                                           # The homepage demoing every feature, on port 36592
bun run --cwd examples/shadcn dev                 # The shadcn registry items in a Tailwind app, on port 36593
```

Prefer these commands over ad-hoc ones. `bun check` and `bun fmt` are Bun built-ins,
not scripts — never add a `check` or `fmt` script, it would shadow them. Before
finishing, run `bun run fix` then `bun run checks` — the linter, formatter and type
checker own all mechanical style rules. Fix the code; don't disable rules. **Bun**,
never npm or pnpm. `cargo fmt` formats the Rust.

## Standing decisions (the owner's)

- **Releases go through Tegami** (`scripts/tegami.mts`, `.github/workflows/release.yml`): a
  change that ships gets a `.tegami/` entry (the `changelog` skill), and the npm package and
  the four crates publish together at one version from CI. Never publish by hand, never bump
  a `version` yourself.
- **Nothing here names an app that uses it**, the one it was extracted from included, or leans
  on its vocabulary: say "the user", "the app", "an export". Every app is one consumer among
  others. What only an embedding app can do goes through `ControllerHooks` (or a `drawz/dom` option) with a
  sensible web default, never an import of the app's code. That includes taste: colours,
  faces and the palette come from `setLook` and `ControllerHooks.palette`, never a constant
  a renderer or chrome reads directly.
- **Backwards compatibility is not a constraint** yet: rename APIs and formats freely. The
  saved format is `drawz/scene@1`, written by `serializeDocument` as JSON or kept inside an
  SVG of the drawing (`embedDocument`); `parseDocument` reads both.
- **Pointers paint natively.** drawz keeps every pointer's history and draws unknown kinds
  as a dot; an app paints its own through `pointerStyle`, a crate over `drawz-web` calling
  `paint_pointers_with` (built by the app, handed over with `configureInk({ bindings, wasm })`), and
  `setPointerPainter` for what only the page can paint.
- `crates/draw` is the only ink renderer. A browser gets it as wasm over its own canvas,
  never Skia. A mark is painted through `Paint` (`crates/canvas`), so the same code writes
  an SVG (`render/svg.rs`); what needs pixels reaches them through `Paint::raster`. It is
  behind the `render` feature: nothing outside `render/` and `export.rs` may use `drawz-canvas`.

## Working here

- **The TypeScript and Rust twins are held together by fixtures.** `src/render/parity.*`
  and `src/model/scene.*` are written by their `*.gen.ts` (`bun run src/render/parity.fixtures.gen.ts`)
  and asserted on both sides. A failing side means they drifted: port the change, never
  regenerate to make a test pass. `src/render/golden/` holds reference pictures the same way.
  The formatter skips the generated JSON so a regeneration diffs only what changed.
- **The package ships built code that needs nothing from an app's toolchain.** JavaScript and
  types from tsdown (`dist/`), the sources only behind the `drawz@dev` condition, the ink
  module built and inlined (`configureInk` for a file or an app's own build). No bundler
  plugin, no Rust, no `?url`. `scripts/package.test.ts` holds the shape;
  `scripts/consumers/check.ts` proves it in a bare Vite and webpack app before a release.

- **The registry's items are copied into apps.** They import each other at
  `@/components/drawz/*`, where `shadcn add` puts them (each file's `target` in
  `registry.json`), and `@/lib/utils` for `cn`. `examples/shadcn` and `examples/home` map
  both, and their tsconfigs are how they are type checked (`bun run checks` runs them). An
  item sends every change through `drawz/react/toolbar`, never the controller, so the bars
  hear it; a page that calls the controller itself refreshes the model. A popover of the
  selection bar closes through `useCloseOnSurfacePress` (a `HoldPopover`'s through
  `onOutsidePress={useSwallowSurfacePress()}`), so the press that dismisses it never
  reaches the drawing, unless it takes hold of the selection; never a backdrop, which would block the rest of the app. What only the
  app can do (sample the screen, keep colours, read its clipboard, mark floating layers) and
  every word an item shows come from `ToolbarProvider` through hooks, never hardcoded in an
  item.

## Code style

- Comments say why, never what or how: the reason, the hazard, the constraint. No history,
  dates, measurements, emoji, bold or banners. Under two lines unless it is a public API.
- TypeScript strict (`erasableSyntaxOnly`: no parameter properties, no enums). Rust
  clippy-clean.
- A test verifies a rule, never a value: what the code derives from its input, an invariant,
  or a format something else depends on.
- Prefer colocation. Prefer early returns and guard clauses over nested conditionals.
- Check for existing utilities before creating new ones. Avoid duplication.
- Remove dead and commented-out code; don't preserve old APIs unless asked.
- When moving code, don't leave a re-export behind. Update every importer and delete the old
  definition, so there is a single source of truth.
- Line endings are LF, on every OS. Scripts that write files must write LF too.

## Commits

Commit after each milestone: once a coherent step works and `bun run checks`
passes, commit it before starting the next one. Don't save everything for a single
commit at the end.

Prefer committing on the currently checked out branch, unless specified otherwise.

## Documentation

When changing user-facing APIs, update all relevant docs in the same change:
README.md and AGENTS.md. Documentation must not go stale.
