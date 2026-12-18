#!/usr/bin/env node
/* validate-path.js — the referee for PATH-CONTRACT.md.
 *
 *   node tools/validate-path.js path/path.json [path/anchors.json] [--json]
 *   node tools/validate-path.js --self-test
 *
 * Checks every rule the engine will enforce on Omar's delivery: the segment
 * schema (§2), the joint rules (§3), the prop/hazard anchors (§6) and the
 * engine-side limits (§7). Exits non-zero on any error, so it can run in a
 * pipeline before anything is wired.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const KINDS = ['street', 'lane', 'interior', 'stair', 'roof'];
const TYPES = ['straight', 'arc'];
const LANES = [-2.35, 0, 2.35];
const MIN_W = 6.4;
const MAX_GAP = 4.5;
const MAX_SLOPE_STREET = Math.tan(10 * Math.PI / 180);   // 0.1763
const MAX_SLOPE_STAIR = Math.tan(25 * Math.PI / 180);    // 0.4663
const MIN_CLEARANCE = 6.6;
const TOL_POS = 0.001, TOL_ANG = 0.5 * Math.PI / 180, TOL_LEN = 0.001;

const fwd = h => ({ x: Math.sin(h), z: -Math.cos(h) });

/* End point of a segment, integrated exactly as the engine samples it.
   The arc is the integral of the heading, not a fixed sine/cosine pair:
     forward(h) = (sin h, -cos h)
     h(t)       = h0 + (t/r)*dir
     p(t)       = p0 + dir*r*( cos(h0) - cos(h0+a),  sin(h0) - sin(h0+a) ),  a = (t/r)*dir
   The old form (sin a * r, -(1-cos a) * r) is only correct at h0 = 0 and at 90
   degrees, which is exactly where it was tested. A 45 degree turn, a left turn
   or any nonzero entry heading all came out wrong. */
function segmentEnd(seg, lenOverride) {
  const len = lenOverride === undefined ? seg.len : lenOverride;
  const p = { x: seg.start.x, y: seg.yIn, z: seg.start.z };
  let h = seg.dirIn;
  if (seg.type === 'arc') {
    const dir = seg.arcDir || 1, r = seg.r || 0;
    const a = (len / r) * dir;
    p.x += dir * r * (Math.cos(seg.dirIn) - Math.cos(seg.dirIn + a));
    p.z += dir * r * (Math.sin(seg.dirIn) - Math.sin(seg.dirIn + a));
    h += a;
  } else {
    const f = fwd(h);
    p.x += f.x * len;
    p.z += f.z * len;
  }
  p.y = seg.yIn + (seg.yOut - seg.yIn) * (seg.len ? len / seg.len : 0);
  return { p, h };
}

/* the four cases a 90 degree turn hides: the contract's numbers, printed */
function arcTest() {
  const r = 26, quarter = r * Math.PI / 4;
  const cases = [
    ['right 45, heading 0', { start: { x: 0, y: 0, z: 0 }, dirIn: 0, dirOut: Math.PI / 4, type: 'arc', r: r, arcDir: 1, len: quarter, yIn: 0, yOut: 0 }],
    ['left 45, heading 0', { start: { x: 0, y: 0, z: 0 }, dirIn: 0, dirOut: -Math.PI / 4, type: 'arc', r: r, arcDir: -1, len: quarter, yIn: 0, yOut: 0 }],
    ['right 45, heading 60', { start: { x: 0, y: 0, z: 0 }, dirIn: Math.PI / 3, dirOut: Math.PI / 3 + Math.PI / 4, type: 'arc', r: r, arcDir: 1, len: quarter, yIn: 0, yOut: 0 }],
    ['left 45, heading 60', { start: { x: 0, y: 0, z: 0 }, dirIn: Math.PI / 3, dirOut: Math.PI / 3 - Math.PI / 4, type: 'arc', r: r, arcDir: -1, len: quarter, yIn: 0, yOut: 0 }]
  ];
  return cases.map(([name, seg]) => {
    const e = segmentEnd(seg);
    return { case: name, r: r, len: +seg.len.toFixed(4), dirIn: +seg.dirIn.toFixed(6), arcDir: seg.arcDir,
      end: { x: +e.p.x.toFixed(4), y: 0, z: +e.p.z.toFixed(4) }, heading: +e.h.toFixed(4) };
  });
}

