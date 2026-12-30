//! The renderer against its recorded pictures: the scenes in
//! `src/render/golden/scenes.json` (authored by `golden.gen.ts`), painted here by
//! [`draw_scene`] and compared with what this renderer painted of them when the pictures were
//! last recorded ([`write_the_goldens`], which `golden.gen.ts` runs). This renderer is the
//! reference now: every surface paints with it, a page's through `drawz`.
//!
//! A failure means the renderer moved. Read the pictures this writes (the path is in the
//! failure): if the change was meant, record the pictures again and say so in the commit;
//! never record them to make a failure go away unread.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use drawz_canvas::canvas2d::Canvas2d;
use drawz_canvas::skia_safe::{self, Data, EncodedImageFormat, Image};
use serde::Deserialize;

use crate::model::shapes::{text_face_of, Geometry, Shape, ShapeType};
use crate::render::fonts::load_text_font;
use crate::render::measure::{baseline_offset, text_font, text_layout};
use crate::render::mosaic::{Backdrop, MosaicSource};
use crate::render::renderer::{draw_scene, ClipRect, ShapeClip};
use crate::render::viewport::viewport_for_rect;

#[derive(Deserialize)]
struct Fixture {
    backdrop: String,
    scenes: Vec<Scene>,
    layouts: Vec<Layout>,
}

/// Where the TypeScript side lays one text shape's writing out.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layout {
    id: String,
    pose: [f64; 6],
    w: f64,
    h: f64,
    font_size: f64,
    baseline: f64,
}

#[derive(Deserialize)]
struct Scene {
    why: String,
    name: String,
    width: i32,
    height: i32,
    dpr: i32,
    shapes: Vec<Shape>,
    mosaic: String,
    #[serde(default)]
    clips: Option<HashMap<String, Vec<Clip>>>,
}

#[derive(Deserialize)]
struct Clip {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn fixture() -> Fixture {
    serde_json::from_str(
        &std::fs::read_to_string(dir().join("scenes.json")).expect("the golden scenes"),
    )
    .expect("the scenes read as shapes")
}

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/render/golden")
}

fn decode(file: &str) -> Image {
    let bytes = std::fs::read(dir().join(file)).unwrap_or_else(|e| panic!("{file}: {e}"));
    Image::from_encoded(Data::new_copy(&bytes)).unwrap_or_else(|| panic!("{file} decodes"))
}

/// A picture as premultiplied BGRA, the way a canvas holds it.
fn pixels_of(image: &Image) -> Vec<u8> {
    let (w, h) = (image.width(), image.height());
    let mut c = Canvas2d::new(w, h);
    c.set_composite("copy");
    c.draw_image(
        image, 0.0, 0.0, w as f64, h as f64, 0.0, 0.0, w as f64, h as f64,
    );
    c.pixels_premul()
}

struct Picture(Image);

impl Backdrop for Picture {
    fn paint(&mut self, ctx: &mut Canvas2d) -> bool {
        // In CSS px under the surface's own density, as a page's backdrop draws it.
        let t = ctx.get_transform();
        let (w, h) = ctx.size();
        let (iw, ih) = (self.0.width() as f64, self.0.height() as f64);
        ctx.draw_image(
            &self.0,
            0.0,
            0.0,
            iw,
            ih,
            0.0,
            0.0,
            w as f64 / t[0],
            h as f64 / t[3],
        );
        true
    }
}

fn render(scene: &Scene, backdrop: &Image, pictures: &HashMap<String, Image>) -> Canvas2d {
    let mut ctx = Canvas2d::new(scene.width * scene.dpr, scene.height * scene.dpr);
    ctx.scale(scene.dpr as f64, scene.dpr as f64);
    let v = viewport_for_rect(0.0, 0.0, scene.width as f64);
    let mut picture = Picture(backdrop.clone());
    let mosaic = match scene.mosaic.as_str() {
        "punch" => MosaicSource::Punch,
        "backdrop" => MosaicSource::Backdrop(&mut picture),
        _ => MosaicSource::Neutral,
    };
    let mut images =
        |g: &Geometry| -> Option<Image> { g.src.as_ref().and_then(|s| pictures.get(s)).cloned() };
    let clip_of = |s: &Shape| -> Option<ShapeClip> {
        let clips = scene.clips.as_ref()?.get(&s.id)?;
        Some(
            clips
                .iter()
                .map(|c| ClipRect {
                    x: c.x,
                    y: c.y,
                    w: c.w,
                    h: c.h,
                })
                .collect(),
        )
    };
    draw_scene(
        &mut ctx,
        &v,
        &scene.shapes,
        Some(&mut images),
        mosaic,
        Some(&clip_of),
        None,
        None,
    );
    ctx
}

