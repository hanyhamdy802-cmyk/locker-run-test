#!/usr/bin/env node
/* check-anchors.js — the footprint audit for anchors.json.
 *
 *   node tools/check-anchors.js path/path.json path/anchors.json [--json]
 *   node tools/check-anchors.js --self-test
 *
 * Every anchor has to stand where the segment is wide enough for it AT ITS OWN
 * s, not at the segment's nominal width. The footprint is |u| - halfWidth to
 * |u| + halfWidth and it has to sit inside the zone at that s: the pavement from
 * w(s)/2 to w(s)/2 + pavement on a street, the floor from 0 to w(s)/2 inside.
 * A fixed u carried over from a narrower street fails on the wide side of a
 * taper; a slot centred on the pavement of a wider segment fails on the narrow
 * one. Both are reported with the overshoot in metres.
 *
 * A footprint that is exactly on the boundary passes; anything outside it by
 * more than TOL fails. halfWidth 0 anchors are lines (facade, kerb gap, edge)
 * and their point has to be inside the zone.
 */
'use strict';
const fs = require('fs');

const TOL = 0.01;

const wAt = (seg, s) => {
  const k = seg.len ? Math.min(1, Math.max(0, s / seg.len)) : 0;
  return seg.wIn + (seg.wOut - seg.wIn) * k;
};
const pavAt = (seg, side, s) => {
  const p = seg.pavement && seg.pavement !== 'none' ? seg.pavement[side] : null;
  if (!p) return null;
  const k = seg.len ? Math.min(1, Math.max(0, s / seg.len)) : 0;
  return p.wIn + (p.wOut - p.wIn) * k;
};

function audit(table, anchors) {
  const byId = {};
  (table.segments || []).forEach(s => byId[s.id] = s);
  const failures = [], perSegment = [];
  for (const a of (anchors.segments || [])) {
    const seg = byId[a.seg];
    if (!seg) { failures.push({ seg: a.seg, name: '(segment)', why: 'unknown segment id' }); continue; }
    const hasPav = !!(seg.pavement && seg.pavement !== 'none');
    const rows = [];
    for (const an of (a.anchors || [])) {
      const hw = an.halfWidth || 0;
      const s = an.s, k = seg.len ? Math.min(1, Math.max(0, s / seg.len)) : 0;
      const half = (seg.wIn + (seg.wOut - seg.wIn) * k) / 2;
      const side = an.u < 0 ? 'left' : (an.u > 0 ? 'right' : 'centre');
      const pw = hasPav && side !== 'centre' ? (pavAt(seg, side, s) || 0) : 0;
      const zoneInner = hasPav ? half : 0;              // road edge, or the floor centre
      const zoneOuter = hasPav ? half + pw : half;      // building line, or the wall
      const absU = Math.abs(an.u);
      const inner = (absU - hw) - zoneInner;
      const outer = zoneOuter - (absU + hw);
      const worst = Math.min(inner, outer);
      const row = { seg: seg.id, name: an.name, kind: an.kind, s, u: an.u, halfWidth: hw,
        side, half: +half.toFixed(3), zoneInner: +zoneInner.toFixed(3), zoneOuter: +zoneOuter.toFixed(3),
        marginInner: +inner.toFixed(3), marginOuter: +outer.toFixed(3), worst: +worst.toFixed(3) };
      rows.push(row);
      if (worst < -TOL) {
        failures.push({ ...row, overshoot: +(-worst).toFixed(3),
          why: inner < -TOL ? `footprint runs ${(-inner).toFixed(2)} m into the ${hasPav ? 'road' : 'centre'} past |u|=${zoneInner.toFixed(2)}`
                            : `footprint runs ${(-outer).toFixed(2)} m past the ${hasPav ? 'building line' : 'wall'} at |u|=${zoneOuter.toFixed(2)}` });
      }
    }
    const foot = rows.filter(r => r.halfWidth > 0), line = rows.filter(r => r.halfWidth === 0);
    const min = (list) => list.length ? list.reduce((m, r) => (r.worst < m.worst ? r : m)) : null;
    perSegment.push({ seg: seg.id, count: rows.length, footprints: foot.length,
      tightestFootprint: min(foot), tightestLine: min(line) });
  }
  return { perSegment, failures, total: perSegment.reduce((a, p) => a + p.count, 0) };
}

