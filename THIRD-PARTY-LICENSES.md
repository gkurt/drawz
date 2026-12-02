# Third-party licenses

| Component                                                                                                                | License                                              | What for                                            |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | --------------------------------------------------- |
| **Skia**, through `skia-safe` / `skia-bindings` (<https://github.com/rust-skia/rust-skia>)                               | BSD-3-Clause (Skia), MIT (the bindings)              | the rasterizer `crates/canvas` paints onto natively |
| ├ **HarfBuzz**, Skia's `textlayout` feature                                                                              | MIT (Old)                                            | text shaping                                        |
| ├ **ICU** and its data, the same feature                                                                                 | Unicode-3.0                                          | the segmentation and bidi HarfBuzz runs on          |
| **perfect-freehand** 1.2.3, © 2021 Stephen Ruiz Ltd, ported by hand to `crates/draw/src/render/freehand.rs`              | MIT                                                  | the outline around freehand ink                     |
| **wuff**, through `brotli-decompressor` (<https://github.com/nicoburns/wuff>)                                            | MIT (wuff), BSD-3-Clause / MIT (brotli-decompressor) | unpacks the bundled WOFF2 face for Skia             |
| **Patrick Hand** (Patrick Wagesreiter), `fonts/PatrickHand-Regular.woff2`, embedded by `crates/draw/src/render/fonts.rs` | SIL Open Font License 1.1 (`fonts/OFL.txt`)          | the handwriting face of text marks                  |
