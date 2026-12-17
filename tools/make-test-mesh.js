#!/usr/bin/env node
/* make-test-mesh.js — build one GLB per segment straight from the table.
 *
 *   node tools/make-test-mesh.js path/path.json [outDir]
 *
 * This is the geometry the mesh checker is proven against: a swept road,
 * kerbstone and pavement built on the segment's own arc, taper and elevation,
 * with the material names the contract requires (`<id>-asphalt-A`,
 * `<id>-kerbstone`, `<id>-pav-A`). It is not the game's art; it is the reference
 * shape, so a checker failure is a checker failure and not a mesh one.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const STEP = 1.0;         // cross-section spacing, metres of arc
const KERB_T = 0.34;      // kerb thickness: w is measured to the back of the kerb
const KERB_H = 0.15;
const SLAB = 0.35;

function frameOf(seg, t) {
  /* LOCAL frame: origin at the segment's start on the road surface, +X right of
     its entry heading, -Z along it. The engine applies the only world transform,
     so nothing here may bake one in. */
  const k = seg.len ? t / seg.len : 0;
  let x = 0, z = 0, h = 0;
  if (seg.type === 'arc') {
    const d = seg.arcDir || 1, r = seg.r, a = (t / r) * d;
    x = d * r * (1 - Math.cos(a));
    z = -d * r * Math.sin(a);
    h = a;
  } else {
    x = 0; z = -t; h = 0;
  }
  let y;
  if (seg.step && t >= seg.step.s) y = seg.yIn + seg.step.rise;
  else if (seg.step) y = seg.yIn;
  else if (seg.drop && t >= seg.drop.s) y = seg.yIn - seg.drop.height;
  else if (seg.drop) y = seg.yIn;
  else y = seg.yIn + (seg.yOut - seg.yIn) * k;
  return { x, z, y: y - seg.yIn, h, w: seg.wIn + (seg.wOut - seg.wIn) * k };
}

/* one closed profile swept along the segment: rings of [u,y] offsets */
function sweep(seg, profileFn, t0, t1) {
  const a = t0 === undefined ? 0 : t0, b = t1 === undefined ? seg.len : t1;
  const n = Math.max(2, Math.ceil((b - a) / STEP) + 1);
  const rings = [];
  for (let i = 0; i < n; i++) {
    const t = a + (b - a) * (i / (n - 1));
    const f = frameOf(seg, t);
    const prof = profileFn(t, f.w);
    rings.push(prof.map(pt => [f.x + Math.cos(f.h) * pt[0], f.y + pt[1], f.z + Math.sin(f.h) * pt[0]]));
  }
  const pos = [], idx = [];
  const m = rings[0].length;
  const push = (p) => { pos.push(p[0], p[1], p[2]); return pos.length / 3 - 1; };
  for (let r = 0; r < rings.length - 1; r++) {
    for (let e = 0; e < m; e++) {
      const e2 = (e + 1) % m;
      const i0 = push(rings[r][e]), i1 = push(rings[r][e2]);
      const i2 = push(rings[r + 1][e2]), i3 = push(rings[r + 1][e]);
      idx.push(i0, i1, i2, i0, i2, i3);
    }
  }
  // end caps so a slab edge is a thickness, not a paper edge
  [rings[0], rings[rings.length - 1]].forEach((ring) => {
    for (let i = 1; i < ring.length - 1; i++) {
      const a0 = push(ring[0]), a1 = push(ring[i]), a2 = push(ring[i + 1]);
      idx.push(a0, a1, a2);
    }
  });
  return { pos, idx };
}