/// How far two pictures are apart: how many pixels have nothing within `reach` of them in the
/// other picture that is within [`OFF`] of them, and the largest difference anywhere.
struct Distance {
    off: usize,
    total: usize,
    worst: u8,
}

/// A channel difference past which a pixel counts as different rather than antialiased
/// differently: 1/8 of the range.
const OFF: u8 = 32;

/// How far, in device pixels, a pixel of writing may look for its match in the other picture.
///
/// Writing is not held to the pixel: the pictures are recorded on one machine, and writing
/// set in a system face is set in whatever that face is on the machine comparing. What that
/// cannot explain — a glyph misplaced further, a wrong size, a missing line — still counts.
/// Measured widths are held exactly, by `measure_text`'s own test.
const WRITING_REACH: i32 = 2;

fn distance(ours: &[u8], theirs: &[u8], w: i32, h: i32, reach: i32) -> (Distance, Vec<u8>) {
    let at = |px: &[u8], x: i32, y: i32| -> [u8; 4] {
        let i = ((y * w + x) * 4) as usize;
        [px[i], px[i + 1], px[i + 2], px[i + 3]]
    };
    let far = |a: [u8; 4], b: [u8; 4]| {
        a.iter()
            .zip(b)
            .map(|(x, y)| x.abs_diff(y))
            .max()
            .unwrap_or(0)
    };
    // Whether `px` has something within `REACH` of (x, y) that is close to `want`.
    let near = |px: &[u8], x: i32, y: i32, want: [u8; 4]| {
        (-reach..=reach).any(|dy| {
            (-reach..=reach).any(|dx| {
                let (nx, ny) = (x + dx, y + dy);
                nx >= 0 && ny >= 0 && nx < w && ny < h && far(at(px, nx, ny), want) <= OFF
            })
        })
    };
    let mut d = Distance {
        off: 0,
        total: (w * h) as usize,
        worst: 0,
    };
    let mut diff = vec![0u8; ours.len()];
    for y in 0..h {
        for x in 0..w {
            let (a, b) = (at(ours, x, y), at(theirs, x, y));
            let apart = far(a, b);
            d.worst = d.worst.max(apart);
            let off = apart > OFF && !(near(theirs, x, y, a) && near(ours, x, y, b));
            if off {
                d.off += 1;
            }
            // Red where they differ past reach, amber where only within it, over a faint copy of ours.
            let o = ((y * w + x) * 4) as usize;
            diff[o] = a[0] / 4;
            diff[o + 1] = (a[1] / 4).max(if apart > OFF && !off { 90 } else { 0 });
            diff[o + 2] = (a[2] / 4).max(if off {
                255
            } else if apart > OFF {
                180
            } else {
                0
            });
            diff[o + 3] = 255;
        }
    }
    (d, diff)
}

fn save(pixels: &[u8], w: i32, h: i32, path: &Path) {
    let info = skia_safe::ImageInfo::new(
        (w, h),
        skia_safe::ColorType::BGRA8888,
        skia_safe::AlphaType::Premul,
        None,
    );
    let image =
        skia_safe::images::raster_from_data(&info, Data::new_copy(pixels), (w * 4) as usize)
            .expect("an image of the pixels");
    let png = image
        .encode(None, EncodedImageFormat::PNG, None)
        .expect("a PNG");
    std::fs::write(path, png.as_bytes()).expect("written");
}

/// Records every scene's picture beside it. Not a test: `golden.gen.ts` runs it, after
/// writing the scenes, to say this renderer's pictures are the ones to hold it to.
#[test]
#[ignore = "records the goldens; run by golden.gen.ts"]
fn write_the_goldens() {
    assert!(load_text_font(), "the bundled face registers");
    let fixture = fixture();
    let backdrop = decode(&fixture.backdrop);
    let pictures: HashMap<String, Image> = ["picture.png"]
        .into_iter()
        .map(|f| (f.to_string(), decode(f)))
        .collect();
    for scene in &fixture.scenes {
        let mut ours = render(scene, &backdrop, &pictures);
        let (w, h) = ours.size();
        save(
            &ours.pixels_premul(),
            w,
            h,
            &dir().join(format!("{}.png", scene.name)),
        );
    }
}

