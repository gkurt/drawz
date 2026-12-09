import { describe, it } from 'bun:test';
import assert from 'node:assert/strict';
import type { PutOp } from '#src/sync/ops.ts';
import {
  documentOps,
  embedDocument,
  importMapping,
  parseDocument,
  remapActors,
  SCENE_FORMAT,
  SCENE_NAMESPACE,
  SceneFormatError,
  serializeDocument,
  toDocument,
} from './document.ts';
import { GROUP_INHERITANCE, type ReferenceFrameFields } from './frames.ts';
import { Scene } from './scene.ts';
import { IDENTITY_TRANSFORM, type ShapeFields } from './shapes.ts';

function addOp(id: string, c: number, a: string, z: string, fields: ShapeFields = {}): PutOp {
  return {
    id,
    stamp: { c, a },
    fields: {
      type: 'rect',
      transform: IDENTITY_TRANSFORM,
      geometry: { w: 10, h: 10 },
      style: { color: '#000', size: 2 },
      z,
      parentId: null,
      transformInheritance: GROUP_INHERITANCE,
      deleted: false,
      ...fields,
    },
  };
}

function frameOp(id: string, c: number, a: string, fields: ReferenceFrameFields = {}): PutOp {
  return {
    kind: 'frame',
    id,
    stamp: { c, a },
    fields: {
      pose: { x: 500, y: 300, scaleX: 1, scaleY: 1, rotation: 0 },
      size: { w: 200, h: 100 },
      pivot: { x: 0.5, y: 0.5 },
      deleted: false,
      ...fields,
    },
  };
}

/** Two shapes (one erased) and a frame, drawn by two authors. */
function populated(): Scene {
  const scene = new Scene();
  scene.applyBatch([
    frameOp('host:frame:1', 1, 'host'),
    addOp('host:1', 2, 'host', 'a0'),
    addOp('client:1', 3, 'client', 'a1', { parentId: 'host:frame:1' }),
    { id: 'host:1', stamp: { c: 4, a: 'host' }, fields: { deleted: true } },
  ]);
  return scene;
}

