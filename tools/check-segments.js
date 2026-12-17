#!/usr/bin/env node
/* check-segments.js — the mesh side of PATH-CONTRACT §3 rule 6 and §4.
 *
 *   node tools/check-segments.js path/path.json [segmentsDir] [--json]
 *   node tools/check-segments.js --self-test
 *
 * For every segment in the table it opens segments/<segId>.glb and checks what
 * the contract requires of the geometry: a file per segment, no baked transform,
 * the road surface on the segment's own local zero, the entry and exit cross
 * sections the table declares, and the length. It also reports the per-segment
 * cost (primitives after merge, triangles, textures, bytes) against the budget.
 *
 * Reads GLB directly: JSON chunk plus BIN chunk, POSITION accessors only.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const MAGIC = 0x46546c67, CHUNK_JSON = 0x4e4f534a, CHUNK_BIN = 0x004e4942;
const TOL_SPAN = 0.05;      // lateral, metres, cross-section half-width
const TOL_SURF = 0.02;      // vertical, metres, road surface at y=0
const TOL_END = 0.30;       // how near a vertex must be to a joint plane to count
const BUDGET_PRIMS = 12;    // per segment, after per-material merge

function parseGLB(buf) {
  if (buf.length < 20) throw new Error('file too short for GLB');
  if (buf.readUInt32LE(0) !== MAGIC) throw new Error('not a GLB (bad magic)');
  const version = buf.readUInt32LE(4);
  if (version !== 2) throw new Error('GLB version ' + version + ', expected 2');
  let off = 12, json = null, bin = null;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (type === CHUNK_JSON) json = JSON.parse(body.toString('utf8').replace(/\0+$/, ''));
    else if (type === CHUNK_BIN) bin = body;
    off += 8 + len + ((4 - (len % 4)) % 4);
  }
  if (!json) throw new Error('no JSON chunk');
  return { json, bin };
}

function primitivesOf(g) {
  const out = [];
  const { json, bin } = g;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      const ai = prim.attributes && prim.attributes.POSITION;
      if (ai === undefined) continue;
      const acc = json.accessors[ai];
      if (!acc || acc.componentType !== 5126 || acc.type !== 'VEC3') continue;
      const bv = json.bufferViews[acc.bufferView];
      if (!bv) continue;
      const mat = (prim.material !== undefined && json.materials && json.materials[prim.material])
        ? (json.materials[prim.material].name || '') : '';
      const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const stride = bv.byteStride || 12;
      const pts = [];
      for (let i = 0; i < acc.count; i++) {
        const o = base + i * stride;
        if (!bin || o + 12 > bin.length) break;
        pts.push([bin.readFloatLE(o), bin.readFloatLE(o + 4), bin.readFloatLE(o + 8)]);
      }
      out.push({ material: mat, pts });
    }
  }
  return out;
}

function positionsOf(g) {
  const out = [];
  const { json, bin } = g;
  if (!json.meshes) return out;
  for (const mesh of json.meshes) {
    for (const prim of mesh.primitives || []) {
      const ai = prim.attributes && prim.attributes.POSITION;
      if (ai === undefined) continue;
      const acc = json.accessors[ai];
      if (!acc || acc.componentType !== 5126 || acc.type !== 'VEC3') continue;
      const bv = json.bufferViews[acc.bufferView];
      if (!bv) continue;
      const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const stride = bv.byteStride || 12;
      const n = acc.count;
      for (let i = 0; i < n; i++) {
        const o = base + i * stride;
        if (!bin || o + 12 > bin.length) break;
        out.push([bin.readFloatLE(o), bin.readFloatLE(o + 4), bin.readFloatLE(o + 8)]);
      }
    }
  }
  return out;
}

/* node transforms must be identity: the engine applies the only transform */
function transformFaults(g) {
  const bad = [];
  (g.json.nodes || []).forEach((n, i) => {
    const isIdentityMatrix = !n.matrix || n.matrix.every((v, k) =>
      Math.abs(v - [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1][k]) < 1e-6);
    if (!isIdentityMatrix) bad.push(`node[${i}] has a baked matrix`);
    if (n.scale && n.scale.some(v => Math.abs(v - 1) > 1e-6)) bad.push(`node[${i}] has baked scale ${JSON.stringify(n.scale)}`);
    if (n.rotation && Math.abs(n.rotation[3] - 1) > 1e-6) bad.push(`node[${i}] has a baked rotation ${JSON.stringify(n.rotation)}`);
    if (n.translation && n.translation.some(v => Math.abs(v) > 1e-6)) bad.push(`node[${i}] has a baked translation ${JSON.stringify(n.translation)}`);
  });
  return bad;
}

