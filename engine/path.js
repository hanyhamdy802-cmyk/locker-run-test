/* ============================================================================
   PATH ENGINE — a route of joined segments, and the game follows it.

   This is the engine half of PATH-CONTRACT.md. It reads a segment table
   (path/example/path.json today, Omar's path/path.json when it lands), samples
   it, and answers the four questions the game asks of the world:

     frame(s)   where the centreline is, which way it points, how wide it is,
                how high the road surface is, at s metres from the start
     point(s,u) the same, u metres to the right of the centreline
     groundAt(s) the elevation the runner stands on, or null over a gap
     placeLocal(obj,s,u) put a world object into the camera's frame

   It also builds the route's geometry: a placeholder built from the table
   itself, one mesh group per segment, in world coordinates. When Omar's GLBs
   arrive they replace buildSegment()'s output for that segment and nothing
   else in the game changes.

   Loaded by index.html only when the page asks for ?slice=1. Stage 1 keeps its
   own hardcoded straight street, so nothing that exists can regress.
   ============================================================================ */
(function () {
  'use strict';

  var TABLE = null, SEG = [], TOTAL = 0, GROUP = null;
  var STEP = 1.0;              // metres between cross-sections, per the contract
  var KERB_H = 0.15;           // pavement height above the road surface
  var SLAB = 0.35;             // how thick the ground slab is, so the edge shows
  var CLEAR = 9.0;             // interior clear height (contract minimum 6.6)

  /* ---------------- the table ---------------- */

  function load(url) {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, false);          // a local 20 KB table; init waits for it
    xhr.send(null);
    if (xhr.status !== 200 && xhr.status !== 0) throw new Error('path table ' + url + ' -> HTTP ' + xhr.status);
    setTable(JSON.parse(xhr.responseText));
    return TABLE;
  }

  function setTable(json) {
    TABLE = json;
    SEG = [];
    var s0 = 0, prev = null;
    (json.segments || []).forEach(function (seg) {
      var s = {
        raw: seg, id: seg.id, kind: seg.kind, type: seg.type,
        len: seg.len, s0: s0, s1: s0 + seg.len,
        hIn: seg.dirIn, hOut: seg.dirOut, r: seg.r || 0, arcDir: seg.arcDir || 0,
        yIn: seg.yIn, yOut: seg.yOut, wIn: seg.wIn, wOut: seg.wOut,
        p0: { x: seg.start.x, y: seg.start.y, z: seg.start.z },
        gap: seg.gap || null, drop: seg.drop || null, step: seg.step || null, stairs: seg.stairs || null,
        dress: seg.dress || null, enclosed: !!seg.enclosed,
        clearance: seg.clearance || 0, surface: seg.surface,
        pavement: seg.pavement && seg.pavement !== 'none' ? seg.pavement : null
      };
      /* the table is contiguous; if a start disagrees with the previous end the
         validator has already rejected it, but clamp so the engine never
         teleports: trust the integration, not the typed start */
      if (prev) { s.p0 = { x: prev.endX, y: prev.yOut, z: prev.endZ }; }
      var e = segEnd(s);
      s.endX = e.x; s.endZ = e.z;
      SEG.push(s); s0 = s.s1; prev = s;
    });
    TOTAL = s0;
    return TOTAL;
  }

  /* position at the end of a segment, integrated the way frame() samples it */
  function segEnd(seg) {
    if (seg.type === 'arc') {
      var d = seg.arcDir || 1, r = seg.r, a = (seg.len / r) * d;
      return {
        x: seg.p0.x + d * r * (Math.cos(seg.hIn) - Math.cos(seg.hIn + a)),
        z: seg.p0.z + d * r * (Math.sin(seg.hIn) - Math.sin(seg.hIn + a))
      };
    }
    return {
      x: seg.p0.x + Math.sin(seg.hIn) * seg.len,
      z: seg.p0.z - Math.cos(seg.hIn) * seg.len
    };
  }

  function segAt(s) {
    if (s <= 0) return SEG[0];
    for (var i = 0; i < SEG.length; i++) if (s < SEG[i].s1) return SEG[i];
    return SEG[SEG.length - 1];
  }

  /* ---------------- sampling ---------------- */

  function frame(s) {
    if (!SEG.length) return { x: 0, y: 0, z: -s, h: 0, w: 9.6, seg: null, t: 0 };
    s = Math.max(0, Math.min(TOTAL, s));
    var seg = segAt(s), t = s - seg.s0;
    if (t > seg.len) t = seg.len;
    var k = seg.len ? t / seg.len : 0;
    var h = seg.hIn + (seg.hOut - seg.hIn) * k;
    var x, z;
    if (seg.type === 'arc') {
      var d = seg.arcDir || 1, r = seg.r, a = (t / r) * d;
      x = seg.p0.x + d * r * (Math.cos(seg.hIn) - Math.cos(seg.hIn + a));
      z = seg.p0.z + d * r * (Math.sin(seg.hIn) - Math.sin(seg.hIn + a));
    } else {
      x = seg.p0.x + Math.sin(seg.hIn) * t;
      z = seg.p0.z - Math.cos(seg.hIn) * t;
    }
    return {
      x: x, z: z, h: h, y: elevAt(seg, t),
      w: seg.wIn + (seg.wOut - seg.wIn) * k, seg: seg, t: t
    };
  }

  /* the road surface at t metres into a segment: a slope, except where a drop
     cuts it into two flat levels */
  function elevAt(seg, t) {
    if (seg.step && t >= seg.step.s) return seg.yIn + seg.step.rise;
    if (seg.step) return seg.yIn;
    if (seg.drop && t >= seg.drop.s) return seg.yIn - seg.drop.height;
    if (seg.drop) return seg.yIn;
    return seg.yIn + (seg.yOut - seg.yIn) * (seg.len ? t / seg.len : 0);
  }

  function point(s, u) {
    var f = frame(s);
    return { x: f.x + Math.cos(f.h) * u, y: f.y, z: f.z + Math.sin(f.h) * u, h: f.h, w: f.w, seg: f.seg, t: f.t };
  }

  /* the ground the runner stands on at s, or null where there is a hole */
  function groundAt(s) {
    if (!SEG.length) return 0;
    var seg = segAt(s), t = s - seg.s0;
    if (seg.gap && t > seg.gap.sStart && t < seg.gap.sEnd) return null;
    return elevAt(seg, t);
  }

  /* put a world object into the camera's frame: the frame is the group the game
     already moves along the path, so this is the inverse of that transform */
  function placeLocal(obj, s, u, camS) {
    var c = frame(camS), p = point(s, u);
    var dx = p.x - c.x, dz = p.z - c.z;
    var ch = Math.cos(c.h), sh = Math.sin(c.h);
    obj.position.set(dx * ch + dz * sh, p.y, -dx * sh + dz * ch);
    obj.rotation.y = -(p.h - c.h);
  }

  /* ---------------- geometry: a small batcher ---------------- */

  function Batch() { this.pos = []; this.uv = []; this.idx = []; this.n = 0; }

  Batch.prototype.quad = function (a, b, c, d, uw, uh) {
    var i = this.n;
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    this.uv.push(0, 0, uw || 1, 0, uw || 1, uh || 1, 0, uh || 1);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
    this.n += 4;
  };

  /* an upright box, rotated about Y: the workhorse for walls, blocks, props */
  Batch.prototype.box = function (cx, cy, cz, sx, sy, sz, rotY) {
    var hx = sx / 2, hy = sy / 2, hz = sz / 2;
    var co = Math.cos(rotY || 0), si = Math.sin(rotY || 0);
    var self = this;
    function P(x, y, z) { return [cx + x * co + z * si, cy + y, cz - x * si + z * co]; }
    // +Y top, -Y bottom
    this.quad(P(-hx, hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), P(-hx, hy, hz), sx, sz);
    this.quad(P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, -hy, -hz), P(-hx, -hy, -hz), sx, sz);
    // four sides
    this.quad(P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz), sx, sy);
    this.quad(P(hx, -hy, -hz), P(-hx, -hy, -hz), P(-hx, hy, -hz), P(hx, hy, -hz), sx, sy);
    this.quad(P(hx, -hy, hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), sz, sy);
    this.quad(P(-hx, -hy, -hz), P(-hx, -hy, hz), P(-hx, hy, hz), P(-hx, hy, -hz), sz, sy);
    return this;
  };

  Batch.prototype.geometry = function () {
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  };

  /* sweep a closed cross-section along a segment: the road, the pavements, the
     walls and the ceilings are all this, so width and elevation interpolate the
     way the engine samples them */
  function sweep(seg, profFn, tFrom, tTo, uScale) {
    var b = new Batch(), t0 = tFrom === undefined ? 0 : tFrom, t1 = tTo === undefined ? seg.len : tTo;
    var n = Math.max(2, Math.ceil((t1 - t0) / STEP) + 1);
    var rings = [];
    for (var i = 0; i < n; i++) {
      var t = t0 + (t1 - t0) * (i / (n - 1));
      var f = frame(seg.s0 + t);
      var prof = profFn(t, f.w);
      rings.push(prof.map(function (pt) {
        return [f.x + Math.cos(f.h) * pt[0], elevAt(seg, t) + pt[1], f.z + Math.sin(f.h) * pt[0]];
      }));
    }
    var m = rings[0].length;
    for (var r = 0; r < rings.length - 1; r++) {
      for (var e = 0; e < m; e++) {
        var e2 = (e + 1) % m;
        var a = rings[r][e], bb = rings[r][e2], c = rings[r + 1][e2], d = rings[r + 1][e];
        b.quad(a, bb, c, d, uScale || 1, STEP * (uScale || 1));
      }
    }
    // end caps, so a slab edge reads as a thickness rather than a paper edge
    capRing(b, rings[0], true);
    capRing(b, rings[rings.length - 1], false);
    return b;
  }
  function capRing(b, ring, flip) {
    for (var i = 1; i < ring.length - 1; i++) {
      if (flip) b.quad(ring[0], ring[i + 1], ring[i], ring[0], 1, 1);
      else b.quad(ring[0], ring[i], ring[i + 1], ring[0], 1, 1);
    }
  }

  /* ---------------- textures (placeholder, generated) ---------------- */

  var MATS = null;
  function tex(w, h, fn) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var g = c.getContext('2d'); fn(g, w, h);
    var t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
  function materials() {
    if (MATS) return MATS;
    var asphalt = tex(256, 256, function (g, w, h) {
      g.fillStyle = '#4a4a4c'; g.fillRect(0, 0, w, h);
      for (var i = 0; i < 2600; i++) {
        g.fillStyle = ['#565658', '#3f3f41', '#606062', '#454547'][i % 4];
        g.fillRect(Math.random() * w, Math.random() * h, 1.6, 1.6);
      }
      g.strokeStyle = 'rgba(30,30,32,.5)'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(0, h * 0.5); g.lineTo(w, h * 0.5 + 3); g.stroke();
    });
    var pave = tex(256, 256, function (g, w, h) {
      g.fillStyle = '#b9b2a4'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#9a9385'; g.lineWidth = 2;
      for (var y = 0; y < h; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
      for (var x = 0; x < w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
      for (var i = 0; i < 700; i++) { g.fillStyle = 'rgba(120,112,100,.16)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    });
    var wall = tex(256, 512, function (g, w, h) {
      g.fillStyle = '#c9a878'; g.fillRect(0, 0, w, h);
      for (var i = 0; i < 1800; i++) { g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
      for (var wy = 40; wy < h - 40; wy += 96) {
        for (var wx = 24; wx < w - 40; wx += 78) {
          g.fillStyle = '#2a2a30'; g.fillRect(wx, wy, 46, 62);
          g.fillStyle = '#5c7f96'; g.fillRect(wx + 3, wy + 3, 40, 56);
          g.fillStyle = 'rgba(255,255,255,.28)'; g.fillRect(wx + 3, wy + 3, 40, 16);
          g.fillStyle = '#8a7350'; g.fillRect(wx - 4, wy + 62, 54, 5);
        }
      }
    });
    var shopfloor = tex(256, 256, function (g, w, h) {
      g.fillStyle = '#8d6f4e'; g.fillRect(0, 0, w, h);
      for (var y = 0; y < h; y += 42) for (var x = 0; x < w; x += 42) {
        g.fillStyle = ((x + y) / 42) % 2 ? '#9a7a56' : '#836446';
        g.fillRect(x + 1, y + 1, 40, 40);
      }
    });
    var concrete = tex(256, 256, function (g, w, h) {
      g.fillStyle = '#9c9a95'; g.fillRect(0, 0, w, h);
      for (var i = 0; i < 2200; i++) { g.fillStyle = 'rgba(70,70,70,.14)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    });
    var roofdeck = tex(256, 256, function (g, w, h) {
      /* roof membrane, not tarmac: a warm grey sheet with seams, patches and
         gravel. No long straight markings anywhere on it. */
      g.fillStyle = '#7c7466'; g.fillRect(0, 0, w, h);
      for (var i = 0; i < 3200; i++) { g.fillStyle = ['#857c6d', '#726a5d', '#8d8475', '#6b6458'][i % 4]; g.fillRect(Math.random() * w, Math.random() * h, 2.2, 2.2); }
      g.strokeStyle = 'rgba(58,53,46,.55)'; g.lineWidth = 2;
      for (var sy = 0; sy < h; sy += 64) { g.beginPath(); g.moveTo(0, sy); g.lineTo(w, sy); g.stroke(); }
      g.strokeStyle = 'rgba(58,53,46,.32)';
      g.beginPath(); g.moveTo(w * 0.5, 0); g.lineTo(w * 0.5, h); g.stroke();
      for (var p2 = 0; p2 < 5; p2++) {
        g.fillStyle = p2 % 2 ? 'rgba(122,110,94,.5)' : 'rgba(94,86,74,.45)';
        g.fillRect((p2 * 71) % w, (p2 * 103) % h, 34 + (p2 % 3) * 12, 22 + (p2 % 2) * 10);
      }
    });
    function std(map, rough, rep) {
      if (map) { map = map.clone(); map.needsUpdate = true; map.repeat.set(rep[0], rep[1]); }
      return new THREE.MeshStandardMaterial({ map: map || null, roughness: rough, metalness: 0.03, side: THREE.DoubleSide });
    }
    MATS = {
      road: std(asphalt, 0.95, [1, 1]),
      pave: std(pave, 0.9, [1, 1]),
      wall: std(wall, 0.9, [1, 1]),
      floor: std(shopfloor, 0.75, [1, 1]),
      concrete: std(concrete, 0.95, [1, 1]),
      roof: std(roofdeck, 0.95, [1, 1]),
      dark: new THREE.MeshStandardMaterial({ color: 0x2a2b30, roughness: 0.95, metalness: 0.05, side: THREE.DoubleSide }),
      metal: new THREE.MeshStandardMaterial({ color: 0x8f9298, roughness: 0.5, metalness: 0.5 }),
      lamp: new THREE.MeshStandardMaterial({ color: 0xffe6b0, emissive: 0xffc76a, emissiveIntensity: 0.9, roughness: 0.6 }),
      below: new THREE.MeshStandardMaterial({ color: 0x3b4048, roughness: 0.95, metalness: 0.02, side: THREE.DoubleSide }),
      line: new THREE.MeshStandardMaterial({ color: 0xd8d4c8, roughness: 0.85, metalness: 0.0, side: THREE.DoubleSide }),
      /* the shop's own language, so the stairs, the room and the roof are the
         same building as the street below: cream plaster, warm floor, and the
         navy and gold the brand already uses on the runner and the HUD */
      cream: new THREE.MeshStandardMaterial({ color: 0xe4d8bf, roughness: 0.94, metalness: 0.02, side: THREE.DoubleSide }),
      navy: new THREE.MeshStandardMaterial({ color: 0x1b2a4a, roughness: 0.66, metalness: 0.12, side: THREE.DoubleSide }),
      gold: new THREE.MeshStandardMaterial({ color: 0xd9a441, roughness: 0.34, metalness: 0.72, envMapIntensity: 1.1, side: THREE.DoubleSide }),
      pit: new THREE.MeshStandardMaterial({ color: 0x0d0f14, roughness: 0.99, metalness: 0.0, side: THREE.DoubleSide }),
      deep: new THREE.MeshStandardMaterial({ color: 0x1a1c22, roughness: 0.99, metalness: 0.0, side: THREE.DoubleSide }),
      plant: new THREE.MeshStandardMaterial({ color: 0x565c63, roughness: 0.82, metalness: 0.22, side: THREE.DoubleSide })
    };
    return MATS;
  }

  /* ---------------- geometry: one builder per kind ---------------- */

  function addMesh(grp, batch, mat, name, uvRepeat) {
    if (!batch.n) return null;
    var g = batch.geometry();
    if (uvRepeat) {
      var uv = g.getAttribute('uv');
      for (var i = 0; i < uv.count; i++) { uv.setX(i, uv.getX(i) * uvRepeat[0]); uv.setY(i, uv.getY(i) * uvRepeat[1]); }
    }
    var m = new THREE.Mesh(g, mat);
    m.name = name; m.matrixAutoUpdate = false; m.updateMatrix();
    grp.add(m);
    return m;
  }

  /* the road slab, kerb faces, both pavements and the lane lines: the ground
     of a street. The lanes are the game's signed-off three at -2.35, 0, +2.35,
     so the lines sit where they sit on stage 1 and the reads are the same. */
  function buildGround(grp, seg, M) {
    var half = function (w) { return w / 2; };
    var road = sweep(seg, function (t, w) {
      var hw = half(w);
      return [[-hw, 0], [hw, 0], [hw, -SLAB], [-hw, -SLAB]];
    });
    addMesh(grp, road, M.road, 'road', [0.11, 0.11]);
    /* lane lines: a dashed strip each side of the middle lane */
    var lines = new Batch();
    [-1.6, 1.6].forEach(function (u) {
      var b = sweep(seg, function () { return [[u - 0.07, 0.012], [u + 0.07, 0.012], [u + 0.07, 0.008], [u - 0.07, 0.008]]; });
      lines.pos = lines.pos.concat(b.pos); lines.uv = lines.uv.concat(b.uv);
      lines.idx = lines.idx.concat(b.idx.map(function (v) { return v + lines.n; }));
      lines.n += b.n;
    });
    addMesh(grp, lines, M.line, 'lanelines', [1, 1]);
    if (!seg.pavement) return;
    [-1, 1].forEach(function (side) {
      var pw = seg.pavement[side < 0 ? 'left' : 'right'].wIn;
      var b = sweep(seg, function (t, w) {
        var inner = side * half(w), outer = side * (half(w) + pw);
        return [[inner, KERB_H], [outer, KERB_H], [outer, -SLAB], [inner, -SLAB]];
      });
      addMesh(grp, b, M.pave, 'pavement' + (side < 0 ? 'L' : 'R'), [0.34, 0.34]);
      // the kerb face itself, proud of the road so the edge catches light
      var k = sweep(seg, function (t, w) {
        var inner = side * half(w);
        return [[inner, KERB_H], [inner + side * 0.12, KERB_H], [inner + side * 0.12, -0.02], [inner, -0.02]];
      });
      addMesh(grp, k, M.concrete, 'kerb' + (side < 0 ? 'L' : 'R'), [0.5, 0.5]);
    });
  }

  /* the buildings either side: solid blocks, 13.2 m apart, so the street reads
     as a street and the turn is a turn. One draw call for the whole side. */
  function buildBlocks(grp, seg, M, seed) {
    /* lane lines: a dashed strip each side of the middle lane */
    var lines = new Batch();
    [-1.6, 1.6].forEach(function (u) {
      var b = sweep(seg, function () { return [[u - 0.07, 0.012], [u + 0.07, 0.012], [u + 0.07, 0.008], [u - 0.07, 0.008]]; });
      lines.pos = lines.pos.concat(b.pos); lines.uv = lines.uv.concat(b.uv);
      lines.idx = lines.idx.concat(b.idx.map(function (v) { return v + lines.n; }));
      lines.n += b.n;
    });
    addMesh(grp, lines, M.line, 'lanelines', [1, 1]);
    if (!seg.pavement) return;
    var b = new Batch();
    var side = 0;
    var pw = seg.pavement.left.wIn;
    var span = seg.len;
    var count = Math.max(1, Math.round(span / 13.2));
    for (var i = 0; i < count; i++) {
      var t = (i + 0.5) * (span / count);
      var f = frame(seg.s0 + t);
      var rnd = ((seed + i * 37) % 11) / 11;
      var depth = 9 + rnd * 3, height = 13 + ((seed + i * 7) % 5) * 1.6;
      for (var s2 = -1; s2 <= 1; s2 += 2) {
        var u = s2 * (f.w / 2 + pw + depth / 2);
        var p = point(seg.s0 + t, u);
        var wide = Math.min(12.4, span / count - 0.8);
        b.box(p.x, f.y + height / 2, p.z, depth, height, wide, -f.h);
        /* a parapet on the roof, and a balcony over the street: the block reads
           as a building with a top and a front, not as a slab */
        var up = point(seg.s0 + t, s2 * (f.w / 2 + pw + depth / 2 - 0.2));
        b.box(up.x, f.y + height + 0.35, up.z, depth, 0.7, wide, -f.h);
        var bal = point(seg.s0 + t, s2 * (f.w / 2 + pw - 0.45));
        b.box(bal.x, f.y + 3.6, bal.z, 1.1, 0.18, wide * 0.8, -f.h);
        b.box(bal.x, f.y + 4.0, bal.z, 1.1, 0.9, 0.12, -f.h);
        var win = point(seg.s0 + t, s2 * (f.w / 2 + pw + 0.02));
        b.box(win.x, f.y + 1.6, win.z, 0.5, 2.2, wide * 0.55, -f.h);
      }
    }
    addMesh(grp, b, M.wall, 'blocks', [0.085, 0.062]);
  }

  /* interior: floor, walls with thickness, ceiling, and a portal at each end */
  function buildInterior(grp, seg, M) {
    var cl = seg.clearance || CLEAR;
    var floor = sweep(seg, function (t, w) {
      var hw = w / 2;
      return [[-hw, 0], [hw, 0], [hw, -SLAB], [-hw, -SLAB]];
    });
    addMesh(grp, floor, M.floor, 'floor', [0.3, 0.3]);
    var walls = new Batch();
    var n = Math.max(2, Math.ceil(seg.len / 2));
    for (var i = 0; i < n; i++) {
      var t0 = i * seg.len / n, t1 = (i + 1) * seg.len / n;
      var f0 = frame(seg.s0 + t0), f1 = frame(seg.s0 + t1);
      for (var s2 = -1; s2 <= 1; s2 += 2) {
        var u0 = s2 * (f0.w / 2 + 0.2), u1 = s2 * (f1.w / 2 + 0.2);
        var p0 = point(seg.s0 + t0, u0), p1 = point(seg.s0 + t1, u1);
        var mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2;
        var dx = p1.x - p0.x, dz = p1.z - p0.z;
        var len = Math.hypot(dx, dz) + 0.05;
        walls.box(mx, f0.y + cl / 2, mz, 0.4, cl, len, Math.atan2(-dz, dx) + Math.PI / 2);
      }
      // ceiling slab, so the camera is inside a room and not under the sky
      var cp0 = point(seg.s0 + t0, 0), cp1 = point(seg.s0 + t1, 0);
      var cmx = (cp0.x + cp1.x) / 2, cmz = (cp0.z + cp1.z) / 2;
      var cdx = cp1.x - cp0.x, cdz = cp1.z - cp0.z;
      walls.box(cmx, f0.y + cl + 0.2, cmz, f0.w + 0.8, 0.4, Math.hypot(cdx, cdz) + 0.05, Math.atan2(-cdz, cdx) + Math.PI / 2);
    }
    addMesh(grp, walls, M.cream, 'walls', [1, 1]);
    // portals: jambs and a lintel tall enough for the camera to pass under
    var port = new Batch();
    [0, seg.len].forEach(function (t) {
      var f = frame(seg.s0 + t), p = point(seg.s0 + t, 0);
      for (var s3 = -1; s3 <= 1; s3 += 2) {
        var jp = point(seg.s0 + t, s3 * (f.w / 2 - 0.3));
        port.box(jp.x, f.y + cl / 2, jp.z, 0.6, cl, 0.5, -f.h);
      }
      port.box(p.x, f.y + cl + 0.35, p.z, f.w + 1.2, 0.7, 0.5, -f.h);
    });
    // a counter and shelving, so the room has depth inside it
    var mid = seg.s0 + seg.len * 0.45, pf = frame(mid);
    var cp = point(mid, -(pf.w / 2 - 1.1));
    port.box(cp.x, pf.y + 0.55, cp.z, 1.6, 1.1, 3.2, -pf.h);
    var sp = point(seg.s0 + seg.len * 0.68, pf.w / 2 - 0.7);
    port.box(sp.x, pf.y + 1.3, sp.z, 0.5, 2.6, 3.4, -pf.h);
    addMesh(grp, port, M.navy, 'portal', [1, 1]);
  }

  /* stairs: real steps, side walls, a ceiling. The runner's ground is the
     segment slope, and the steps average to it (contract §7). */
  function buildStairs(grp, seg, M) {
    var steps = new Batch(), walls = new Batch();
    var rise = seg.stairs ? seg.stairs.riser : 0.18;
    var tread = seg.stairs ? seg.stairs.tread : 0.72;
    var down = seg.yOut < seg.yIn;
    var n = Math.max(1, Math.floor(seg.len / tread));
    for (var i = 0; i < n; i++) {
      var t = (i + 0.5) * (seg.len / n);
      var f = frame(seg.s0 + t), p = point(seg.s0 + t, 0);
      var yTop = elevAt(seg, t);
      var yBot = yTop - (down ? rise : rise) - SLAB;
      steps.box(p.x, (yTop + yBot) / 2, p.z, f.w, yTop - yBot, seg.len / n + 0.02, -f.h);
    }
    addMesh(grp, steps, M.floor, 'steps', [1, 1]);
    /* a navy nosing on every tread: at speed the step edges are what make a
       staircase read as steps instead of a slope */
    var nose = new Batch();
    for (var q = 0; q < n; q++) {
      var tq = q * (seg.len / n) + 0.04;
      var fq = frame(seg.s0 + tq), pq = point(seg.s0 + tq, 0);
      nose.box(pq.x, elevAt(seg, tq) + 0.006, pq.z, fq.w - 0.12, 0.03, 0.12, -fq.h);
    }
    addMesh(grp, nose, M.navy, 'nosing', [1, 1]);
    var cl = seg.clearance || CLEAR;
    var n2 = Math.max(2, Math.ceil(seg.len / 2));
    for (var j = 0; j < n2; j++) {
      var t0 = j * seg.len / n2, t1 = (j + 1) * seg.len / n2;
      var f0 = frame(seg.s0 + t0), f1 = frame(seg.s0 + t1);
      for (var s2 = -1; s2 <= 1; s2 += 2) {
        var p0 = point(seg.s0 + t0, s2 * (f0.w / 2 + 0.2)), p1 = point(seg.s0 + t1, s2 * (f1.w / 2 + 0.2));
        var mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2;
        var dx = p1.x - p0.x, dz = p1.z - p0.z;
        walls.box(mx, f0.y + cl / 2, mz, 0.4, cl, Math.hypot(dx, dz) + 0.05, Math.atan2(-dz, dx) + Math.PI / 2);
      }
      var c0 = point(seg.s0 + t0, 0), c1 = point(seg.s0 + t1, 0);
      walls.box((c0.x + c1.x) / 2, f0.y + cl + 0.2, (c0.z + c1.z) / 2, f0.w + 0.8, 0.4,
        Math.hypot(c1.x - c0.x, c1.z - c0.z) + 0.05, Math.atan2(-(c1.z - c0.z), c1.x - c0.x) + Math.PI / 2);
    }
    addMesh(grp, walls, M.cream, 'stairwell', [1, 1]);
  }

  /* roof: the deck with a real thickness, split around the gap, a step down at
     the drop, parapets with a top face, and clutter that shows the height */
  function buildRoof(grp, seg, M) {
    var slabs = new Batch(), trim = new Batch(), caps = new Batch(), gold = new Batch(), pit = new Batch(), rimB = new Batch(), metalB = new Batch(), deepB = new Batch();
    var ranges = [];
    if (seg.gap) ranges.push([0, seg.gap.sStart], [seg.gap.sEnd, seg.len]);
    else ranges.push([0, seg.len]);
    ranges.forEach(function (rg) {
      var b = sweep(seg, function (t, w) {
        var hw = w / 2;
        return [[-hw, 0], [hw, 0], [hw, -SLAB], [-hw, -SLAB]];
      }, rg[0], rg[1]);
      slabs.pos = slabs.pos.concat(b.pos); slabs.uv = slabs.uv.concat(b.uv);
      slabs.idx = slabs.idx.concat(b.idx.map(function (v) { return v + slabs.n; }));
      slabs.n += b.n;
    });
    /* A hole has to read as a hole at the chase angle, not only in a raycast.
       Three things make it read: the shaft itself is near black, both edges
       carry a face looking into it so the far wall of the hole is visible from
       the approach, and the near edge has a gold lip standing proud of the deck
       with a dark shadow line under it. A hazard band three metres before it
       says edge before the runner gets there. The drop gets the same lip and
       band for the same reason. */
    var DEPTH = 2.6;
    function edgeFace(t) {
      var f = frame(seg.s0 + t), p = point(seg.s0 + t, 0);
      pit.box(p.x, f.y - DEPTH / 2, p.z, f.w + 0.02, DEPTH, 0.14, -f.h);
      return { f: f, p: p };
    }
    if (seg.gap) {
      var a = edgeFace(seg.gap.sStart), b2 = edgeFace(seg.gap.sEnd);
      /* the bottom of the hole is the lower roof, dim and far down: nothing
         inside the shaft is allowed to look like a surface to run on */
      deepB.box((a.p.x + b2.p.x) / 2, a.f.y - DEPTH + 0.08, (a.p.z + b2.p.z) / 2, a.f.w - 0.4,
        0.14, seg.gap.sEnd - seg.gap.sStart, -a.f.h);
      /* a steel beam across the hole, below deck level */
      metalB.box((a.p.x + b2.p.x) / 2, a.f.y - 1.15, (a.p.z + b2.p.z) / 2, a.f.w - 0.2, 0.26, 0.26, -a.f.h);
      /* the last half metre of deck before the lip in a lighter tone, so the
         deck's own surface stops being uniform at the edge */
      var bandP = point(seg.s0 + Math.max(0, seg.gap.sStart - 0.9), 0);
      rimB.box(bandP.x, bandP.y + 0.012, bandP.z, a.f.w, 0.05, 1.0, -a.f.h);
      /* the near lip, proud of the deck, with its shadow hanging under it */
      var lipA = point(seg.s0 + Math.max(0, seg.gap.sStart - 0.4), 0);
      gold.box(lipA.x, lipA.y + 0.07, lipA.z, a.f.w, 0.14, 0.8, -a.f.h);
      pit.box(lipA.x, lipA.y - 0.22, lipA.z - 0.32, a.f.w, 0.44, 0.5, -a.f.h);
      /* the far rim catches the light: a raised bright lip on the far edge, so
         the deck visibly ends, a dark line follows, and a second deck starts */
      var lipB = point(seg.s0 + Math.min(seg.len, seg.gap.sEnd + 0.45), 0);
      rimB.box(lipB.x, lipB.y + 0.11, lipB.z, b2.f.w, 0.22, 0.55, -b2.f.h);
      pit.box(lipB.x, lipB.y - 0.05, lipB.z - 0.34, b2.f.w, 0.10, 0.30, -b2.f.h);
      var hb = point(seg.s0 + Math.max(0, seg.gap.sStart - 3.2), 0);
      gold.box(hb.x, hb.y + 0.035, hb.z, a.f.w, 0.07, 0.5, -a.f.h);
      var hb2 = point(seg.s0 + Math.max(0, seg.gap.sStart - 3.9), 0);
      caps.box(hb2.x, hb2.y + 0.03, hb2.z, a.f.w, 0.06, 0.18, -a.f.h);
    }
    if (seg.drop) {
      var fd = frame(seg.s0 + seg.drop.s), pd = point(seg.s0 + seg.drop.s, 0);
      pit.box(pd.x, fd.y - seg.drop.height / 2, pd.z, fd.w + 0.02, seg.drop.height, 0.16, -fd.h);
      /* roof, then a lit edge, then dark, then street: the roof's own edge
         catches light and the foot of the wall carries its shadow, so the
         street below cannot read as the roof continuing */
      rimB.box(pd.x, fd.y + 0.05, pd.z + 0.36, fd.w, 0.12, 0.72, -fd.h);
      pit.box(pd.x, fd.y - seg.drop.height + 0.05, pd.z - 0.62, fd.w, 0.14, 1.1, -fd.h);
      var dl = point(seg.s0 + Math.max(0, seg.drop.s - 0.4), 0);
      gold.box(dl.x, dl.y + 0.07, dl.z, fd.w, 0.14, 0.8, -fd.h);
      var dh = point(seg.s0 + Math.max(0, seg.drop.s - 3.2), 0);
      gold.box(dh.x, dh.y + 0.035, dh.z, fd.w, 0.07, 0.5, -fd.h);
    }
    addMesh(grp, slabs, M.roof, 'deck', [0.18, 0.18]);
    /* parapets: a cream body with a navy cap, so the roof edge is a line the
       eye can follow at speed instead of a grey wall against a grey deck */
    var n = Math.max(2, Math.ceil(seg.len / 3));
    for (var i = 0; i < n; i++) {
      var t0 = i * seg.len / n, t1 = (i + 1) * seg.len / n;
      /* the edge line has to break at the hole: a cap rail running straight
         across it is the biggest reason the gap read as continuous deck */
      if (seg.gap && t1 > seg.gap.sStart - 0.5 && t0 < seg.gap.sEnd + 0.5) continue;
      var f0 = frame(seg.s0 + t0), f1 = frame(seg.s0 + t1);
      for (var s2 = -1; s2 <= 1; s2 += 2) {
        var p0 = point(seg.s0 + t0, s2 * (f0.w / 2 - 0.15)), p1 = point(seg.s0 + t1, s2 * (f1.w / 2 - 0.15));
        var mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2;
        var dl2 = Math.hypot(p1.x - p0.x, p1.z - p0.z) + 0.05;
        var rot = Math.atan2(-(p1.z - p0.z), p1.x - p0.x) + Math.PI / 2;
        trim.box(mx, f0.y + 0.45, mz, 0.3, 0.9, dl2, rot);
        caps.box(mx, f0.y + 0.94, mz, 0.38, 0.12, dl2, rot);
      }
    }
    /* rooftop plant rather than white cubes: a body, a navy cap and a duct, in
       a cluster, so the roof has something that reads as equipment */
    for (var k = 1; k <= 4; k++) {
      var tk = seg.len * (k / 5), fk = frame(seg.s0 + tk);
      if (seg.gap && tk > seg.gap.sStart - 3 && tk < seg.gap.sEnd + 3) continue;
      if (seg.drop && tk > seg.drop.s - 4) continue;
      var side = k % 2 ? 1 : -1;
      var pk = point(seg.s0 + tk, side * (fk.w / 2 - 1.5));
      var w = k === 2 ? 2.6 : 1.5, h = k === 2 ? 2.4 : 1.4;
      trim.box(pk.x, fk.y + h / 2, pk.z, w, h, w, -fk.h);
      /* three cues instead of one flat face: a shadow line under the cap, a
         light top on it, and a service band across the body */
      pit.box(pk.x, fk.y + h - 0.02, pk.z, w * 0.99, 0.06, w * 0.99, -fk.h);
      rimB.box(pk.x, fk.y + h + 0.06, pk.z, w * 0.96, 0.12, w * 0.96, -fk.h);
      rimB.box(pk.x, fk.y + h * 0.62, pk.z, w * 0.34, h * 0.42, w + 0.04, -fk.h);
      if (k !== 2) {
        var dq = point(seg.s0 + tk + 1.1, side * (fk.w / 2 - 1.1));
        metalB.box(dq.x, fk.y + 0.55, dq.z, 0.34, 1.1, 0.34, -fk.h);
        rimB.box(dq.x, fk.y + 1.12, dq.z, 0.44, 0.08, 0.44, -fk.h);
      }
      /* a silhouette that says rooftop unit rather than box: a vent stack with
         a cap and a pipe running off toward the parapet */
      var st = point(seg.s0 + tk - w * 0.22, side * (fk.w / 2 - 1.5 - w * 0.1));
      metalB.box(st.x, fk.y + h + 0.62, st.z, 0.26, 1.24, 0.26, -fk.h);
      metalB.box(st.x, fk.y + h + 1.3, st.z, 0.44, 0.14, 0.44, -fk.h);
      var pipeP = point(seg.s0 + tk - w * 0.1, side * (fk.w / 2 - 0.55));
      metalB.box(pipeP.x, fk.y + h * 0.55, pipeP.z, 0.12, 0.12, Math.abs(side * (fk.w / 2 - 1.5 - w * 0.1) - side * (fk.w / 2 - 0.55)), -fk.h);
    }
    addMesh(grp, trim, M.plant, 'roofplant', [1, 1]);
    addMesh(grp, caps, M.navy, 'roofcaps', [1, 1]);
    addMesh(grp, gold, M.gold, 'roofedge', [1, 1]);
    addMesh(grp, rimB, M.line, 'roofrim', [1, 1]);
    addMesh(grp, metalB, M.metal, 'roofbeam', [1, 1]);
    addMesh(grp, deepB, M.deep, 'rooflower', [1, 1]);
    addMesh(grp, pit, M.pit, 'roofshaft', [1, 1]);
  }

  function buildSegment(seg) {
    var M = materials();
    var grp = new THREE.Group();
    grp.name = 'seg-' + seg.id;
    grp.userData.seg = seg.id;
    if (seg.kind === 'interior') buildInterior(grp, seg, M);
    else if (seg.kind === 'stair') buildStairs(grp, seg, M);
    else if (seg.kind === 'roof') buildRoof(grp, seg, M);
    else { buildGround(grp, seg, M); buildBlocks(grp, seg, M, seg.s0 | 0); }
    return grp;
  }

  /* what sits under the roof: one dark plate and a few blocks, so the height
     above the street is a fact in the frame, not a number in the table */
  function buildBelow() {
    var M = materials(), grp = new THREE.Group();
    grp.name = 'below';
    var b = new Batch();
    var roofStart = null, roofEnd = null;
    SEG.forEach(function (s) {
      if (s.kind === 'roof' && s.yIn > 2) { if (roofStart === null) roofStart = s.s0; roofEnd = s.s1; }
    });
    if (roofStart === null) return grp;
    var step = 14;
    for (var s = roofStart - 20; s <= roofEnd + 20; s += step) {
      var f = frame(s);
      var h = 4 + ((s / step) % 3) * 2.5;
      for (var s2 = -1; s2 <= 1; s2 += 2) {
        var p = point(s, s2 * (f.w / 2 + 11));
        b.box(p.x, -6 + h / 2, p.z, 10, h, 10, -f.h);
      }
      var g = point(s, 0);
      b.box(g.x, -6.2, g.z, f.w + 26, 0.4, step + 0.4, -f.h);
    }
    addMesh(grp, b, M.below, 'below', [1, 1]);
    return grp;
  }

  /* ---------------- the route's obstacles and keys ---------------- */

  function rowsFor(table) {
    var rows = [];
    function row(dist, items, safe, keys) {
      rows.push({ dist: dist, safe: safe, items: items, keys: keys || null });
    }
    // the wide street: a read of each move, one at a time
    row(42, [{ type: 'jump', lane: 1, key: 'barrier' }], 0, { lane: 2, arc: false });
    row(70, [{ type: 'slide', lane: 2, key: 'sign' }], 1, { lane: 0, arc: true });
    row(98, [{ type: 'block', lane: 0, key: 'taxi' }], 2, { lane: 1, arc: false });
    row(126, [{ type: 'jump', lane: 2, key: 'cones' }], 1, { lane: 1, arc: true });
    // the narrow street: less room, the same reads
    row(215, [{ type: 'slide', lane: 0, key: 'scaffold' }], 1, { lane: 2, arc: false });
    row(243, [{ type: 'block', lane: 1, key: 'tuktuk' }], 0, { lane: 2, arc: true });
    row(271, [{ type: 'jump', lane: 2, key: 'barrel' }], 1, { lane: 0, arc: false });
    row(299, [{ type: 'block', lane: 0, key: 'microbus' }], 2, { lane: 1, arc: true });
    // the roof, before the gap: one read, then the jump across
    row(505, [{ type: 'jump', lane: 1, key: 'crates' }], 2, null);
    // the last street
    row(630, [{ type: 'slide', lane: 1, key: 'sign' }], 0, { lane: 2, arc: false });
    row(648, [{ type: 'block', lane: 2, key: 'taxi' }], 1, { lane: 0, arc: true });
    return rows;
  }

  /* ---------------- the module's public face ---------------- */

  var SLICE = {
    active: false,
    requested: /[#?&]slice=1/.test(location.search + location.hash),
    group: null,
    profiles: null,
    get total() { return TOTAL; },
    get segments() { return SEG; },
    frame: frame,
    point: point,
    groundAt: groundAt,
    placeLocal: placeLocal,
    load: load,
    setTable: setTable,

    loadProfiles: function (url) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, false); xhr.send(null);
      if (xhr.status === 200 || xhr.status === 0) SLICE.profiles = JSON.parse(xhr.responseText);
      return SLICE.profiles;
    },

    /* how far to the next gap's near lip, or null if there is not one close */
    gapAhead: function (s) {
      for (var i = 0; i < SEG.length; i++) {
        var g = SEG[i].gap;
        if (!g) continue;
        var lip = SEG[i].s0 + g.sStart;
        if (lip > s - 0.5 && lip - s < 40) return lip - s;
      }
      return null;
    },

    /* where to put the runner back after he falls into a gap */
    afterGap: function (s) {
      for (var i = 0; i < SEG.length; i++) {
        var g = SEG[i].gap;
        if (!g) continue;
        var end = SEG[i].s0 + g.sEnd;
        if (s < end) return Math.min(TOTAL - 2, end + 1.2);
      }
      return null;
    },

    /* build the route and hand the game everything it needs */
    setup: function (opts) {
      var M = materials();
      SLICE.group = new THREE.Group();
      SLICE.group.name = 'slice';
      SEG.forEach(function (seg) {
        var g = buildSegment(seg);
        seg.group = g;
        SLICE.group.add(g);
      });
      var below = buildBelow();
      if (below.children.length) SLICE.group.add(below);
      scene.add(SLICE.group);
      SLICE.active = true;
      /* the street keeps its own straight street; in slice mode it is hidden
         and its scrollers stop, because this route is real geometry. The
         pools are marked first, because they live in the same group. */
      obstaclePool.forEach(function (o) { o.grp.userData.pool = true; });
      keyPool.forEach(function (k) { k.mesh.userData.pool = true; });
      heartPool.forEach(function (h) { h.mesh.userData.pool = true; });
      if (finishGroup) finishGroup.userData.pool = true;
      gates.forEach(function (g) { g.grp.userData.pool = true; });
      worldGroup.children.forEach(function (c) {
        if (c.userData && c.userData.pool) return;
        c.visible = false;
      });
      /* the street's static meshes are all hidden now, so hide the group itself
         and let the renderer skip the whole subtree instead of walking it */
      if (!worldGroup.children.some(function (c) { return c.visible; })) worldGroup.visible = false;
      /* the game's course becomes this route */
      COURSE_LEN = TOTAL;
      ROWS = rowsFor(TABLE);
      TOTAL_KEYS = ROWS.filter(function (r) { return r.keys; }).length * 3;
      HEART_DEFS = [{ dist: 160, lane: 1 }, { dist: 330, lane: 0 }, { dist: 540, lane: 2 }];
      SET_PIECES = [
        { dist: 150, type: 'block', lane: 1, key: 'microbus', say: 'قبل اللفة!' },
        { dist: 430, type: 'block', lane: 0, key: 'taxi', say: 'فوق السطوح!' }
      ];
      SKATE_SEGS = [];
      /* the slice keeps its own scene names, spoken as you enter each dress */
      SLICE.lastDress = null;
      SLICE.rows = ROWS;
      return SLICE;
    },

    /* per frame: the dress toast and anything the route wants to say */
    onUpdate: function () {
      if (!SLICE.active) return;
      var f = frame(state.dist);
      var d = f.seg && f.seg.dress;
      if (d && d !== SLICE.lastDress) {
        SLICE.lastDress = d;
        var pr = SLICE.profiles && SLICE.profiles[d];
        if (pr && pr.name && state.dist > 4) toast(pr.name);
      }
    },

    /* the frame the particles live in: they are spawned in camera-local
       coordinates, so add the path point the camera is standing on */
    fxOffset: function () {
      var f = frame(state.dist);
      return { x: f.x, y: f.y, z: f.z };
    },

    /* is the runner over a hole right now, and how far has he fallen */
    overGap: function (s) { return groundAt(s) === null; },

    /* per-segment draw calls, for the acceptance report */
    report: function () {
      return SEG.map(function (seg) {
        var meshes = seg.group ? seg.group.children.length : 0;
        var tris = 0;
        if (seg.group) seg.group.traverse(function (o) {
          if (o.isMesh && o.geometry && o.geometry.index) tris += o.geometry.index.count / 3;
        });
        return { id: seg.id, kind: seg.kind, len: seg.len, meshes: meshes, tris: Math.round(tris) };
      });
    }
  };

  window.SLICE = SLICE;
})();