function buildSegmentGLB(seg) {
  const parts = [];
  const hw = (w) => w / 2;

  // asphalt: the clear carriageway, w minus the kerb on each side
  /* w is measured to the pavement's inner edge (the back of the kerb), so the
     clear carriageway is w minus the kerb each side where there is one, and
     exactly w where there is no pavement at all */
  const kerbIn = (seg.pavement && seg.pavement !== 'none') ? KERB_T : 0;
  parts.push({ name: seg.id + '-' + (seg.surface || 'asphalt-A'), prim: sweep(seg, (t, w) => {
    const r = hw(w) - kerbIn;
    return [[-r, 0], [r, 0], [r, -SLAB], [-r, -SLAB]];
  }) });

  if (seg.pavement && seg.pavement !== 'none') {
    const pw = seg.pavement.left ? seg.pavement.left.wIn : 0;
    // kerbstone: from the back of the kerb out to the pavement's inner edge
    parts.push({ name: seg.id + '-kerbstone', prim: (function () {
      const merged = { pos: [], idx: [] };
      [-1, 1].forEach(side => {
        const s = sweep(seg, (t, w) => {
          const inner = side * (hw(w) - KERB_T), outer = side * hw(w);
          return [[inner, KERB_H], [outer, KERB_H], [outer, -SLAB], [inner, -SLAB]];
        });
        const off = merged.pos.length / 3;
        merged.pos = merged.pos.concat(s.pos);
        merged.idx = merged.idx.concat(s.idx.map(i => i + off));
      });
      return merged;
    })() });
    // pavement: a raised slab from the back of the kerb to the building line
    parts.push({ name: seg.id + '-pav-A', prim: (function () {
      const merged = { pos: [], idx: [] };
      [-1, 1].forEach(side => {
        const s = sweep(seg, (t, w) => {
          const inner = side * hw(w), outer = side * (hw(w) + pw);
          return [[inner, KERB_H], [outer, KERB_H], [outer, 0], [inner, 0]];
        });
        const off = merged.pos.length / 3;
        merged.pos = merged.pos.concat(s.pos);
        merged.idx = merged.idx.concat(s.idx.map(i => i + off));
      });
      return merged;
    })() });
  }

  if (seg.kind === 'interior' || seg.kind === 'roof' || seg.kind === 'stair') {
    const top = (seg.clearance || 7.0);
    parts.push({ name: seg.id + '-wall-A', prim: (function () {
      const merged = { pos: [], idx: [] };
      [-1, 1].forEach(side => {
        const s = sweep(seg, (t, w) => {
          const inner = side * hw(w), outer = side * (hw(w) + 0.4);
          return [[inner, top], [outer, top], [outer, 0], [inner, 0]];
        });
        const off = merged.pos.length / 3;
        merged.pos = merged.pos.concat(s.pos);
        merged.idx = merged.idx.concat(s.idx.map(i => i + off));
      });
      return merged;
    })() });
  }
  return glb(parts);
}

function glb(parts) {
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }], meshes: [{ primitives: [] }],
    materials: [], accessors: [], bufferViews: [], buffers: []
  };
  const chunks = [];
  let offset = 0;
  parts.forEach((part, pi) => {
    const positions = new Float32Array(part.prim.pos);
    const indices = new Uint32Array(part.prim.idx);
    const pb = Buffer.from(positions.buffer);
    const ib = Buffer.from(indices.buffer);
    const posView = json.bufferViews.length;
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: pb.length });
    chunks.push(pb); offset += pb.length;
    const idxView = json.bufferViews.length;
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: ib.length });
    chunks.push(ib); offset += ib.length;
    const posAcc = json.accessors.length;
    json.accessors.push({ bufferView: posView, componentType: 5126, count: positions.length / 3, type: 'VEC3' });
    const idxAcc = json.accessors.length;
    json.accessors.push({ bufferView: idxView, componentType: 5125, count: indices.length, type: 'SCALAR' });
    json.materials.push({ name: part.name, pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], roughnessFactor: 0.9, metallicFactor: 0.0 } });
    json.meshes[0].primitives.push({ attributes: { POSITION: posAcc }, indices: idxAcc, material: pi });
  });
  const bin = Buffer.concat(chunks);
  json.buffers.push({ byteLength: bin.length });
  let js = Buffer.from(JSON.stringify(json), 'utf8');
  while (js.length % 4) js = Buffer.concat([js, Buffer.from(' ')]);
  const pad = (bin.length % 4) ? Buffer.alloc(4 - (bin.length % 4)) : Buffer.alloc(0);
  const binPadded = Buffer.concat([bin, pad]);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + binPadded.length, 8);
  jh.writeUInt32LE(js.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  bh.writeUInt32LE(binPadded.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, js, bh, binPadded]);
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node tools/make-test-mesh.js path/path.json [outDir]'); process.exit(2); }
  const table = JSON.parse(fs.readFileSync(file, 'utf8'));
  const outDir = process.argv[3] || path.join(path.dirname(file), '..', 'segments');
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const seg of table.segments) {
    const buf = buildSegmentGLB(seg);
    const out = path.join(outDir, seg.id + '.glb');
    fs.writeFileSync(out, buf);
    written.push({ id: seg.id, bytes: buf.length, out });
  }
  console.log(JSON.stringify({ segmentsDir: outDir, written }, null, 1));
}

module.exports = { buildSegmentGLB, frameOf, glb };
