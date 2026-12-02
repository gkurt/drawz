//! Windows: Skia on Direct3D 12, on the consumer's own `ID3D12Device` with a queue of its
//! own, into a committed texture in the GPU's memory. Reading one back is a copy across the
//! bus that Skia waits on, so a thread whose pixels the CPU reads is better left raster.
//!
//! ⚠️ The texture allows simultaneous access, which is what lets Skia's queue draw it and
//! wgpu's sample it with neither knowing the other's barriers: such a texture decays to
//! `COMMON` at the end of every submission and is promoted from there to whatever the next
//! one needs. Its order across the two queues is [`super::submit`]'s wait, as on macOS.

use skia_safe::gpu::{self, d3d, BackendTexture, DirectContext};
use skia_safe::{ColorType, Surface};
use windows::Win32::Graphics::Direct3D::D3D_FEATURE_LEVEL_11_0;
use windows::Win32::Graphics::Direct3D12::{
    D3D12CreateDevice, ID3D12CommandQueue, ID3D12Device, ID3D12Resource,
    D3D12_COMMAND_LIST_TYPE_DIRECT, D3D12_COMMAND_QUEUE_DESC, D3D12_HEAP_FLAG_NONE,
    D3D12_HEAP_PROPERTIES, D3D12_HEAP_TYPE_DEFAULT, D3D12_RESOURCE_DESC,
    D3D12_RESOURCE_DIMENSION_TEXTURE2D, D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET,
    D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS, D3D12_RESOURCE_STATE_COMMON,
    D3D12_TEXTURE_LAYOUT_UNKNOWN,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory4};

/// A Direct3D 12 device, as wgpu's DX12 backend and Skia both hold one.
pub type Device = ID3D12Device;

/// The texture a GPU canvas draws into.
pub type Shared = ID3D12Resource;

/// The device textures are made on, and the backend Skia's context was made from, which
/// Skia asks be kept for as long as the context is.
pub(super) struct Held {
    device: ID3D12Device,
    _backend: d3d::BackendContext,
}

pub(super) const READS_BACK_CHEAPLY: bool = false;

pub(super) fn context(device: Option<Device>) -> Option<(DirectContext, Held)> {
    let device = match device {
        Some(device) => device,
        None => default_device()?,
    };
    // SAFETY: a live device; the factory and adapter are only asked for the one it is on.
    let adapter: IDXGIAdapter1 = unsafe {
        let factory: IDXGIFactory4 = CreateDXGIFactory1().ok()?;
        factory.EnumAdapterByLuid(device.GetAdapterLuid()).ok()?
    };
    let desc = D3D12_COMMAND_QUEUE_DESC {
        Type: D3D12_COMMAND_LIST_TYPE_DIRECT,
        ..Default::default()
    };
    // SAFETY: a live device and a filled-in descriptor.
    let queue: ID3D12CommandQueue = unsafe { device.CreateCommandQueue(&desc) }.ok()?;
    let backend = d3d::BackendContext {
        adapter,
        device: device.clone(),
        queue,
        memory_allocator: None,
        protected_context: gpu::Protected::No,
    };
    // SAFETY: `backend` is kept beside the context in `Held`, which outlives it.
    let context = unsafe { gpu::direct_contexts::make_d3d(&backend, None) }?;
    Some((
        context,
        Held {
            device,
            _backend: backend,
        },
    ))
}

/// The system's default adapter's device, for a caller with none of its own.
fn default_device() -> Option<ID3D12Device> {
    let mut device = None;
    // SAFETY: the documented call, writing into a local.
    unsafe { D3D12CreateDevice(None, D3D_FEATURE_LEVEL_11_0, &mut device) }.ok()?;
    device
}

/// The texture under a GPU canvas, kept for as long as the canvas is.
pub(crate) struct Backing {
    resource: ID3D12Resource,
}

/// The pixels copied out of the GPU.
pub(crate) struct Read<'a> {
    bytes: Vec<u8>,
    row: usize,
    _backing: std::marker::PhantomData<&'a Backing>,
}

impl Read<'_> {
    pub(crate) fn bytes(&mut self, _height: usize) -> &mut [u8] {
        &mut self.bytes
    }

    pub(crate) fn row(&self) -> usize {
        self.row
    }
}

impl Backing {
    /// A copy of the surface's pixels, which Skia makes once every draw queued before it is
    /// done.
    pub(crate) fn read(&self, surface: &mut Surface) -> Option<Read<'_>> {
        let info = surface.image_info();
        let row = info.min_row_bytes();
        let mut bytes = vec![0u8; row * info.height() as usize];
        surface
            .read_pixels(&info, &mut bytes, row, (0, 0))
            .then_some(Read {
                bytes,
                row,
                _backing: std::marker::PhantomData,
            })
    }

    pub(crate) fn shared(&self) -> Shared {
        self.resource.clone()
    }
}

pub(super) fn texture(
    held: &Held,
    width: i32,
    height: i32,
    order: ColorType,
) -> Option<(BackendTexture, Backing)> {
    let format: DXGI_FORMAT = match order {
        ColorType::BGRA8888 => DXGI_FORMAT_B8G8R8A8_UNORM,
        ColorType::RGBA8888 => DXGI_FORMAT_R8G8B8A8_UNORM,
        _ => return None,
    };
    let heap = D3D12_HEAP_PROPERTIES {
        Type: D3D12_HEAP_TYPE_DEFAULT,
        ..Default::default()
    };
    let desc = D3D12_RESOURCE_DESC {
        Dimension: D3D12_RESOURCE_DIMENSION_TEXTURE2D,
        Width: width as u64,
        Height: height as u32,
        DepthOrArraySize: 1,
        MipLevels: 1,
        Format: format,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Layout: D3D12_TEXTURE_LAYOUT_UNKNOWN,
        Flags: D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET
            | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS,
        ..Default::default()
    };
    let mut resource: Option<ID3D12Resource> = None;
    // SAFETY: a live device and filled-in descriptors, writing into a local.
    unsafe {
        held.device.CreateCommittedResource(
            &heap,
            D3D12_HEAP_FLAG_NONE,
            &desc,
            D3D12_RESOURCE_STATE_COMMON,
            None,
            &mut resource,
        )
    }
    .ok()?;
    let resource = resource?;
    let info = d3d::TextureResourceInfo {
        format,
        level_count: 1,
        sample_quality_pattern: 0,
        ..d3d::TextureResourceInfo::from_resource(resource.clone())
    };
    let backend = gpu::backend_textures::make_d3d((width, height), &info, "canvas");
    Some((backend, Backing { resource }))
}