function report(res) {
  console.log(`anchors: ${res.total} across ${res.perSegment.length} segments`);
  res.perSegment.forEach(p => {
    const f = p.tightestFootprint, l = p.tightestLine;
    console.log(`  ${p.seg}: ${p.count} anchors (${p.footprints} with a footprint)`);
    if (f) console.log(`    tightest footprint ${f.worst.toFixed(3)} m on ${f.name} (${f.side}, s=${f.s}, u=${f.u}, halfWidth ${f.halfWidth}, zone ${f.zoneInner}..${f.zoneOuter})`);
    if (l) console.log(`    tightest line anchor ${l.worst.toFixed(3)} m on ${l.name} (${l.side}, s=${l.s}, u=${l.u}, zone ${l.zoneInner}..${l.zoneOuter})`);
  });
  if (res.failures.length) {
    res.failures.forEach(f => console.log(`  FAIL ${f.seg} ${f.name} s=${f.s} ${f.side} overshoot ${f.overshoot} m: ${f.why}`));
    console.log(`  ${res.failures.length} anchor${res.failures.length === 1 ? '' : 's'} outside their zone`);
  } else console.log('  no anchor fails its zone');
}

function selfTest() {
  const pav = { left: { wIn: 2.85, wOut: 2.85, h: 0.15, profile: 'pav-A' }, right: { wIn: 2.85, wOut: 2.85, h: 0.15, profile: 'pav-A' } };
  const flat = { id: 'a1', kind: 'street', type: 'straight', len: 40, wIn: 9.6, wOut: 9.6, yIn: 0, yOut: 0, pavement: pav };
  const taper = { id: 'a2', kind: 'lane', type: 'straight', len: 40, wIn: 9.6, wOut: 7.0, yIn: 0, yOut: 0, pavement: pav };
  const table = { segments: [flat, taper] };
  const doc = (segs) => ({ segments: segs });
  const good = doc([{ seg: 'a1', anchors: [{ name: 'slot', kind: 'prop', s: 20, u: -(4.8 + 0.2 + 0.85), halfWidth: 0.85 }] }]);
  const intoRoad = doc([{ seg: 'a1', anchors: [{ name: 'slot', kind: 'prop', s: 20, u: -4.9, halfWidth: 0.85 }] }]);
  const pastWall = doc([{ seg: 'a1', anchors: [{ name: 'slot', kind: 'prop', s: 20, u: -8.0, halfWidth: 0.85 }] }]);
  /* the same u, legal at the entry and outside at the exit of a taper: this is
     the whole reason the check is evaluated at the anchor's own s */
  const atEntry = doc([{ seg: 'a2', anchors: [{ name: 'slot', kind: 'prop', s: 0, u: -6.5, halfWidth: 0.2 }] }]);
  const atExit = doc([{ seg: 'a2', anchors: [{ name: 'slot', kind: 'prop', s: 40, u: -6.5, halfWidth: 0.2 }] }]);
  const g = audit(table, good), r = audit(table, intoRoad), w = audit(table, pastWall);
  const e1 = audit(table, atEntry), e2 = audit(table, atExit);
  const faults = {
    goodPasses: g.failures.length === 0 && g.total === 1,
    intoRoadFails: r.failures.length === 1 && /into the road/.test(r.failures[0].why),
    pastWallFails: w.failures.length === 1 && /past the building line/.test(w.failures[0].why),
    sameULegalAtEntry: e1.failures.length === 0,
    sameUIllegalAtExit: e2.failures.length === 1,
  };
  const pass = Object.values(faults).every(Boolean);
  console.log(JSON.stringify({ selfTest: pass ? 'PASS' : 'FAIL', faults,
    intoRoad: r.failures[0], pastWall: w.failures[0], atExit: e2.failures[0] }, null, 1));
  process.exit(pass ? 0 : 1);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) selfTest();
  const files = args.filter(a => !a.startsWith('--'));
  if (files.length < 2) { console.error('usage: node tools/check-anchors.js path/path.json path/anchors.json [--json]'); process.exit(2); }
  const table = JSON.parse(fs.readFileSync(files[0], 'utf8'));
  const anchors = JSON.parse(fs.readFileSync(files[1], 'utf8'));
  const res = audit(table, anchors);
  if (args.includes('--json')) console.log(JSON.stringify(res, null, 1));
  else report(res);
  process.exit(res.failures.length ? 1 : 0);
}

module.exports = { audit, wAt, pavAt };