function validate(path, anchors, profiles) {
  const errors = [], warnings = [];
  const E = (m) => errors.push(m);
  const W = (m) => warnings.push(m);

  if (!path || !Array.isArray(path.segments)) {
    E('path.json: no "segments" array');
    return { errors, warnings };
  }
  if (!path.segments.length) E('path.json: empty segment list');

  const ids = new Set();
  let prev = null;

  path.segments.forEach((s, i) => {
    const at = `segments[${i}] ${s && s.id ? s.id : '(no id)'}`;
    if (!s || typeof s !== 'object') { E(`${at}: not an object`); return; }

    // §2 schema
    if (!s.id) E(`${at}: missing id`); else if (ids.has(s.id)) E(`${at}: duplicate id`); else ids.add(s.id);
    if (!KINDS.includes(s.kind)) E(`${at}: kind "${s.kind}" is not one of ${KINDS.join(', ')}`);
    if (!TYPES.includes(s.type)) E(`${at}: type "${s.type}" is not one of ${TYPES.join(', ')}`);
    if (!(s.len >= 4)) E(`${at}: len ${s.len} is below the 4 m minimum`);
    if (s.len > 200) E(`${at}: len ${s.len} exceeds the 200 m maximum; split the stretch even if nothing about it changes`);
    ['start', 'end'].forEach(k => {
      const p = s[k];
      if (!p || !isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) E(`${at}: ${k} is not a finite {x,y,z}`);
    });
    ['dirIn', 'dirOut', 'wIn', 'wOut', 'yIn', 'yOut'].forEach(k => {
      if (!isFinite(s[k])) E(`${at}: ${k} is not a finite number`);
    });
    if (!s.surface) E(`${at}: missing surface key`);
    if (!s.dress) E(`${at}: missing dress key (the look has to travel with the segment, §5)`);

    // §7 engine limits
    if (s.wIn < MIN_W || s.wOut < MIN_W) E(`${at}: width ${s.wIn}→${s.wOut} is below the ${MIN_W} m minimum (outer lanes sit at ±2.35)`);
    if (s.wIn <= 0 || s.wOut <= 0) E(`${at}: width must be positive`);
    const taper = Math.abs(s.wOut - s.wIn) / Math.max(0.001, s.len);
    const taperMax = s.kind === 'interior' ? 0.20 : 0.15;
    if (taper > taperMax + 1e-9) {
      E(`${at}: width changes ${taper.toFixed(3)} m per metre (${Math.abs(s.wOut - s.wIn).toFixed(2)} m over ${s.len} m); the limit is ${taperMax.toFixed(2)} on kind "${s.kind}". At the slowest speed 8.8 m/s that wall closes on the runner at ${(taper * 8.8).toFixed(2)} m/s`);
    }
    const slope = Math.abs(s.yOut - s.yIn) / Math.max(0.001, s.len);
    const slopeMax = s.kind === 'stair' ? MAX_SLOPE_STAIR : MAX_SLOPE_STREET;
    if (slope > slopeMax + 1e-6) {
      E(`${at}: slope ${(Math.atan(slope) * 180 / Math.PI).toFixed(1)}° exceeds ${(Math.atan(slopeMax) * 180 / Math.PI).toFixed(0)}° for kind "${s.kind}"`);
    }
    if (s.enclosed) {
      if (!(s.clearance >= MIN_CLEARANCE)) E(`${at}: enclosed segment needs clearance >= ${MIN_CLEARANCE} m (has ${s.clearance})`);
      if (s.pavement && s.pavement !== 'none') W(`${at}: enclosed segment declares pavement; the engine spawns no pavement props inside`);
    }
    if (s.kind === 'street' && (!s.pavement || s.pavement === 'none')) E(`${at}: a street segment needs a pavement definition on both sides`);
    if (s.kind === 'interior' && !s.enclosed) E(`${at}: interior segment must set enclosed: true`);
    if (s.kind === 'stair' && !s.stairs) W(`${at}: stair segment has no stairs {riser,tread}; the mesh must still average to the segment slope`);
    if (s.stairs) {
      if (s.stairs.riser > 0.18 + 1e-9) E(`${at}: riser ${s.stairs.riser} exceeds 0.18 m`);
      const stairSlope = s.stairs.riser / s.stairs.tread;
      if (Math.abs(stairSlope - slope) > 0.02) {
        E(`${at}: riser/tread slope ${stairSlope.toFixed(3)} does not average to the segment slope ${slope.toFixed(3)} (the runner's ground is the slope)`);
      }
    }
    if (s.gap) {
      const g = s.gap;
      if (!(g.sEnd > g.sStart)) E(`${at}: gap sEnd must be greater than sStart`);
      if (g.sEnd > s.len || g.sStart < 0) E(`${at}: gap lies outside the segment`);
      if (g.sEnd - g.sStart > MAX_GAP + 1e-9) E(`${at}: gap ${(g.sEnd - g.sStart).toFixed(2)} m exceeds the ${MAX_GAP} m jumpable maximum`);
      if (s.kind !== 'roof') E(`${at}: gap is declared on kind "${s.kind}"; gaps belong to roof segments`);
    }
    if (s.step) {
      const st = s.step;
      if (!['interior', 'lane', 'street'].includes(s.kind)) E(`${at}: a threshold step is not legal on kind "${s.kind}"`);
      if (!(st.s > 0 && st.s <= 2.0)) E(`${at}: threshold step s=${st.s} must land inside the first 2 m of the segment`);
      if (!(st.rise > 0 && st.rise <= 0.2 + 1e-9)) E(`${at}: threshold step ${st.rise} m is over the 0.2 m limit`);
      if (Math.abs(s.yOut - (s.yIn + st.rise)) > TOL_LEN) {
        E(`${at}: a step of ${st.rise} m needs yOut = yIn + rise = ${(s.yIn + st.rise).toFixed(2)}, the table says ${s.yOut}`);
      }
    }
    if (s.drop) {
      const dr = s.drop;
      if (!['roof', 'lane', 'street'].includes(s.kind)) E(`${at}: a drop is not legal on kind "${s.kind}"`);
      if (!(dr.s > 0 && dr.s < s.len)) E(`${at}: drop s=${dr.s} is outside the segment`);
      if (!(dr.height > 0 && dr.height <= 3.5 + 1e-9)) E(`${at}: drop height ${dr.height} m is over the 3.5 m limit`);
      if (Math.abs(s.yOut - (s.yIn - dr.height)) > TOL_LEN) {
        E(`${at}: a drop of ${dr.height} m needs yOut = yIn - height = ${(s.yIn - dr.height).toFixed(2)}, the table says ${s.yOut}`);
      }
    }
    if (s.type === 'arc') {
      const wMax = Math.max(s.wIn, s.wOut);
      const pavMax = (s.pavement && s.pavement !== 'none')
        ? Math.max(Math.max(s.pavement.left ? s.pavement.left.wIn : 0, s.pavement.left ? s.pavement.left.wOut : 0),
                   Math.max(s.pavement.right ? s.pavement.right.wIn : 0, s.pavement.right ? s.pavement.right.wOut : 0))
        : 0;
      const rMin = wMax / 2 + pavMax + 2.0;
      if (!(s.r >= rMin)) {
        E(`${at}: arc radius ${s.r} is below the ${rMin.toFixed(2)} m minimum for a ${wMax} m road with ${pavMax} m pavements (widest half-width ${(wMax / 2).toFixed(2)} + pavement ${pavMax.toFixed(2)} + 2.0 m floor on the inner pavement radius). At ${s.r} m the inner ${pavMax ? 'pavement' : 'road'} edge would be at ${(s.r - wMax / 2 - pavMax).toFixed(2)} m and the road would fold through itself`);
      }
      if (![1, -1].includes(s.arcDir)) E(`${at}: arcDir must be +1 or -1 on an arc`);
      const dh = s.dirOut - s.dirIn;
      if (Math.abs(Math.abs(dh) - s.len / s.r) > 1e-3) {
        E(`${at}: arc length ${s.len} != r*|dirOut-dirIn| (${(Math.abs(dh) * s.r).toFixed(4)})`);
      }
      if (Math.sign(dh) !== s.arcDir && Math.abs(dh) > 1e-9) E(`${at}: arcDir ${s.arcDir} contradicts the heading change ${(dh * 180 / Math.PI).toFixed(1)}°`);
    } else {
      if (Math.abs(s.dirOut - s.dirIn) > TOL_ANG) E(`${at}: straight segment turns ${((s.dirOut - s.dirIn) * 180 / Math.PI).toFixed(2)}°`);
      if (s.r) W(`${at}: straight segment declares r=${s.r}; ignored`);
    }

    // §2/§3 the end point is supplied and checked
    const calc = segmentEnd(s);
    if (s.end && isFinite(s.end.x)) {
      const d = Math.hypot(calc.p.x - s.end.x, calc.p.y - s.end.y, calc.p.z - s.end.z);
      if (d > TOL_POS) E(`${at}: supplied end is ${d.toFixed(4)} m from the computed end (${calc.p.x.toFixed(3)}, ${calc.p.y.toFixed(3)}, ${calc.p.z.toFixed(3)})`);
    }

    // §3 joints
    if (prev) {
      const d = Math.hypot(prev.end.x - s.start.x, prev.end.y - s.start.y, prev.end.z - s.start.z);
      if (d > TOL_POS) E(`joint ${prev.id} → ${s.id}: start is ${d.toFixed(4)} m from the previous end`);
      if (Math.abs(prev.dirOut - s.dirIn) > TOL_ANG) {
        E(`joint ${prev.id} → ${s.id}: heading jumps ${((s.dirIn - prev.dirOut) * 180 / Math.PI).toFixed(2)}°`);
      }
      if (Math.abs(prev.wOut - s.wIn) > TOL_LEN) E(`joint ${prev.id} → ${s.id}: width ${prev.wOut} → ${s.wIn}`);
      if (Math.abs(prev.yOut - s.yIn) > TOL_LEN) E(`joint ${prev.id} → ${s.id}: elevation ${prev.yOut} → ${s.yIn}`);
      if (prev.surface !== s.surface) W(`joint ${prev.id} → ${s.id}: surface changes ${prev.surface} → ${s.surface}; allowed only inside a 1.5 m transition band`);
      const pav = (p) => p && p !== 'none' ? ['left', 'right'].map(k => p[k] && p[k].profile).join('/') : 'none';
      if (pav(prev.pavement) !== pav(s.pavement)) W(`joint ${prev.id} → ${s.id}: pavement profile changes ${pav(prev.pavement)} → ${pav(s.pavement)}`);
    } else if (path.origin && Math.hypot(s.start.x - path.origin.x, s.start.y - path.origin.y, s.start.z - path.origin.z) > TOL_POS) {
      E(`first segment does not start at path.origin`);
    }
    prev = s;
  });

  // §7 / §9: the run as a whole
  const total = path.segments.reduce((a, s) => a + (s.len || 0), 0);
  const last = path.segments[path.segments.length - 1];
  if (last && path.role === 'stage') {
    if (!['street', 'lane'].includes(last.kind)) E(`last segment ${last.id} is "${last.kind}"; the run has to end on a street or lane at the datum (§7)`);
    if (Math.abs(last.yOut) > 0.05) E(`last segment ${last.id} ends at y=${last.yOut}; the runner has to arrive back at the datum (§7)`);
  }
  if (path.role === 'stage') {
    if (total < 2000) E(`stage length ${total.toFixed(0)} m is under 2,000 m: that is a slice, not a stage`);
    else if (total < 2600) E(`stage length ${total.toFixed(0)} m is under the 2,600 m floor (${(0.0937 * total / 60).toFixed(2)} min of play)`);
    else if (total < 3000 || total > 3400) W(`stage length ${total.toFixed(0)} m is outside the 3,000-3,400 m band that makes the 5:00 cap`);
    if (path.segments.length < 30) E(`stage has ${path.segments.length} segments; the budget is 45-65, minimum 30`);
    if (path.segments.length > 90) E(`stage has ${path.segments.length} segments; the budget is 45-65, maximum 90`);
    let run = 0;
    path.segments.forEach((s, i) => {
      const prev = path.segments[i - 1];
      const changes = !prev || prev.kind !== s.kind || Math.abs(s.dirOut - s.dirIn) >= 20 * Math.PI / 180;
      run = changes ? s.len : run + s.len;
      if (run > 180) { E(`${s.id}: ${run.toFixed(0)} m without a change of place; the cadence limit is 180 m (§9)`); run = s.len; }
    });
    if (!path.segments.some(s => s.yOut < s.yIn - 1e-6)) W('no descending segment: the route climbs and never comes down (§7)');
  }

  // §6 anchors
  if (anchors && Array.isArray(anchors.segments)) {
    const byId = {};
    path.segments.forEach(s => byId[s.id] = s);
    anchors.segments.forEach((a, i) => {
      const s = byId[a.seg];
      const at = `anchors[${i}] ${a.seg}`;
      if (!s) { E(`${at}: unknown segment id`); return; }
      (a.anchors || []).forEach((an, j) => {
        const bt = `${at} anchor[${j}] ${an.name || '(no name)'}`;
        if (!an.name) E(`${bt}: missing name`);
        if (!(an.s >= 0 && an.s <= s.len)) E(`${bt}: s=${an.s} outside 0..${s.len}`);
        /* the width at this anchor's own s, not at the entry: on a segment that
           widens, a u that is legal at the entry is in the middle of the road
           by the exit */
        const kk = s.len ? an.s / s.len : 0;
        const wAt = s.wIn + (s.wOut - s.wIn) * kk;
        const half = wAt / 2;
        const pavd = s.pavement && s.pavement !== 'none' ? s.pavement.left : null;
        const pw = pavd ? pavd.wIn + (pavd.wOut - pavd.wIn) * kk : 0;
        if (pavd) {
          if (Math.abs(an.u) < half - 0.05 || Math.abs(an.u) > half + pw + 0.05) {
            E(`${bt}: u=${an.u} is not on the pavement at s=${an.s}: the road edge there is ${half.toFixed(2)} and the pavement runs to ${(half + pw).toFixed(2)}`);
          }
        } else if (Math.abs(an.u) > half + 0.6) {
          E(`${bt}: u=${an.u} is outside the segment at s=${an.s} (half-width ${half.toFixed(2)})`);
        }
        if (!isFinite(an.y)) E(`${bt}: y is not a number`);
      });
      if (a.hazardWindow) {
        const [h0, h1] = a.hazardWindow;
        if (!(h1 > h0)) { if (s.len >= 8) E(`${at}: hazardWindow is empty`); }
        if (h0 < 4 - 1e-9) E(`${at}: hazardWindow starts at ${h0}; the first 4 m are reserved for the entry read`);
        if (h1 > s.len + 1e-9) E(`${at}: hazardWindow ends past the segment (${h1} > ${s.len})`);
        if (s.gap) {
          const g0 = s.gap.sStart - 6, g1 = s.gap.sEnd + 6;
          if (h0 < g1 && h1 > g0) E(`${at}: hazardWindow overlaps the gap's 6 m exclusion (${g0}..${g1})`);
        }
      }
      if (a.hazardLanes) {
        const us = a.hazardLanes.map(l => l.u).sort((x, y) => x - y);
        const want = LANES.slice().sort((x, y) => x - y);
        if (us.length !== 3 || us.some((u, k) => Math.abs(u - want[k]) > 1e-6)) {
          E(`${at}: hazardLanes ${JSON.stringify(us)} must be the signed-off lanes ${JSON.stringify(want)}`);
        }
      }
      if (a.walkBand && s.pavement && s.pavement !== 'none') {
        /* The band is expressed against the road edge, not as a fixed u, so it
           follows the width along the segment: u runs from w(s)/2 + fromEdge to
           w(s)/2 + width. A fixed u on a segment that widens leaves a
           pedestrian standing in the middle of the road by the exit. */
        ['left', 'right'].forEach(side => {
          const b = a.walkBand[side];
          if (!b) { W(`${at}: no walkBand.${side}`); return; }
          if (b.uMin !== undefined || b.uMax !== undefined) {
            E(`${at}: walkBand.${side} uses fixed u bounds; express it as {fromEdge, width} so it follows the segment's width`);
            return;
          }
          const pav = s.pavement[side];
          const pw = pav ? Math.min(pav.wIn, pav.wOut) : 0;
          if (!(b.fromEdge >= 0 && b.fromEdge <= 0.5)) E(`${at}: walkBand.${side}.fromEdge ${b.fromEdge} must be 0 to 0.5 m`);
          if (!(b.width > 0)) E(`${at}: walkBand.${side}.width must be positive`);
          if (Math.abs((b.fromEdge + b.width) - pw) > 0.05) {
            E(`${at}: walkBand.${side} runs from w/2 + ${b.fromEdge} to w/2 + ${(b.fromEdge + b.width).toFixed(2)}, but the pavement zone ends at w/2 + ${pw} (the building line)`);
          }
        });
      }
    });
  }

  // §5 profiles referenced by the table
  if (profiles) {
    const keys = new Set(Object.keys(profiles));
    path.segments.forEach(s => {
      if (s.surface && !keys.has(s.surface)) E(`${s.id}: surface "${s.surface}" is not in profiles.json`);
      if (s.dress && !keys.has(s.dress)) E(`${s.id}: dress "${s.dress}" is not in profiles.json`);
      if (s.pavement && s.pavement !== 'none') {
        ['left', 'right'].forEach(k => {
          const pr = s.pavement[k] && s.pavement[k].profile;
          if (pr && !keys.has(pr)) E(`${s.id}: pavement.${k}.profile "${pr}" is not in profiles.json`);
        });
      }
    });
  }
  return { errors, warnings };
}

