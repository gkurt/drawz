//! No GPU canvases: a build that named no backend feature, or Linux, where Ganesh would be
//! Vulkan and no consumer of this crate shares a device over it yet. A port makes the context
//! with `direct_contexts::make_vulkan` on the consumer's `VkDevice`, draws into `VkImage`s it
//! can sample, and adds a `vulkan` feature beside `metal` and `d3d`.

use skia_safe::gpu::{BackendTexture, DirectContext};
use skia_safe::{ColorType, Surface};

pub type Device = ();

/// Nothing: no canvas here is ever on the GPU.
pub enum Shared {}

pub(super) type Held = ();

pub(super) const READS_BACK_CHEAPLY: bool = true;

pub(super) fn context(_device: Option<Device>) -> Option<(DirectContext, Held)> {
    None
}

pub(crate) enum Backing {}

pub(crate) struct Read<'a>(std::marker::PhantomData<&'a ()>);

impl Read<'_> {
    pub(crate) fn bytes(&mut self, _height: usize) -> &mut [u8] {
        &mut []
    }

    pub(crate) fn row(&self) -> usize {
        0
    }
}

impl Backing {
    pub(crate) fn read(&self, _surface: &mut Surface) -> Option<Read<'_>> {
        match *self {}
    }

    pub(crate) fn shared(&self) -> Shared {
        match *self {}
    }
}

pub(super) fn texture(
    _held: &Held,
    _width: i32,
    _height: i32,
    _order: ColorType,
) -> Option<(BackendTexture, Backing)> {
    None
}
