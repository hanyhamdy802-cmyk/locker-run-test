#!/usr/bin/env node
/* make-anchors.js — derive anchors.json for a path table.
 *
 *   node tools/make-anchors.js path/path.json [out.json]
 *
 * Walk bands are expressed against the road edge ({fromEdge, width}) so they
 * follow the segment's width, and every anchor's u is computed from w at its own
 * s. Nothing here is hand-typed, so a segment that changes width cannot end up
 * with a band or an anchor pinned to its entry.
 *
 * Every anchor carries halfWidth, the half of the footprint it needs on the
 * pavement, so the footprint can be audited: |u| - halfWidth to |u| + halfWidth
 * has to sit inside the pavement zone at that anchor's own s. Facade, access and
 * edge anchors are lines rather than footprints and carry 0.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const r4 = x => Math.round(x * 10000) / 10000;

function wAt(seg, s) {
  const k = seg.len ? Math.min(1, Math.max(0, s / seg.len)) : 0;
  return seg.wIn + (seg.wOut - seg.wIn) * k;
}
/* the pavement's own width at s, so a pavement that tapers is followed too */
function pavAt(seg, side, s) {
  const p = seg.pavement && seg.pavement !== 'none' ? seg.pavement[side] : null;
  if (!p) return null;
  const k = seg.len ? Math.min(1, Math.max(0, s / seg.len)) : 0;
  return p.wIn + (p.wOut - p.wIn) * k;
}

/* A prop slot stands on the pavement with its inner edge 0.20 m out from the
   kerb face, which is the same anchoring the engine uses for a prop of any
   width (baseX = w/2 + 0.20 + width/2). A slot is 1.7 m wide, so a prop up to
   1.7 m wide fits the 2.85 m pavement with room left to walk. */
const SLOT_HW = 0.85, SLOT_KERB_GAP = 0.20;

