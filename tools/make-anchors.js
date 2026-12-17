#!/usr/bin/env node
/* make-anchors.js — derive anchors.json for a path table.
 *
 *   node tools/make-anchors.js path/path.json [out.json]
 *
 * Walk bands are expressed against the road edge ({fromEdge, width}) so they
 * follow the segment's width, and every anchor's u is computed from w at its own
 * s. Nothing here is hand-typed, so a segment that changes width cannot end up
 * with a band or an anchor pinned to its entry.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const r4 = x => Math.round(x * 10000) / 10000;

function wAt(seg, s) {
  const k = seg.len ? Math.min(1, Math.max(0, s / seg.len)) : 0;
  return seg.wIn + (seg.wOut - seg.wIn) * k;
}

function anchorsFor(table) {
  return {
    segments: table.segments.map(seg => {
      const pav = seg.pavement && seg.pavement !== 'none' ? seg.pavement.left : null;
      const pw = pav ? Math.min(pav.wIn, pav.wOut) : 0;
      const out = { seg: seg.id, anchors: [], hazardLanes: [{ u: -2.35 }, { u: 0 }, { u: 2.35 }] };
      const edgeAt = (s) => wAt(seg, s) / 2;

      if (pav) {
        out.walkBand = {
          left: { fromEdge: 0.1, width: r4(pw - 0.1), y: 0.15 },
          right: { fromEdge: 0.1, width: r4(pw - 0.1), y: 0.15 }
        };
        const sa = seg.len * 0.3, sb = seg.len * 0.7;
        out.anchors.push({ name: 'shopfront-a', kind: 'facade', s: r4(sa), u: r4(-(edgeAt(sa) + pw - 0.15)), y: 0.15, facing: 'left' });
        out.anchors.push({ name: 'shopfront-b', kind: 'facade', s: r4(sb), u: r4(edgeAt(sb) + pw - 0.15), y: 0.15, facing: 'right' });
        out.anchors.push({ name: 'kerb-gap', kind: 'access', s: r4(seg.len * 0.5), u: r4(-edgeAt(seg.len * 0.5)), y: 0 });
        if (seg.type === 'arc') {
          const sm = seg.len * 0.5;
          out.anchors.push({ name: 'corner-inner', kind: 'edge', s: r4(sm), u: r4(seg.arcDir > 0 ? edgeAt(sm) : -edgeAt(sm)), y: 0 });
        }
      } else if (seg.kind === 'interior') {
        const sm = seg.len * 0.45, ss = seg.len * 0.65;
        out.anchors.push({ name: 'counter', kind: 'prop', s: r4(sm), u: r4(-(edgeAt(sm) - 1.1)), y: 0.15, facing: 'left' });
        out.anchors.push({ name: 'shelves', kind: 'prop', s: r4(ss), u: r4(edgeAt(ss) - 0.7), y: 0.15, facing: 'right' });
        out.anchors.push({ name: 'portal-lip', kind: 'edge', s: 0, u: 0, y: seg.yIn });
        if (seg.step) out.anchors.push({ name: 'threshold-riser', kind: 'edge', s: seg.step.s, u: 0, y: seg.yIn });
      } else if (seg.kind === 'stair') {
        out.anchors.push({ name: 'stair-lip', kind: 'edge', s: 0, u: r4(-edgeAt(0)), y: 0 });
        out.anchors.push({ name: 'landing', kind: 'edge', s: seg.len, u: r4(edgeAt(seg.len)), y: r4(seg.yOut - seg.yIn) });
      } else if (seg.kind === 'roof') {
        out.anchors.push({ name: 'parapet-l', kind: 'edge', s: 0, u: r4(-edgeAt(0)), y: 0 });
        out.anchors.push({ name: 'parapet-r', kind: 'edge', s: 0, u: r4(edgeAt(0)), y: 0 });
        if (seg.gap) {
          out.anchors.push({ name: 'gap-lip', kind: 'edge', s: seg.gap.sStart, u: 0, y: 0 });
          out.anchors.push({ name: 'gap-far', kind: 'edge', s: seg.gap.sEnd, u: 0, y: 0 });
        }
        if (seg.drop) out.anchors.push({ name: 'drop-lip', kind: 'edge', s: seg.drop.s, u: 0, y: 0 });
      }
      const w = seg.gap ? [4, r4(seg.gap.sStart - 6)] : (seg.len >= 8 ? [4, r4(seg.len - 2)] : null);
      if (w && w[1] > w[0]) out.hazardWindow = w;
      return out;
    })
  };
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node tools/make-anchors.js path/path.json [out.json]'); process.exit(2); }
  const table = JSON.parse(fs.readFileSync(file, 'utf8'));
  const out = process.argv[3] || path.join(path.dirname(file), path.basename(file).replace('path.json', 'anchors.json'));
  fs.writeFileSync(out, JSON.stringify(anchorsFor(table), null, 1));
  console.log(JSON.stringify({ wrote: out, segments: table.segments.length }, null, 1));
}

module.exports = { anchorsFor, wAt };
