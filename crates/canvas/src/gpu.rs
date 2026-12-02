//! Canvases on the GPU: a thread that calls [`begin`] has every [`Canvas2d`] it makes from
//! then on drawn by Skia (Ganesh) on the GPU, into a texture whose memory a consumer can
//! show or sample as it is ([`Canvas2d::shared`]).
//!
//! Per thread, because a Skia GPU context is: a painter thread owns its context the way it
//! owns its plugin realms. A GPU canvas draws the same calls as a raster one with slightly
//! different antialiasing (under 0.2% of a framing's pixels off by more than 2 levels,
//! `lab/editorlab`'s `gpubench`).
//!
//! # The platform contract
//!
//! Each platform file provides:
//!
//! - `Device`: the GPU device a consumer renders with and Skia is handed, so the textures
//!   either makes are the other's without a copy.
//! - `Shared`: what a GPU canvas's pixels are, for a consumer that shows or samples them.
//! - `context(device)`: a Skia context on `device`, or on the system's own device when
//!   `None`, with whatever must outlive it (`Held`). `None` where there is no GPU here, and
//!   the thread stays on the CPU.
//! - `texture(held, width, height, order)`: a texture Skia can draw into, as Skia's
//!   [`BackendTexture`] and the `Backing` that keeps it. `None` for an order it cannot hold.
//! - `Backing::read(surface)`: the pixels, premultiplied in the surface's order, where the
//!   CPU can read them, once every draw this thread queued is done. What that costs is the
//!   platform's: on Apple silicon it is looking at memory the CPU already shares, on a
//!   discrete GPU a copy across the bus, which is why a thread whose pixels the CPU reads
//!   may be better off not calling [`begin`] at all ([`reads_back_cheaply`]).
//! - `Backing::shared()`: the `Shared` under it. Its pixels are final once [`submit`] has
//!   waited.
//!
//! [`Canvas2d`]: crate::canvas2d::Canvas2d
//! [`Canvas2d::shared`]: crate::canvas2d::Canvas2d::shared
//! [`BackendTexture`]: skia_safe::gpu::BackendTexture

use std::cell::RefCell;

use skia_safe::gpu::{self, DirectContext, SurfaceOrigin, SyncCpu};
use skia_safe::{ColorType, Surface};

// The backend is a feature as well as a target (`Cargo.toml`): a build that names none has
// no GPU canvases, on any OS.
#[cfg_attr(all(target_os = "macos", feature = "metal"), path = "gpu/macos.rs")]
#[cfg_attr(all(target_os = "windows", feature = "d3d"), path = "gpu/windows.rs")]
#[cfg_attr(
    not(any(
        all(target_os = "macos", feature = "metal"),
        all(target_os = "windows", feature = "d3d")
    )),
    path = "gpu/unsupported.rs"
)]
mod imp;

pub(crate) use imp::Backing;
pub use imp::{Device, Shared};

/// Below this many pixels a canvas stays a raster one: a glyph probe or a plugin's 8×8
/// scratch canvas costs more as a texture than it saves.
const SMALLEST: i64 = 64 * 64;

struct Gpu {
    context: DirectContext,
    held: imp::Held,
}

thread_local! {
    static GPU: RefCell<Option<Gpu>> = const { RefCell::new(None) };
}

/// Draw this thread's canvases on `device`, or on the system's own when `None`; share the
/// device a consumer already renders with, so its textures and Skia's are one memory. False
/// where there is no GPU, and the thread then stays on the CPU.
pub fn begin(device: Option<Device>) -> bool {
    let Some((context, held)) = imp::context(device) else {
        return false;
    };
    GPU.with(|gpu| *gpu.borrow_mut() = Some(Gpu { context, held }));
    true
}

/// Back to the CPU for canvases made from now on. Those already made keep their surfaces.
pub fn end() {
    GPU.with(|gpu| gpu.borrow_mut().take());
}