function checkSegment(seg, dir) {
  const errors = [], warnings = [];
  const file = path.join(dir, seg.id + '.glb');
  if (!fs.existsSync(file)) { errors.push(`${seg.id}: missing ${file}`); return { errors, warnings }; }
  let g;
  try { g = parseGLB(fs.readFileSync(file)); }
  catch (e) { errors.push(`${seg.id}: ${e.message}`); return { errors, warnings }; }

  transformFaults(g).forEach(f => errors.push(`${seg.id}: ${f} (geometry must arrive in the segment's own frame)`));

  const pts = positionsOf(g);
  if (!pts.length) { errors.push(`${seg.id}: no POSITION data`); return { errors, warnings }; }

  /* The road cross-section is identified by MATERIAL, not by vertex height.
     A raised pavement's underside sits at road height and a kerb's bottom sits
     at road height, so any height filter measures the wrong thing in one
     direction or the other. The contract requires unique material names per
     surface type, so: the road is every primitive whose material name ends with
     the segment's declared surface value, plus the kerbstone primitive, and
     nothing else. Wrong material names fail loudly, which is the point. */
  const prims = primitivesOf(g);
  const matNames = prims.map(p => p.material || '(unnamed)');
  /* Under the settled kerb convention the kerbstone lies OUTSIDE w/2 (it is the
     first 0.15 m of the pavement zone), so including it in the road measurement
     would read 0.15 m over on every segment. The road is therefore the surface
     material alone, and the kerbstone is checked on its own band: inner edge at
     w/2, outer at w/2 + 0.15. */
  const isSurface = (m) => !!(seg.surface && (m || '').toLowerCase().endsWith(String(seg.surface).toLowerCase()));
  const isKerb = (m) => /kerb/i.test(m || '');
  const roadPrims = prims.filter(p => isSurface(p.material));
  const kerbPrims = prims.filter(p => isKerb(p.material));
  if (!roadPrims.length) {
    errors.push(`${seg.id}: no primitive carries the road material (surface "${seg.surface}"). Materials found: ${matNames.join(', ') || 'none'}`);
  }
  if (seg.pavement && seg.pavement !== 'none' && !kerbPrims.length) {
    errors.push(`${seg.id}: no kerbstone primitive; a segment with a pavement needs one (materials found: ${matNames.join(', ') || 'none'})`);
  }
  const roadPts = roadPrims.reduce((a, p) => a.concat(p.pts), []);
  const near = (plane, tol) => roadPts.filter(p => Math.abs(p[2] - plane) <= tol);

  const bbox = { x: [1e9, -1e9], y: [1e9, -1e9], z: [1e9, -1e9] };
  for (const p of pts) for (let k = 0; k < 3; k++) {
    const c = 'xyz'[k];
    if (p[k] < bbox[c][0]) bbox[c][0] = p[k];
    if (p[k] > bbox[c][1]) bbox[c][1] = p[k];
  }
  /* the road surface has to sit on local y = 0; a slab may hang below it as
     thickness, so this is measured on the road materials only */
  const roadSurfaceY = roadPts.length ? Math.min.apply(null, roadPts.map(p => Math.abs(p[1]))) : null;
  if (roadSurfaceY === null) errors.push(`${seg.id}: no road-material vertices to place on y=0`);
  else if (roadSurfaceY > TOL_SURF) errors.push(`${seg.id}: the nearest road-material vertex to y=0 is at ${roadSurfaceY.toFixed(3)}; the road surface must sit on local y=0`);
  if (bbox.y[0] < -0.6) warnings.push(`${seg.id}: geometry hangs ${Math.abs(bbox.y[0]).toFixed(2)} m below the road surface (slab thickness, worth a look)`);

  /* entry and exit cross sections, measured in the segment's own frame: on the
     z axis for a straight, on the arc for an arc. An arc's z extent is the
     radius plus a bit, never its length, so comparing the two is meaningless. */
  let entry = [], exit = [], arcSpan = null;
  if (seg.type === 'arc') {
    const dir = seg.arcDir || 1, r = seg.r || 0;
    const cx = dir * r, cz = 0;                    // centre in the segment frame
    const ang = p => {
      const vx = p[0] - cx, vz = p[2] - cz, ax = -dir * r, az = 0;
      return Math.atan2(ax * vz - az * vx, ax * vx + az * vz);
    };
    const radial = p => Math.hypot(p[0] - cx, p[2] - cz);
    const A = (seg.len / r) * dir;                 // total sweep
    const tolA = TOL_END / Math.max(1, r);
    let aMin = 1e9, aMax = -1e9;
    for (const p of roadPts) {
      const a = ang(p);
      if (a < aMin) aMin = a;
      if (a > aMax) aMax = a;
      if (Math.abs(a) <= tolA) entry.push([dir * (radial(p) - r), p[1], 0]);
      if (Math.abs(a - A) <= tolA) exit.push([dir * (radial(p) - r), p[1], 0]);
    }
    arcSpan = dir > 0 ? aMax - Math.min(0, aMin) : Math.max(0, aMax) - aMin;
    const measured = Math.abs(arcSpan) * r;
    if (Math.abs(measured - seg.len) > 0.30) {
      errors.push(`${seg.id}: the geometry sweeps ${(Math.abs(arcSpan) * 180 / Math.PI).toFixed(1)} degrees = ${measured.toFixed(2)} m of arc, the table says len ${seg.len} (r ${r}, ${(seg.len / r * 180 / Math.PI).toFixed(1)} degrees)`);
    }
  } else {
    if (bbox.z[1] > TOL_END) errors.push(`${seg.id}: geometry extends to z=+${bbox.z[1].toFixed(2)}; the segment runs from z=0 towards -Z`);
    if (Math.abs(bbox.z[0] + seg.len) > TOL_END) errors.push(`${seg.id}: geometry ends at z=${bbox.z[0].toFixed(2)} but the table says len ${seg.len} (expected ${(-seg.len).toFixed(2)})`);
    entry = near(0, TOL_END); exit = near(-seg.len, TOL_END);
  }

  // entry and exit cross sections
  const halfSpan = (list) => list.reduce((m, p) => Math.max(m, Math.abs(p[0])), 0);

  /* the pavement has to follow the segment's own width at both ends. A sweep
     that reads only wIn keeps its entry width all the way down a tapering
     segment, and nothing else in the pipeline notices. */
  const pavPrims = prims.filter(p => /pav/i.test(p.material || '') && !/kerb/i.test(p.material || ''));
  if (seg.pavement && seg.pavement !== 'none' && pavPrims.length) {
    const pavPts = pavPrims.reduce((a, p) => a.concat(p.pts), []);
    const spanAt = (which) => {
      let list;
      if (seg.type === 'arc') {
        const dir = seg.arcDir || 1, r = seg.r || 0;
        const cx = dir * r, A = (seg.len / r) * dir, tolA = TOL_END / Math.max(1, r);
        list = [];
        for (const p of pavPts) {
          const vx = p[0] - cx, vz = p[2];
          const a = Math.atan2((-dir * r) * vz, (-dir * r) * vx);
          const radial = Math.hypot(vx, vz);
          const hit = which === 'entry' ? Math.abs(a) <= tolA : Math.abs(a - A) <= tolA;
          if (hit) list.push([dir * (radial - r), p[1], 0]);
        }
      } else {
        list = pavPts.filter(p => Math.abs(p[2] - (which === 'entry' ? 0 : -seg.len)) <= TOL_END);
      }
      return list.length ? halfSpan(list) : null;
    };
    const pv = seg.pavement.left || seg.pavement.right;
    const wantIn = seg.wIn / 2 + pv.wIn, wantOut = seg.wOut / 2 + pv.wOut;
    const gotIn = spanAt('entry'), gotOut = spanAt('exit');
    if (gotIn !== null && Math.abs(gotIn - wantIn) > 0.05) {
      errors.push(`${seg.id}: the pavement's outer edge at the entry is |u|=${gotIn.toFixed(2)}, the table says w/2 + pavement = ${wantIn.toFixed(2)}`);
    }
    if (gotOut !== null && Math.abs(gotOut - wantOut) > 0.05) {
      errors.push(`${seg.id}: the pavement's outer edge at the exit is |u|=${gotOut.toFixed(2)}, the table says w/2 + pavement = ${wantOut.toFixed(2)} (a pavement sweep that reads only wIn keeps the entry width)`);
    }
  }
  if (entry.length) {
    const want = seg.wIn / 2, got = halfSpan(entry);
    if (got < want - TOL_SPAN) errors.push(`${seg.id}: entry cross-section only reaches |x|=${got.toFixed(2)}; the table declares a ${seg.wIn} m road (|x|=${want.toFixed(2)})`);
  } else warnings.push(`${seg.id}: no road-surface vertices within ${TOL_END} m of the entry plane, so the entry seam is unverified`);
  /* the kerbstone band: inner edge on the kerb face at w/2, outer 0.15 out */
  if (kerbPrims.length) {
    const kp = kerbPrims.reduce((a, p) => a.concat(p.pts), []);
    const bandAt = (which) => {
      let list;
      if (seg.type === 'arc') {
        const dir = seg.arcDir || 1, r = seg.r || 0, cx = dir * r;
        const A = (seg.len / r) * dir, tolA = TOL_END / Math.max(1, r);
        list = [];
        for (const p of kp) {
          const vx = p[0] - cx, vz = p[2];
          const a = Math.atan2((-dir * r) * vz, (-dir * r) * vx);
          const hit = which === 'entry' ? Math.abs(a) <= tolA : Math.abs(a - A) <= tolA;
          if (hit) list.push(Math.abs(dir * (Math.hypot(vx, vz) - r)));
        }
      } else {
        list = kp.filter(p => Math.abs(p[2] - (which === 'entry' ? 0 : -seg.len)) <= TOL_END).map(p => Math.abs(p[0]));
      }
      return list.length ? [Math.min.apply(null, list), Math.max.apply(null, list)] : null;
    };
    const e = bandAt('entry'), x = bandAt('exit');
    const want = [[seg.wIn / 2, seg.wIn / 2 + 0.15], [seg.wOut / 2, seg.wOut / 2 + 0.15]];
    [['entry', e, want[0]], ['exit', x, want[1]]].forEach(([where, got, w]) => {
      if (!got) return;
      if (Math.abs(got[0] - w[0]) > 0.02 || Math.abs(got[1] - w[1]) > 0.02) {
        errors.push(`${seg.id}: the kerbstone at the ${where} spans |u| ${got[0].toFixed(2)} to ${got[1].toFixed(2)}, the convention says ${w[0].toFixed(2)} to ${w[1].toFixed(2)} (inner edge on the kerb face at w/2, 0.15 m wide)`);
      }
    });
  }

  if (exit.length) {
    const want = seg.wOut / 2, got = halfSpan(exit);
    if (got < want - TOL_SPAN) errors.push(`${seg.id}: exit cross-section only reaches |x|=${got.toFixed(2)}; the table declares ${seg.wOut} m (|x|=${want.toFixed(2)}), which is the joint with the next segment`);
  } else warnings.push(`${seg.id}: no road-surface vertices within ${TOL_END} m of the exit plane, so the exit seam is unverified`);

  // cost
  const primCount = (g.json.meshes || []).reduce((a, m) => a + (m.primitives || []).length, 0);
  let tris = 0;
  for (const m of g.json.meshes || []) for (const p of m.primitives || []) {
    if (p.indices !== undefined) {
      const acc = g.json.accessors[p.indices];
      if (acc) tris += acc.count / 3;
    } else {
      const acc = g.json.accessors[p.attributes.POSITION];
      if (acc) tris += acc.count / 3;
    }
  }
  const textures = ((g.json.images || []).length) || 0;
  const bytes = fs.statSync(file).size;
  if (primCount > BUDGET_PRIMS) warnings.push(`${seg.id}: ${primCount} primitives, over the ${BUDGET_PRIMS} per-segment budget (merge by material before delivery)`);
  if (textures > 4) warnings.push(`${seg.id}: ${textures} textures, over the 4 per segment the budget allows`);
  return { errors, warnings, cost: { id: seg.id, prims: primCount, tris: Math.round(tris), textures, bytes },
    ends: { entrySpan: entry.length ? +halfSpan(entry).toFixed(3) : null,
            exitSpan: exit.length ? +halfSpan(exit).toFixed(3) : null } };
}

