//! What a thread's first GPU frame costs. Measured 2026-10-02 (M3 Pro, quiet machine): a new
//! thread's first frame ~13ms, of which ~9ms is its text setup, which a CPU canvas pays too
//! (`CPU_FIRST=1` draws one first), and ~4ms Skia compiling for its new context; later frames
//! ~1ms. Readings of 40–300ms came from a cold launch or a busy machine. Handing an ended
//! thread's context to the next was tried and saved those ~4ms only.
//!
//! ```sh
//! cargo run --release --features metal --example first_frame   # or d3d on Windows
//! ```

use std::time::Instant;

use drawzee_canvas::canvas2d::Canvas2d;
use drawzee_canvas::gpu;

fn scene(c: &mut Canvas2d, k: f64) {
    c.set_fill_color("#202020");
    c.fill_rect(0.0, 0.0, 512.0, 512.0);
    c.set_stroke_color("rgba(255,255,255,0.4)");
    c.set_line_width(1.0);
    c.begin_path();
    for i in 0..16 {
        let x = 16.0 + 30.0 * f64::from(i) + k;
        c.move_to(x, 0.0);
        c.line_to(x, 512.0);
    }
    c.stroke();
    c.set_fill_color("#ff3366");
    c.begin_path();
    c.round_rect(40.0 + k, 40.0, 200.0, 120.0, 14.0);
    c.fill(None);
    c.set_shadow_blur(8.0);
    c.set_shadow_color("rgba(0,0,0,0.5)");
    c.begin_path();
    c.arc(300.0, 300.0 + k, 60.0, 0.0, std::f64::consts::TAU);
    c.fill(None);
    c.set_shadow_blur(0.0);
    c.set_line_dash(&[6.0, 4.0]);
    c.set_line_width(3.0);
    c.begin_path();
    c.move_to(20.0, 400.0);
    c.bezier_curve_to(100.0, 300.0 + k, 300.0, 500.0, 480.0, 380.0);
    c.stroke();
    c.set_line_dash(&[]);
    c.set_font("600 18px system-ui");
    c.set_fill_color("#ffffff");
    c.fill_text("drawzee ⌘⇧4", 40.0, 220.0);
}

fn timed(what: &str, f: impl FnOnce()) -> f64 {
    let started = Instant::now();
    f();
    let ms = started.elapsed().as_secs_f64() * 1000.0;
    eprintln!("{what:<34} {ms:>7.2}ms");
    ms
}

fn thread(name: &str) {
    if std::env::var_os("CPU_FIRST").is_some() {
        let mut cpu = Canvas2d::new(512, 512);
        timed(&format!("{name}: cpu frame"), || scene(&mut cpu, 0.0));
    }
    timed(&format!("{name}: context"), || assert!(gpu::begin(None)));
    let mut c = Canvas2d::new(512, 512);
    assert!(c.on_gpu(), "a GPU canvas");
    for n in 1..=3 {
        timed(&format!("{name}: frame {n}"), || {
            scene(&mut c, f64::from(n));
            gpu::submit(true);
        });
    }
    let mut other = Canvas2d::new(700, 300);
    timed(&format!("{name}: frame on another canvas"), || {
        scene(&mut other, 9.0);
        gpu::submit(true);
    });
}

fn main() {
    let mut cpu = Canvas2d::new(512, 512);
    for n in 1..=2 {
        timed(&format!("cpu: frame {n}"), || scene(&mut cpu, f64::from(n)));
    }
    thread("first thread");
    for name in ["second thread", "third thread"] {
        std::thread::spawn(move || thread(name)).join().unwrap();
    }
}
