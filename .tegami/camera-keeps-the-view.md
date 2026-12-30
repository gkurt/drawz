---
packages:
  drawz: minor
---

### A camera keeps the view it was set to before its surface had a size

The opening view no longer replaces it. `camera: { view: 'fit' }` opens on the whole drawing, as `surface.camera.fit()` does when called that early.