function checkAll(pathJson, dir) {
  const errors = [], warnings = [], costs = [], joints = [], ends = {};
  const segs = (pathJson && pathJson.segments) || [];
  for (const seg of segs) {
    const r = checkSegment(seg, dir);
    errors.push(...r.errors); warnings.push(...r.warnings);
    if (r.cost) costs.push(r.cost);
    if (r.ends) ends[seg.id] = r.ends;
  }
  /* the joint verdict: both meshes' end cross sections against the table, and
     against each other. Contract §3 rules 3, 4 and 6. */
  for (let i = 0; i + 1 < segs.length; i++) {
    const a = segs[i], b = segs[i + 1], ea = ends[a.id], eb = ends[b.id];
    const notes = [];
    let ok = true;
    if (Math.abs(a.wOut - b.wIn) > 0.001) { ok = false; notes.push(`table width ${a.wOut} -> ${b.wIn}`); }
    if (Math.abs(a.yOut - b.yIn) > 0.001) { ok = false; notes.push(`table elevation ${a.yOut} -> ${b.yIn}`); }
    if (ea && ea.exitSpan !== null && Math.abs(ea.exitSpan - a.wOut / 2) > 0.02) { ok = false; notes.push(`${a.id} exit mesh ${ea.exitSpan} vs table ${(a.wOut / 2).toFixed(3)}`); }
    if (eb && eb.entrySpan !== null && Math.abs(eb.entrySpan - b.wIn / 2) > 0.02) { ok = false; notes.push(`${b.id} entry mesh ${eb.entrySpan} vs table ${(b.wIn / 2).toFixed(3)}`); }
    if (ea && eb && ea.exitSpan !== null && eb.entrySpan !== null && Math.abs(ea.exitSpan - eb.entrySpan) > 0.02) {
      ok = false; notes.push(`mesh gap across the joint ${(ea.exitSpan - eb.entrySpan).toFixed(3)} m`);
    }
    joints.push({ joint: `${a.id} -> ${b.id}`, verdict: ok ? 'PASS' : 'FAIL', notes });
    if (!ok) errors.push(`joint ${a.id} -> ${b.id}: ${notes.join('; ')}`);
  }
  const total = costs.reduce((a, c) => a + c.prims, 0);
  return { errors, warnings, costs, joints, totalPrims: total };
}