function anchorsFor(table) {
  return {
    segments: table.segments.map(seg => {
      const pavL = seg.pavement && seg.pavement !== 'none' ? seg.pavement.left : null;
      const pavR = seg.pavement && seg.pavement !== 'none' ? seg.pavement.right : null;
      const out = { seg: seg.id, anchors: [], hazardLanes: [{ u: -2.35 }, { u: 0 }, { u: 2.35 }] };
      const edgeAt = (s) => wAt(seg, s) / 2;

      if (pavL || pavR) {
        const bL = pavL ? { fromEdge: 0.1, width: r4(pavL.wIn - 0.1), y: pavL.h } : null;
        const bR = pavR ? { fromEdge: 0.1, width: r4(pavR.wIn - 0.1), y: pavR.h } : null;
        out.walkBand = { left: bL, right: bR };
        /* the band in metres at three s values, so the taper is visible in the
           file itself rather than only in a report */
        out.bandSamples = [0, seg.len / 2, seg.len].map(sv => ({
          s: r4(sv),
          left: bL ? { uMin: r4(-(edgeAt(sv) + bL.fromEdge)), uMax: r4(-(edgeAt(sv) + bL.fromEdge + bL.width)) } : null,
          right: bR ? { uMin: r4(edgeAt(sv) + bR.fromEdge), uMax: r4(edgeAt(sv) + bR.fromEdge + bR.width) } : null,
        }));
        const sa = seg.len * 0.3, sb = seg.len * 0.7;
        out.anchors.push({ name: 'shopfront-a', kind: 'facade', s: r4(sa), u: r4(-(edgeAt(sa) + (pavAt(seg, 'left', sa) || 0) - 0.15)), y: 0.15, halfWidth: 0, facing: 'left' });
        out.anchors.push({ name: 'shopfront-b', kind: 'facade', s: r4(sb), u: r4(edgeAt(sb) + (pavAt(seg, 'right', sb) || 0) - 0.15), y: 0.15, halfWidth: 0, facing: 'right' });
        out.anchors.push({ name: 'kerb-gap', kind: 'access', s: r4(seg.len * 0.5), u: r4(-edgeAt(seg.len * 0.5)), y: 0, halfWidth: 0, facing: 'left' });
        if (seg.type === 'arc') {
          const sm = seg.len * 0.5;
          out.anchors.push({ name: 'corner-inner', kind: 'edge', s: r4(sm), u: r4(seg.arcDir > 0 ? edgeAt(sm) : -edgeAt(sm)), y: 0, halfWidth: 0 });
        }
        /* prop slots: against the kerb, alternating sides, clear of the entry
           read and the exit read */
        let k = 0;
        for (let sv = 12; sv <= seg.len - 10; sv += 15) {
          const side = (k % 2 === 0) ? -1 : 1;
          const sideName = side < 0 ? 'left' : 'right';
          if (!(side < 0 ? pavL : pavR)) { k++; continue; }
          out.anchors.push({
            name: `prop-slot-${k + 1}`, kind: 'prop', s: r4(sv),
            u: r4(side * (edgeAt(sv) + SLOT_KERB_GAP + SLOT_HW)), y: 0.15,
            halfWidth: SLOT_HW, facing: sideName,
          });
          k++;
        }
        if (!k && seg.len >= 8) {
          const sm = seg.len * 0.5, side = pavR ? 1 : -1;
          out.anchors.push({
            name: 'prop-slot-1', kind: 'prop', s: r4(sm),
            u: r4(side * (edgeAt(sm) + SLOT_KERB_GAP + SLOT_HW)), y: 0.15,
            halfWidth: SLOT_HW, facing: side > 0 ? 'right' : 'left',
          });
        }
      } else if (seg.kind === 'interior') {
        /* no pavement inside: these are floor anchors, placed against the wall
           line at their own s, and audited against the floor half-width instead
           of a pavement zone */
        out.walkBand = null;
        const put = (name, sv, inset, hw, facing) => {
          const e = edgeAt(sv);
          out.anchors.push({ name, kind: 'prop', s: r4(sv), u: r4((facing === 'left' ? -1 : 1) * (e - inset)), y: r4(seg.yIn + (seg.step ? seg.step.rise : 0)), halfWidth: hw, facing });
        };
        put('counter', seg.len * 0.45, 1.2, 0.9, 'left');
        put('shelves', seg.len * 0.65, 0.6, 0.45, 'right');
        put('shelf-2', seg.len * 0.35, 0.6, 0.45, 'right');
        out.anchors.push({ name: 'portal-lip', kind: 'edge', s: 0, u: 0, y: seg.yIn, halfWidth: 0 });
        if (seg.step) out.anchors.push({ name: 'threshold-riser', kind: 'edge', s: seg.step.s, u: 0, y: seg.yIn, halfWidth: 0 });
      } else if (seg.kind === 'stair') {
        out.anchors.push({ name: 'stair-lip', kind: 'edge', s: 0, u: r4(-edgeAt(0)), y: 0, halfWidth: 0 });
        out.anchors.push({ name: 'landing', kind: 'edge', s: seg.len, u: r4(edgeAt(seg.len)), y: r4(seg.yOut - seg.yIn), halfWidth: 0 });
      } else if (seg.kind === 'roof') {
        out.anchors.push({ name: 'parapet-l', kind: 'edge', s: 0, u: r4(-edgeAt(0)), y: 0, halfWidth: 0 });
        out.anchors.push({ name: 'parapet-r', kind: 'edge', s: 0, u: r4(edgeAt(0)), y: 0, halfWidth: 0 });
        if (seg.gap) {
          out.anchors.push({ name: 'gap-lip', kind: 'edge', s: seg.gap.sStart, u: 0, y: 0, halfWidth: 0 });
          out.anchors.push({ name: 'gap-far', kind: 'edge', s: seg.gap.sEnd, u: 0, y: 0, halfWidth: 0 });
        }
        if (seg.drop) out.anchors.push({ name: 'drop-lip', kind: 'edge', s: seg.drop.s, u: 0, y: 0, halfWidth: 0 });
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
  const doc = anchorsFor(table);
  fs.writeFileSync(out, JSON.stringify(doc, null, 1));
  const counts = doc.segments.map(s => `${s.seg}:${s.anchors.length}`).join(' ');
  console.log(JSON.stringify({ wrote: out, segments: table.segments.length, anchors: counts }, null, 1));
}

module.exports = { anchorsFor, wAt, pavAt };
