import { type Controller, EMBEDDED_PX, placedImageSize, type Point } from '#src/index.ts';

/**
 * The Image tool's place, answered with the page's file picker: the picture rides in the op
 * itself, at most {@link EMBEDDED_PX} on its longest edge, since nothing here keeps the full
 * one. A box the user drew is its place; a tap takes the picture's own proportions.
 */
export function pickPicture(
  controller: Controller,
  at: Point,
  box: { w: number; h: number } | null,
  place: (file: Blob, at: Point, box: { w: number; h: number } | null) => Promise<unknown> = (file, a, b) =>
    placePicture(controller, file, a, b),
): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void place(file, at, box);
  });
  input.click();
}

/** Put a picture file down at `at`, in `box` or at its own proportions. */
export async function placePicture(
  controller: Controller,
  file: Blob,
  at: Point,
  box: { w: number; h: number } | null = null,
): Promise<string | null> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const scale = Math.min(1, EMBEDDED_PX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const size = box ?? placedImageSize(bitmap.width, bitmap.height);
  bitmap.close();
  const id = controller.addImage(canvas.toDataURL('image/png'), size.w, size.h, at.x, at.y, undefined, !!box);
  controller.select(id);
  return id;
}