/* ---------------- self test: a synthetic GLB must pass, a wrong one must fail ---------------- */
function makeGLB(halfW, len, trisOnly) {
  // a road slab: y=0 surface, y=0.15 kerb top, spanning -halfW..halfW, z 0..-len
  const v = [];
  const quad = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) => {
    v.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
  };
  const w = halfW;
  // road surface
  quad(-w, 0, 0, w, 0, 0, w, 0, -len, -w, 0, -len);
  // pavements at 0.15
  quad(-w - 2.85, 0.15, 0, -w, 0.15, 0, -w, 0.15, -len, -w - 2.85, 0.15, -len);
  quad(w, 0.15, 0, w + 2.85, 0.15, 0, w + 2.85, 0.15, -len, w, 0.15, -len);
  const pos = new Float32Array(v);
  const bin = Buffer.from(pos.buffer);
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }], scene: 0,
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }]
  };
  let js = Buffer.from(JSON.stringify(json), 'utf8');
  while (js.length % 4) js = Buffer.concat([js, Buffer.from(' ')]);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(MAGIC, 0); head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  jh.writeUInt32LE(js.length, 0); jh.writeUInt32LE(CHUNK_JSON, 4);
  bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(CHUNK_BIN, 4);
  return Buffer.concat([head, jh, js, bh, bin]);
}

