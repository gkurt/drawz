/**
 * Marks: the ink the user drew as one thing. Freehand strokes on the same frame grow
 * into one mark the way a word does — rightwards along a line ({@link writingZone}) — so a
 * mark is a word and not its letters, and a doodle under one is a mark of its own. How far
 * off the line still counts is measured against how tall the ink STANDS
 * ({@link inkTallness}), never its bounding box. The attachment ladder offers marks as
 * rungs and the Select tool selects them, so both read the same clusters from here.
 */
import type { Scene } from '#src/model/scene.ts';
import type { Bounds, Shape } from '#src/model/shapes.ts';
import { bounds, pagePoints } from '#src/render/geometry.ts';
import { spanBoth, writingZone } from './ladder.ts';

/** One mark: the shapes in it and the page-space box holding them. */
export interface Mark {
  ids: string[];
  box: Bounds;
  /** Whether it is freehand ink, and so a group that could grow into a word. */
  writing: boolean;
  /** How tall the ink stands ({@link inkTallness}); 0 for anything that is not ink. */
  tall: number;
}

/**
 * One shape's ink, weighed along y: how much of it there is and its first two moments.
 * Weighted by the length drawn, not by the points recorded, so a stroke dashed off fast
 * counts for what it covers. Summing these over a group is how a group is weighed.
 */
interface InkMass {
  w: number;
  wy: number;
  wyy: number;
}

const NO_INK: InkMass = { w: 0, wy: 0, wyy: 0 };

function inkMass(shape: Shape): InkMass {
  const pts = pagePoints(shape);
  let w = 0;
  let wy = 0;
  let wyy = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    w += len;
    wy += (len * (a.y + b.y)) / 2;
    // The mean of y² along a straight segment.
    wyy += (len * (a.y * a.y + a.y * b.y + b.y * b.y)) / 3;
  }
  if (w > 0) return { w, wy, wyy };
  // A dot: what ink there is, all at one place.
  const y = pts[0]?.y ?? 0;
  return { w: 1, wy: y, wyy: y * y };
}

function addInk(a: InkMass, b: InkMass): InkMass {
  return { w: a.w + b.w, wy: a.wy + b.wy, wyy: a.wyy + b.wyy };
}

/**
 * How tall the ink stands: twice its spread about its own centre of mass. A line of
 * writing is its body, and this measures the body — an ascender, a descender or one long
 * stroke through the middle of a word moves it barely at all, where a bounding box is set
 * by exactly those. Two spreads because one is half a line: for ink lying evenly down the
 * page this comes to about 58% of the box, deliberately tighter than the box was.
 */
function inkTallness(m: InkMass): number {
  if (m.w <= 0) return 0;
  const cy = m.wy / m.w;
  return 2 * Math.sqrt(Math.max(0, m.wyy / m.w - cy * cy));
}

/** Whether two boxes are within `reach` of each other. */
export function boxesNear(a: Bounds, b: Bounds, reach: number): boolean {
  const dx = Math.max(a.minX - b.maxX, b.minX - a.maxX, 0);
  const dy = Math.max(a.minY - b.maxY, b.minY - a.maxY, 0);
  return dx <= reach && dy <= reach;
}

/** Whether a shape runs together with its neighbours. Only the pen's freehand ink does: a
 *  word is its letters, but an arrow laid beside a box was placed as one thing and stays
 *  one, and a marker's stroke is a mark over words rather than a word ({@link Style.marker}). */
function runsTogether(shape: Shape): boolean {
  return shape.type === 'stroke' && !shape.style.marker;
}

/** Whether `box` reaches into the room `mark` has to grow ({@link writingZone}). */
function joinsWriting(mark: Mark, box: Bounds): boolean {
  return boxesNear(writingZone(mark.box, mark.tall), box, 0);
}

/** Every mark in the scene. All the ink is gathered first, so a mark is whole however the
 *  question was asked. Anything that is not freehand ink is a mark of its own. */
export function marks(scene: Scene): Mark[] {
  // Leftmost first, so a group is always seeded at the end it grows from and the clusters
  // are the same however the ink was drawn: adding a letter before a word still joins it.
  const pool = scene
    .resolvedShapes()
    .map((shape) => {
      const runs = runsTogether(shape);
      return {
        id: shape.id,
        box: bounds(shape),
        parent: shape.parentId ?? null,
        runs,
        ink: runs ? inkMass(shape) : NO_INK,
      };
    })
    .sort((a, b) => a.box.minX - b.box.minX);
  const found: Mark[] = [];
  while (pool.length > 0) {
    const seed = pool.shift()!;
    let ink = seed.ink;
    const mark: Mark = {
      ids: [seed.id],
      box: seed.box,
      writing: seed.runs,
      tall: inkTallness(ink),
    };
    for (let grew = seed.runs; grew;) {
      grew = false;
      for (let i = pool.length - 1; i >= 0; i--) {
        const m = pool[i]!;
        if (!m.runs || m.parent !== seed.parent || !joinsWriting(mark, m.box)) continue;
        mark.ids.push(m.id);
        mark.box = spanBoth(mark.box, m.box);
        // The group is weighed again as it grows: what joined is part of the line now.
        ink = addInk(ink, m.ink);
        mark.tall = inkTallness(ink);
        pool.splice(i, 1);
        grew = true;
      }
    }
    found.push(mark);
  }
  return found;
}

/** The mark `id` belongs to, or just `id` where the shape is gone: what taking hold of one
 *  stroke of a word takes hold of. A group is a mark whatever is in it — that is what
 *  grouping means — so it outranks the clustering ({@link Scene.groupOf}). */
export function markOf(scene: Scene, id: string): string[] {
  if (!scene.resolvedShape(id)) return [id];
  const group = scene.groupOf(id);
  if (group) return group;
  return marks(scene).find((m) => m.ids.includes(id))?.ids ?? [id];
}

/** What successive presses on `id` take hold of, widest first: the whole of its outermost
 *  group (or its mark, ungrouped), each group nested in that down to the one it is in, then
 *  the shape alone. A level holding exactly what the one before it held is skipped. */
export function markLevels(scene: Scene, id: string): string[][] {
  const groups = scene.groupsOf(id);
  const levels = groups.length > 0 ? groups.map((g) => scene.shapesUnder(g)) : [markOf(scene, id)];
  levels.push([id]);
  return levels.filter((ids, i) => i === 0 || ids.length !== levels[i - 1]!.length);
}
