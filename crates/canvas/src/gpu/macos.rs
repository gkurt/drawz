//! macOS: Skia on Metal, into a texture over an IOSurface. On Apple silicon that memory is
//! the CPU's too, so reading a canvas back is waiting for the GPU and looking, not a copy
//! through the GPU's own memory (which measured 5–26ms a pass), and a surface can be shown
//! as it is.

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{class, msg_send};
use objc2_foundation::{NSDictionary, NSNumber, NSString};
use objc2_io_surface::IOSurfaceRef;
use objc2_metal::{
    MTLCreateSystemDefaultDevice, MTLDevice, MTLPixelFormat, MTLTexture, MTLTextureDescriptor,
    MTLTextureUsage,
};
use skia_safe::gpu::{self, mtl, BackendTexture, DirectContext};
use skia_safe::{ColorType, Surface};

/// A Metal device, as wgpu's Metal backend and Skia both hold one.
pub type Device = Retained<ProtocolObject<dyn MTLDevice>>;

/// The IOSurface (an `IOSurfaceRef`, toll-free bridged), retained.
pub type Shared = Retained<AnyObject>;

pub(super) type Held = Device;

pub(super) const READS_BACK_CHEAPLY: bool = true;

pub(super) fn context(device: Option<Device>) -> Option<(DirectContext, Held)> {
    let device = device.or_else(|| MTLCreateSystemDefaultDevice())?;
    let queue = device.newCommandQueue()?;
    // SAFETY: live Metal objects; Skia takes its own references to both.
    let backend = unsafe {
        mtl::BackendContext::new(
            Retained::as_ptr(&device) as mtl::Handle,
            Retained::as_ptr(&queue) as mtl::Handle,
        )
    };
    let context = gpu::direct_contexts::make_metal(&backend, None)?;
    Some((context, device))
}

/// The IOSurface under a GPU canvas, and the texture over it, both kept for as long as the
/// canvas is.
pub(crate) struct Backing {
    surface: Retained<AnyObject>,
    _texture: Retained<ProtocolObject<dyn MTLTexture>>,
}

/// An IOSurface lock held for reading, released when dropped.
pub(crate) struct Read<'a> {
    surface: &'a AnyObject,
    base: *mut u8,
    row: usize,
}

impl Read<'_> {
    /// The locked memory, `row` bytes a row for `height` rows.
    pub(crate) fn bytes(&mut self, height: usize) -> &mut [u8] {
        // SAFETY: a locked surface's memory is `bytesPerRow * height` bytes, locked while
        // `self` lives; nothing writes through it.
        unsafe { std::slice::from_raw_parts_mut(self.base, self.row * height) }
    }

    pub(crate) fn row(&self) -> usize {
        self.row
    }
}

impl Drop for Read<'_> {
    fn drop(&mut self) {
        // SAFETY: unlocking the lock `Backing::read` took, with the same options.
        unsafe {
            let _: i32 =
                msg_send![self.surface, unlockWithOptions: 1u32, seed: std::ptr::null_mut::<u32>()];
        }
    }
}

impl Backing {
    /// The surface's memory, once the GPU has finished every draw queued on this thread.
    pub(crate) fn read(&self, _surface: &mut Surface) -> Option<Read<'_>> {
        super::submit(true);
        // SAFETY: a live surface, locked read-only (`kIOSurfaceLockReadOnly`) until `Read`
        // drops.
        unsafe {
            let _: i32 =
                msg_send![&*self.surface, lockWithOptions: 1u32, seed: std::ptr::null_mut::<u32>()];
            let base: *mut u8 = msg_send![&*self.surface, baseAddress];
            let row: usize = msg_send![&*self.surface, bytesPerRow];
            Some(Read {
                surface: &self.surface,
                base,
                row,
            })
        }
    }

    pub(crate) fn shared(&self) -> Shared {
        self.surface.clone()
    }
}

pub(super) fn texture(
    device: &Held,
    width: i32,
    height: i32,
    order: ColorType,
) -> Option<(BackendTexture, Backing)> {
    let (fourcc, format) = match order {
        ColorType::BGRA8888 => (*b"BGRA", MTLPixelFormat::BGRA8Unorm),
        ColorType::RGBA8888 => (*b"RGBA", MTLPixelFormat::RGBA8Unorm),
        _ => return None,
    };
    let iosurface = iosurface(width as u32, height as u32, fourcc)?;
    // SAFETY: the descriptor matches the surface's layout; the IOSurface object is the
    // toll-free bridged `IOSurfaceRef`, kept alive by `Backing` with the texture.
    let texture = unsafe {
        let desc = MTLTextureDescriptor::texture2DDescriptorWithPixelFormat_width_height_mipmapped(
            format,
            width as usize,
            height as usize,
            false,
        );
        desc.setUsage(MTLTextureUsage::RenderTarget | MTLTextureUsage::ShaderRead);
        let surface = &*(Retained::as_ptr(&iosurface) as *const IOSurfaceRef);
        device.newTextureWithDescriptor_iosurface_plane(&desc, surface, 0)?
    };
    // SAFETY: a live texture; `TextureInfo` takes its own reference.
    let info = unsafe { mtl::TextureInfo::new(Retained::as_ptr(&texture) as mtl::Handle) };
    // SAFETY: the texture is the size given and outlives the backend texture's use.
    let backend = unsafe {
        gpu::backend_textures::make_mtl((width, height), gpu::Mipmapped::No, &info, "canvas")
    };
    Some((
        backend,
        Backing {
            surface: iosurface,
            _texture: texture,
        },
    ))
}

/// A 4-byte IOSurface in `fourcc` order, tagged sRGB as a canvas's pixels are.
fn iosurface(width: u32, height: u32, fourcc: [u8; 4]) -> Option<Retained<AnyObject>> {
    // SAFETY: the documented IOSurface class and the four properties it requires.
    unsafe {
        let keys = [
            NSString::from_str("IOSurfaceWidth"),
            NSString::from_str("IOSurfaceHeight"),
            NSString::from_str("IOSurfaceBytesPerElement"),
            NSString::from_str("IOSurfacePixelFormat"),
        ];
        let values = [
            NSNumber::new_u32(width),
            NSNumber::new_u32(height),
            NSNumber::new_u32(4),
            NSNumber::new_u32(u32::from_be_bytes(fourcc)),
        ];
        let keys: Vec<&NSString> = keys.iter().map(|k| &**k).collect();
        let values: Vec<&NSNumber> = values.iter().map(|v| &**v).collect();
        let properties = NSDictionary::from_slices(&keys, &values);
        let surface: *mut AnyObject = msg_send![class!(IOSurface), alloc];
        let surface: *mut AnyObject = msg_send![surface, initWithProperties: &*properties];
        let surface = Retained::from_raw(surface)?;
        let key = NSString::from_str("IOSurfaceColorSpace");
        let _: () = msg_send![&*surface, setAttachment: srgb(), forKey: &*key];
        Some(surface)
    }
}

/// sRGB's property list, made once.
fn srgb() -> *mut AnyObject {
    extern "C" {
        static kCGColorSpaceSRGB: *const std::ffi::c_void;
        fn CGColorSpaceCreateWithName(name: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        fn CGColorSpaceCopyPropertyList(space: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    }
    static LIST: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    // SAFETY: documented CoreGraphics calls; the list is kept for the process.
    *LIST.get_or_init(|| unsafe {
        CGColorSpaceCopyPropertyList(CGColorSpaceCreateWithName(kCGColorSpaceSRGB)) as usize
    }) as *mut AnyObject
}