function selfTest() {
  const tmp = '/tmp/check-segments-selftest';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const { buildSegmentGLB } = require('./make-test-mesh.js');
  const pav = { left: { wIn: 2.85, wOut: 2.85, h: 0.15, profile: 'pav-A' }, right: { wIn: 2.85, wOut: 2.85, h: 0.15, profile: 'pav-A' } };
  const straight = (id, z, wIn, wOut, len) => ({ id, kind: 'street', type: 'straight', len, wIn, wOut, yIn: 0, yOut: 0,
    start: { x: 0, y: 0, z }, dirIn: 0, dirOut: 0, surface: 'asphalt-A', pavement: pav });
  const table = { segments: [straight('good', 0, 14, 14, 40), straight('narrow', -40, 14, 9, 40), straight('short', -80, 9, 9, 40)] };
  fs.writeFileSync(path.join(tmp, 'good.glb'), buildSegmentGLB(table.segments[0]));
  // seeded fault 1: 14 m wide where the table says 9, so the joint cannot match
  fs.writeFileSync(path.join(tmp, 'narrow.glb'), buildSegmentGLB(straight('narrow', -40, 14, 14, 40)));
  // seeded fault 2: 30 m of geometry against a 40 m segment
  fs.writeFileSync(path.join(tmp, 'short.glb'), buildSegmentGLB(straight('short', -80, 9, 9, 30)));
  const res = checkAll(table, tmp);
  const pass = res.errors.some(e => /short: geometry ends/.test(e)) &&
               res.errors.some(e => /narrow exit mesh 7 vs table 4\.5/.test(e)) &&
               res.joints.some(j => j.verdict === 'FAIL');
  console.log(JSON.stringify({ selfTest: pass ? 'PASS' : 'FAIL', errors: res.errors, warnings: res.warnings, costs: res.costs }, null, 1));
  process.exit(pass ? 0 : 1);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) selfTest();
  const files = args.filter(a => !a.startsWith('--'));
  if (!files.length) { console.error('usage: node tools/check-segments.js path/path.json [segmentsDir] [--json]'); process.exit(2); }
  const pathJson = JSON.parse(fs.readFileSync(files[0], 'utf8'));
  const dir = files[1] || path.join(path.dirname(files[0]), '..', 'segments');
  const res = checkAll(pathJson, dir);
  const out = { segmentsDir: dir, errors: res.errors, warnings: res.warnings, costs: res.costs,
    joints: res.joints, totalPrims: res.totalPrims, verdict: res.errors.length ? 'REJECT' : 'ACCEPT' };
  if (args.includes('--json')) console.log(JSON.stringify(out, null, 1));
  else {
    console.log(`${out.verdict}  ${dir}`);
    res.joints.forEach(j => console.log(`  joint ${j.joint}: ${j.verdict}${j.notes.length ? '  (' + j.notes.join('; ') + ')' : ''}`));
    res.errors.forEach(e => console.log('  ERROR   ' + e));
    res.warnings.forEach(w => console.log('  warning ' + w));
    res.costs.forEach(c => console.log(`  ${c.id}: ${c.prims} prims, ${c.tris} tris, ${c.textures} tex, ${(c.bytes / 1024).toFixed(0)} KB`));
    console.log(`  total primitives across the path: ${res.totalPrims}`);
  }
  process.exit(res.errors.length ? 1 : 0);
}

module.exports = { parseGLB, positionsOf, checkAll, makeGLB };
