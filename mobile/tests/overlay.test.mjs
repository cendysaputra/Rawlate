import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const overlay = await loadTs('../../shared/overlay.ts');

const region = (y1, y2, text = 'Halo') => ({ box: [10, y1, 90, y2], text, fg: [0, 0, 0], bg: [255, 255, 255], size: 20, bubble: true });

test('parse overlay: keeps valid regions, clamps colors', () => {
  const parsed = overlay.parseOverlay({
    index: 3,
    w: 800,
    h: 1200,
    spans: null,
    regions: [
      { box: [1, 2, 30, 40], text: 'Selamat pagi', fg: [300, -5, 12.6], bubble: true },
      { box: [5, 5, 5, 9], text: 'kosong' },
      { box: [1, 2, 3], text: 'rusak' },
      { box: [1, 2, 30, 40] },
    ],
  });
  assert.equal(parsed.regions.length, 1);
  assert.deepEqual(parsed.regions[0].fg, [255, 0, 13]);
  assert.equal(parsed.regions[0].bg, undefined);
  assert.equal(parsed.spans, null);
});

test('parse overlay: rejects malformed payloads', () => {
  assert.equal(overlay.parseOverlay(null), null);
  assert.equal(overlay.parseOverlay({ index: 1, w: 0, h: 10, regions: [] }), null);
  assert.equal(overlay.parseOverlay({ index: 1, w: 10, h: 10, regions: 'x' }), null);
  assert.equal(overlay.parseOverlay({ index: 1, w: 10, h: 10, regions: [], spans: [[0, 0, -1, 5]] }), null);
});

test('group overlay: unstitched page maps to its own image', () => {
  const groups = overlay.groupOverlay({ index: 4, w: 800, h: 1200, regions: [region(10, 50)], spans: null }, 3);
  assert.deepEqual(groups.map((g) => [g.image, g.w, g.regions.length]), [[3, 800, 1]]);
});

test('group overlay: stitched strip maps back to source images', () => {
  // Strip of 700 rows: last 100 rows of image 2, all 300 of image 3, first 300 of image 4
  const spans = [
    [2, 200, 0, 100],
    [3, 0, 100, 300],
    [4, 0, 400, 300],
  ];
  const regions = [region(20, 60, 'a'), region(150, 250, 'b'), region(380, 440, 'c'), region(600, 650, 'd')];
  const groups = overlay.groupOverlay({ index: 1, w: 690, h: 700, regions, spans }, 0);
  const flat = Object.fromEntries(groups.map((g) => [g.image, g.regions.map((r) => [r.text, r.box[1], r.box[3]])]));
  assert.deepEqual(flat, {
    2: [['a', 220, 260]],
    3: [['b', 50, 150]],
    4: [
      ['c', -20, 40], // crosses the seam: placed from the image holding its center
      ['d', 200, 250],
    ],
  });
});

test('parse overlay: soft fill needs a cover and four edge colors', () => {
  const edges = [[10, 10, 10], [20, 20, 20], [30, 30, 30], [40, 40, 400]];
  const base = { box: [10, 10, 90, 200], text: 'Halo' };
  const parsed = overlay.parseOverlay({
    index: 1,
    w: 800,
    h: 1200,
    regions: [
      { ...base, cover: [40, 10, 60, 200], edges },
      { ...base, cover: [40, 10, 60, 200] },
      { ...base, cover: [60, 10, 40, 200], edges },
      { ...base, cover: [40, 10, 60, 200], edges: edges.slice(1) },
    ],
  });
  assert.deepEqual(parsed.regions[0].cover, [40, 10, 60, 200]);
  assert.deepEqual(parsed.regions[0].edges[3], [40, 40, 255]);
  for (const r of parsed.regions.slice(1)) assert.ok(r.cover === undefined && r.edges === undefined);
});

test('group overlay: the cover moves with its box', () => {
  const spans = [
    [2, 200, 0, 100],
    [3, 0, 100, 300],
  ];
  const soft = { ...region(150, 250), cover: [40, 160, 60, 240], edges: [[0, 0, 0], [0, 0, 0], [9, 9, 9], [9, 9, 9]] };
  const [group] = overlay.groupOverlay({ index: 1, w: 690, h: 400, regions: [soft], spans }, 0);
  assert.deepEqual(group.regions[0].box, [10, 50, 90, 150]);
  assert.deepEqual(group.regions[0].cover, [40, 60, 60, 140]);
});

test('parse overlay: bubble outline kept only when valid', () => {
  const shape = [10, 20, 90, 20, 90, 80, 10, 80];
  const base = { box: [20, 30, 80, 70], text: 'Halo', bubble: true };
  const parsed = overlay.parseOverlay({
    index: 1,
    w: 800,
    h: 1200,
    regions: [
      { ...base, shape },
      { ...base, shape: [10, 20, 90, 20] },
      { ...base, shape: [10, 20, 90, 20, 90] },
      { ...base, shape: [10, 20, 90, 'x', 90, 80] },
      { ...base, shape: new Array(402).fill(5) },
      { ...base, bubble: false, shape },
    ],
  });
  assert.deepEqual(parsed.regions[0].shape, shape);
  for (const r of parsed.regions.slice(1)) assert.equal(r.shape, undefined);
});

test('group overlay: the bubble outline moves with its box', () => {
  const spans = [
    [2, 200, 0, 100],
    [3, 0, 100, 300],
  ];
  const shaped = { ...region(150, 250), shape: [5, 140, 95, 140, 95, 260, 5, 260] };
  const [group] = overlay.groupOverlay({ index: 1, w: 690, h: 400, regions: [shaped], spans }, 0);
  assert.deepEqual(group.regions[0].shape, [5, 40, 95, 40, 95, 160, 5, 160]);
});