#[test]
fn every_scene_paints_its_recorded_picture() {
    assert!(load_text_font(), "the bundled face registers");
    let fixture = fixture();
    let backdrop = decode(&fixture.backdrop);
    let pictures: HashMap<String, Image> = ["picture.png"]
        .into_iter()
        .map(|f| (f.to_string(), decode(f)))
        .collect();
    let out = std::env::temp_dir().join("drawz-golden");
    std::fs::create_dir_all(&out).unwrap();
    let mut failures = Vec::new();
    for scene in &fixture.scenes {
        let mut ours = render(scene, &backdrop, &pictures);
        let theirs = pixels_of(&decode(&format!("{}.png", scene.name)));
        let (w, h) = ours.size();
        let ours = ours.pixels_premul();
        assert_eq!(
            ours.len(),
            theirs.len(),
            "{}: the golden is another size",
            scene.name
        );
        // A scene with no writing in it is held to the pixel.
        let writing = scene
            .shapes
            .iter()
            .any(|s| matches!(s.kind, ShapeType::Text | ShapeType::Counter));
        let reach = if writing { WRITING_REACH } else { 0 };
        let (d, diff) = distance(&ours, &theirs, w, h, reach);
        save(&ours, w, h, &out.join(format!("{}.ours.png", scene.name)));
        save(&diff, w, h, &out.join(format!("{}.diff.png", scene.name)));
        let share = d.off as f64 / d.total as f64;
        println!(
            "{}: {} of {} pixels off ({:.4}%), worst {}",
            scene.name,
            d.off,
            d.total,
            share * 100.0,
            d.worst
        );
        let allowed = if writing { MAX_WRITING_OFF_SHARE } else { 0.0 };
        if share > allowed {
            failures.push(format!(
                "{} ({}): {:.3}% off",
                scene.name,
                scene.why,
                share * 100.0
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "painted unlike the recorded pictures — see {}:\n{}",
        out.display(),
        failures.join("\n")
    );
}

/// The share of a scene with writing in it that may differ past [`OFF`] and
/// [`WRITING_REACH`], for writing set in another machine's faces. Every piece of writing in
/// the scene moved 3px scores 1.1%, so one line moved scores past this; the layout itself is
/// held in numbers by the test below.
const MAX_WRITING_OFF_SHARE: f64 = 0.002;

/// Layout is decided in numbers, held to the TypeScript side's: the controller still lays
/// writing out there (to hit it, to edit it), so the two must agree on the fitted size, the
/// frame, and the first baseline.
#[test]
fn every_text_is_laid_out_where_the_typescript_twin_lays_it() {
    assert!(load_text_font(), "the bundled face registers");
    let fixture = fixture();
    let shapes: HashMap<&str, &Shape> = fixture
        .scenes
        .iter()
        .flat_map(|s| &s.shapes)
        .map(|s| (s.id.as_str(), s))
        .collect();
    assert!(!fixture.layouts.is_empty());
    let mut ctx = Canvas2d::new(1, 1);
    for theirs in &fixture.layouts {
        let shape = shapes[theirs.id.as_str()];
        let ours = text_layout(&mut ctx, shape);
        ctx.set_font(&text_font(ours.font_size, text_face_of(&shape.style)));
        let baseline = baseline_offset(&mut ctx, ours.font_size, 0.0, text_face_of(&shape.style));
        let close = |a: f64, b: f64, what: &str| {
            assert!(
                (a - b).abs() < 0.01,
                "{}: {what} is {a}, theirs {b}",
                theirs.id
            );
        };
        close(ours.font_size, theirs.font_size, "the size");
        close(ours.w, theirs.w, "the width");
        close(ours.h, theirs.h, "the height");
        close(baseline, theirs.baseline, "the first baseline");
        for (a, b) in ours.pose.iter().zip(theirs.pose) {
            close(*a, b, "the frame");
        }
    }
}

#[test]
fn a_finished_mark_laid_again_is_the_same_pixels() {
    let fixture = fixture();
    let backdrop = decode(&fixture.backdrop);
    let pictures = HashMap::new();
    let scene = fixture
        .scenes
        .iter()
        .find(|s| s.name == "finishes")
        .expect("the finishes scene");
    // Moved somewhere no other test paints them, so the first paint here is made, not kept.
    let mut moved = Scene {
        why: String::new(),
        name: "finishes, moved".into(),
        width: scene.width,
        height: scene.height,
        dpr: scene.dpr,
        shapes: scene.shapes.clone(),
        mosaic: scene.mosaic.clone(),
        clips: None,
    };
    for shape in &mut moved.shapes {
        shape.transform[4] += 7.0;
    }
    let made = render(&moved, &backdrop, &pictures).pixels_premul();
    let kept = render(&moved, &backdrop, &pictures).pixels_premul();
    assert!(made == kept, "a kept finish paints what a made one does");
}