describe('scene@1 document', () => {
  it('round-trips a scene through a document, tombstones and all', () => {
    const scene = populated();
    const doc = toDocument(scene.snapshot(), { savedAt: '2026-07-28T00:00:00Z' });

    assert.equal(doc.format, SCENE_FORMAT);
    assert.equal(doc.page.width, 1000);
    assert.equal(doc.savedAt, '2026-07-28T00:00:00Z');
    // Actors default to whoever the stamps say touched it.
    assert.deepEqual(
      doc.actors.map((a) => a.id),
      ['client', 'host'],
    );

    const replayed = new Scene();
    replayed.applyBatch(documentOps(doc));
    // The live shape, its frame binding and the erased shape's tombstone all survive.
    assert.deepEqual(
      replayed.shapes().map((s) => s.id),
      ['client:1'],
    );
    assert.equal(replayed.getFrame('host:frame:1')?.size.w, 200);
    assert.deepEqual(
      replayed.creationOrder().map((r) => [r.id, r.shape === null]),
      [
        ['host:1', true],
        ['client:1', false],
      ],
    );
  });

  it('survives a JSON round trip, written compactly or not', () => {
    const doc = toDocument(populated().snapshot());
    assert.deepEqual(parseDocument(serializeDocument(doc)), doc);
    assert.deepEqual(parseDocument(JSON.stringify(doc)), doc);
  });

  it('writes a stamp once a record, and again only for a field stamped otherwise', () => {
    const saved = JSON.parse(serializeDocument(toDocument(populated().snapshot())));
    const erased = saved.shapes.find((r: { id: string }) => r.id === 'host:1');
    const actor = (id: string) => saved.actors.findIndex((a: { id: string }) => a.id === id);
    assert.deepEqual(erased.stamp, [2, actor('host')]);
    assert.deepEqual(erased.stamps, { deleted: [4, actor('host')] }, 'the erase is the one later edit');
    assert.equal(erased.fields.deleted, true);
  });

  it('leaves out a field holding its default, and reads it back under the record stamp', () => {
    const doc = toDocument(populated().snapshot());
    const saved = JSON.parse(serializeDocument(doc));
    const bound = saved.shapes.find((r: { id: string }) => r.id === 'client:1');
    for (const key of ['transform', 'transformInheritance', 'deleted']) assert.ok(!(key in bound.fields), key);
    assert.equal(bound.fields.parentId, 'host:frame:1', 'a value other than the default is written');
    const read = parseDocument(serializeDocument(doc)).shapes.find((r) => r.id === 'client:1')!;
    assert.deepEqual(read.fields.transform, IDENTITY_TRANSFORM);
    assert.deepEqual(read.stamps.deleted, { c: 3, a: 'client' });
  });

  it('invents no default field a record never had', () => {
    const doc = toDocument(populated().snapshot());
    assert.ok(!('pivot' in doc.shapes[0]!.fields));
    const read = parseDocument(serializeDocument(doc));
    assert.ok(read.shapes.every((r) => !('pivot' in r.fields) && !('anchors' in r.fields)));
  });

  it('a snapshot does not alias the live scene', () => {
    const scene = populated();
    const doc = toDocument(scene.snapshot());
    scene.applyBatch([{ id: 'client:1', stamp: { c: 9, a: 'host' }, fields: { deleted: true } }]);
    // The document was taken before the erase and still has it live.
    const replayed = new Scene();
    replayed.applyBatch(documentOps(doc));
    assert.equal(replayed.shapes().length, 1);
  });

  it('remaps an actor across stamps, ids, and every reference to them', () => {
    const doc = toDocument(populated().snapshot());
    const mapped = remapActors(doc, { host: 'host~2' });

    assert.deepEqual(
      mapped.actors.map((a) => a.id),
      ['client', 'host~2'],
    );
    assert.deepEqual(
      mapped.shapes.map((r) => r.id),
      ['client:1', 'host~2:1'],
    );
    assert.equal(mapped.frames[0]?.id, 'host~2:frame:1');
    // The child's parent reference followed its frame.
    const child = mapped.shapes.find((r) => r.id === 'client:1');
    assert.equal(child?.fields.parentId, 'host~2:frame:1');
    // Stamps are rewritten; the untouched author is left alone.
    assert.equal(mapped.shapes.find((r) => r.id === 'host~2:1')?.stamps.type?.a, 'host~2');
    assert.equal(child?.stamps.type?.a, 'client');
  });

  it("remaps a nested frame's parent with the frame it names", () => {
    const scene = new Scene();
    scene.applyBatch([
      frameOp('host:frame:1', 1, 'host'),
      frameOp('host:frame:2', 2, 'host', { parentId: 'host:frame:1', transformInheritance: GROUP_INHERITANCE }),
    ]);
    const mapped = remapActors(toDocument(scene.snapshot()), { host: 'host~2' });
    const inner = mapped.frames.find((r) => r.id === 'host~2:frame:2');
    assert.equal(inner?.fields.parentId, 'host~2:frame:1');
  });

  it('merges two documents that both used the same author id', () => {
    const mine = toDocument(populated().snapshot());
    const theirs = toDocument(populated().snapshot());

    // Straight concatenation would collide: same ids, same stamps, different drawings.
    const mapping = importMapping(theirs, ['host', 'client'], '2');
    const merged = new Scene();
    merged.applyBatch(documentOps(mine));
    merged.applyBatch(documentOps(remapActors(theirs, mapping)));

    assert.deepEqual(
      merged
        .shapes()
        .map((s) => s.id)
        .sort(),
      ['client:1', 'client~2:1'],
    );
    // Each side's child still hangs off its own frame.
    assert.equal(merged.get('client~2:1')?.parentId, 'host~2:frame:1');
    assert.equal(merged.get('client:1')?.parentId, 'host:frame:1');
  });

  it('only renames the actors that actually collide', () => {
    const doc = toDocument(populated().snapshot());
    assert.deepEqual(importMapping(doc, ['host'], '2'), { host: 'host~2' });
    assert.deepEqual(importMapping(doc, [], '2'), {});
  });

  it('rejects files that are not readable drawings, with a reason', () => {
    const cases: [string, RegExp][] = [
      ['not json', /valid JSON/],
      ['[]', /JSON object/],
      ['{"format":"nope"}', /unsupported format nope/],
      ['{}', /not a drawing/],
      [`{"format":"${SCENE_FORMAT}"}`, /page width/],
      [`{"format":"${SCENE_FORMAT}","page":{"width":1000},"shapes":{}}`, /shapes is not a list/],
      [`{"format":"${SCENE_FORMAT}","page":{"width":1000},"shapes":[{"fields":{},"stamps":{}}]}`, /no id/],
    ];
    for (const [text, reason] of cases) {
      assert.throws(
        () => parseDocument(text),
        (e: Error) => e instanceof SceneFormatError && reason.test(e.message),
        text,
      );
    }
  });

  it('drops fields with no stamp rather than trusting them', () => {
    const doc = parseDocument(
      JSON.stringify({
        format: SCENE_FORMAT,
        page: { width: 1000 },
        shapes: [{ id: 'host:1', fields: { type: 'rect', z: 'a0' }, stamps: { type: { c: 1, a: 'host' } } }],
      }),
    );
    // `z` had no stamp, so it cannot win a merge and is not carried.
    assert.deepEqual(doc.shapes[0]?.fields, { type: 'rect' });
    assert.deepEqual(doc.assets, {});
    assert.deepEqual(doc.actors, []);
  });
});

describe('scene@1 in an SVG', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0L1 1"/></svg>';
  /** A document whose text holds everything XML would otherwise read as markup. */
  function awkward() {
    const scene = new Scene();
    scene.applyBatch([addOp('host:1', 1, 'host', 'a0', { type: 'text', geometry: { w: 1, h: 1, text: 'a < b && c > d ]]> "q"' } })]);
    return toDocument(scene.snapshot());
  }

  it('reads back the document it keeps, the picture untouched', () => {
    const doc = awkward();
    const kept = embedDocument(svg, doc);
    assert.deepEqual(parseDocument(kept), doc);
    assert.ok(kept.includes('<path d="M0 0L1 1"/>'));
  });

  it('reads it under whatever prefix and declaration another tool rewrote it with', () => {
    const doc = awkward();
    const kept = embedDocument(svg, doc)
      .replace(` xmlns:drawzee="${SCENE_NAMESPACE}"`, '')
      .replace('<svg ', `<svg xmlns:ns1="${SCENE_NAMESPACE}" `)
      .replaceAll('<drawzee:scene', '<ns1:scene')
      .replaceAll('</drawzee:scene', '</ns1:scene');
    assert.deepEqual(parseDocument(kept), doc);
    const json = JSON.stringify(doc);
    const bare = svg.replace(
      '<path',
      `<metadata><scene xmlns="${SCENE_NAMESPACE}"><![CDATA[${json.slice(0, 20)}]]>${json.slice(20).replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</scene></metadata><path`,
    );
    assert.deepEqual(parseDocument(bare), doc);
  });

  it('says an SVG without a drawing in it is one', () => {
    assert.throws(
      () => parseDocument(svg),
      (e: Error) => e instanceof SceneFormatError && /no drawing/.test(e.message),
    );
  });
});