/// Whether this thread draws on the GPU.
pub fn active() -> bool {
    GPU.with(|gpu| gpu.borrow().is_some())
}

/// Whether reading a GPU canvas back costs about what reading a raster one does: true where
/// the GPU's memory is the CPU's. Where it is not, a thread whose canvases the CPU reads
/// stays faster on the CPU.
pub fn reads_back_cheaply() -> bool {
    imp::READS_BACK_CHEAPLY
}

/// Send this thread's queued GPU work, and with `sync` wait until the GPU has done it.
pub fn submit(sync: bool) {
    GPU.with(|gpu| {
        if let Some(gpu) = gpu.borrow_mut().as_mut() {
            gpu.context.flush_and_submit();
            if sync {
                gpu.context.submit(SyncCpu::Yes);
            }
        }
    });
}

/// A GPU surface `width` by `height` in `order`, on this thread's device, when the thread has
/// one and the canvas is big enough to be worth it.
pub(crate) fn surface(width: i32, height: i32, order: ColorType) -> Option<(Surface, Backing)> {
    if (width as i64) * (height as i64) < SMALLEST {
        return None;
    }
    GPU.with(|gpu| {
        let mut gpu = gpu.borrow_mut();
        let gpu = gpu.as_mut()?;
        let (texture, backing) = imp::texture(&gpu.held, width, height, order)?;
        let surface = gpu::surfaces::wrap_backend_texture(
            &mut gpu.context,
            &texture,
            SurfaceOrigin::TopLeft,
            None,
            order,
            None,
            None,
        )?;
        Some((surface, backing))
    })
}

#[cfg(test)]
mod tests {
    use crate::canvas2d::Canvas2d;

    fn scene(c: &mut Canvas2d) {
        c.set_fill_color("#202020");
        c.fill_rect(0.0, 0.0, 256.0, 256.0);
        c.set_fill_color("rgba(255,51,102,0.8)");
        c.begin_path();
        c.round_rect(20.0, 20.0, 150.0, 90.0, 14.0);
        c.fill(None);
        c.set_shadow_blur(8.0);
        c.set_shadow_color("rgba(0,0,0,0.5)");
        c.begin_path();
        c.arc(160.0, 160.0, 50.0, 0.0, std::f64::consts::TAU);
        c.fill(None);
    }

    /// A GPU canvas reads back what a raster one draws, but for its antialiasing, and hands
    /// over what it drew into. Passes without a word on a machine with no GPU.
    #[test]
    fn a_gpu_canvas_draws_what_a_raster_one_does() {
        let mut cpu = Canvas2d::new(256, 256);
        scene(&mut cpu);
        let want = cpu.pixels_premul();
        let got = std::thread::spawn(|| {
            if !super::begin(None) {
                return None;
            }
            let mut gpu = Canvas2d::new(256, 256);
            assert!(gpu.on_gpu());
            scene(&mut gpu);
            assert!(gpu.shared().is_some());
            let corner = gpu.pixels_premul_rect(0, 0, 4, 4);
            assert_eq!(&corner[..4], &[0x20, 0x20, 0x20, 0xff]);
            Some(gpu.pixels_premul())
        })
        .join()
        .unwrap();
        let Some(got) = got else {
            return;
        };
        let off = want
            .chunks_exact(4)
            .zip(got.chunks_exact(4))
            .filter(|(a, b)| a.iter().zip(b.iter()).any(|(x, y)| x.abs_diff(*y) > 2))
            .count();
        let worst = want.iter().zip(&got).map(|(a, b)| a.abs_diff(*b)).max();
        // Only a curve's edge differs, by up to ~45 levels: Ganesh's analytic coverage there
        // is not the raster's. That is ~0.6% of a picture this small and edge-heavy.
        assert!(
            off * 100 < 256 * 256,
            "{off} pixels differ, by up to {worst:?}"
        );
    }
}