/* ---------- self test: the worked example must pass, a broken one must fail ---------- */
function findExample(name) {
  const tries = [
    path.join(__dirname, '..', 'path', 'example', name),
    path.join(__dirname, name),
    path.join(process.cwd(), name)
  ];
  for (const t of tries) if (fs.existsSync(t)) return t;
  throw new Error('--self-test needs ' + name + ' beside this script or in path/example/');
}

function selfTest() {
  const example = JSON.parse(fs.readFileSync(findExample('path.json'), 'utf8'));
  const anchors = JSON.parse(fs.readFileSync(findExample('anchors.json'), 'utf8'));
  const profiles = JSON.parse(fs.readFileSync(findExample('profiles.json'), 'utf8'));
  const ok = validate(example, anchors, profiles);
  const bad = JSON.parse(JSON.stringify(example));
  bad.segments[2].wIn += 0.5;                 // breaks a joint width
  bad.segments[3].end.x += 2;                 // breaks the supplied end
  bad.segments[4].gap = { sStart: 1, sEnd: 9 }; // gap on a non-roof, too wide
  const broke = validate(bad, anchors, profiles);
  const pass = ok.errors.length === 0 && broke.errors.length >= 3;
  console.log(JSON.stringify({
    exampleErrors: ok.errors, exampleWarnings: ok.warnings,
    brokenErrors: broke.errors, selfTest: pass ? 'PASS' : 'FAIL'
  }, null, 1));
  process.exit(pass ? 0 : 1);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--arc-test')) { console.log(JSON.stringify(arcTest(), null, 1)); process.exit(0); }
  if (args.includes('--self-test')) selfTest();
  const files = args.filter(a => !a.startsWith('--'));
  if (!files.length) { console.error('usage: node tools/validate-path.js path/path.json [path/anchors.json] [path/profiles.json] [--json]'); process.exit(2); }
  const read = (f) => f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
  const path = read(files[0]);
  const anchors = read(files[1]);
  const profiles = read(files[2]);
  const res = validate(path, anchors, profiles);
  const out = { path: files[0], errors: res.errors, warnings: res.warnings, verdict: res.errors.length ? 'REJECT' : 'ACCEPT' };
  if (args.includes('--json')) console.log(JSON.stringify(out, null, 1));
  else {
    console.log(`${out.verdict}  ${files[0]}`);
    res.errors.forEach(e => console.log('  ERROR   ' + e));
    res.warnings.forEach(w => console.log('  warning ' + w));
    if (!res.errors.length) console.log(`  ${(path.segments || []).length} segments, ${(path.segments || []).reduce((a, s) => a + s.len, 0).toFixed(1)} m`);
  }
  process.exit(res.errors.length ? 1 : 0);
}

module.exports = { validate, segmentEnd, arcTest };
