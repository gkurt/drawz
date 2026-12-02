/** Who to tell when a backdrop's picture changed, and when anyone is listening at all: a
 *  backdrop watches the page only while a surface is subscribed. */
export class Changes {
  private readonly listeners = new Set<() => void>();
  private readonly onFirst: () => void;
  private readonly onLast: () => void;

  constructor(onFirst: () => void, onLast: () => void) {
    this.onFirst = onFirst;
    this.onLast = onLast;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.onFirst();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.listeners.size === 0) this.onLast();
    };
  }

  emit(): void {
    for (const listener of this.listeners) listener();
  }
}

/** The CSS px size of the canvas a backdrop paints for, from the context: its transform is the
 *  ink canvas's, backing store over CSS px. */
export function boxOf(ctx: CanvasRenderingContext2D): { width: number; height: number } {
  const t = ctx.getTransform();
  return { width: ctx.canvas.width / (t.a > 0 ? t.a : 1), height: ctx.canvas.height / (t.d > 0 ? t.d : 1) };
}
