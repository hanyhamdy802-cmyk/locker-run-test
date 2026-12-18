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
        dress: seg.dress || null, enclosed: !!seg.enclosed, shop: !!seg.shop,
        openOut: !!seg.openOut,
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
    /* one continuous shop floor. No alternating tones: the old checker read as a
       striped mat at running speed, and depth has to come from the fittings and
       the light instead. Large-format stone with faint joints only. */
    var shopfloor = tex(512, 512, function (g, w, h) {
      g.fillStyle = '#6f6047'; g.fillRect(0, 0, w, h);
      /* each slab a slightly different tone, so the floor has stone in it and
         not one colour with joints drawn on */
      for (var q = 0; q < 4; q++) {
        var qx = (q % 2) * w / 2, qy = Math.floor(q / 2) * h / 2;
        g.fillStyle = ['rgba(255,244,220,.045)', 'rgba(70,60,46,.06)', 'rgba(150,132,106,.05)', 'rgba(255,246,225,.03)'][q];
        g.fillRect(qx, qy, w / 2, h / 2);
      }
      for (var i = 0; i < 9000; i++) {
        g.fillStyle = ['rgba(255,246,225,.07)', 'rgba(96,84,66,.09)', 'rgba(150,132,106,.09)'][i % 3];
        g.fillRect(Math.random() * w, Math.random() * h, 1.6, 1.6);
      }
      /* veining: fine irregular lines through the stone */
      for (var vn = 0; vn < 26; vn++) {
        g.strokeStyle = 'rgba(58,49,38,' + (0.05 + Math.random() * 0.1) + ')';
        g.lineWidth = 0.8 + Math.random() * 1.2;
        var vx = Math.random() * w, vy = Math.random() * h;
        g.beginPath(); g.moveTo(vx, vy);
        for (var vs = 0; vs < 6; vs++) { vx += (Math.random() - 0.4) * 42; vy += (Math.random() - 0.5) * 42; g.lineTo(vx, vy); }
        g.stroke();
      }
      /* large-format joints: one grout line each way, dark enough to read as
         tile at running speed instead of a plain sheet */
      /* joints every quarter of the card, so a slab is about 1.7 m across and
         the lines cross the floor often enough to move under him at speed */
      g.strokeStyle = 'rgba(52,44,33,.9)'; g.lineWidth = 4.5;
      g.beginPath();
      [0.25, 0.5, 0.75].forEach(function (j) {
        g.moveTo(0, h * j); g.lineTo(w, h * j);
        g.moveTo(w * j, 0); g.lineTo(w * j, h);
      });
      g.stroke();
      g.strokeStyle = 'rgba(206,188,158,.55)'; g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(0, h / 2 + 2.6); g.lineTo(w, h / 2 + 2.6);
      g.moveTo(w / 2 + 2.6, 0); g.lineTo(w / 2 + 2.6, h);
      g.stroke();
    });
    /* Plaster in a shop is quiet. Mostly even, a little tooth under the hand,
       a few patches where it was repaired, and damp in one or two places near
       the top. No directional streaks: the last pass read as wood grain from
       the doorway, which is the loudest thing a wall can do. */
    var shopwall = tex(512, 512, function (g, w, h) {
      g.fillStyle = '#d9c9a9'; g.fillRect(0, 0, w, h);
      /* tooth: fine, low contrast, no direction to it */
      for (var i = 0; i < 9000; i++) {
        g.fillStyle = ['rgba(255,255,255,.035)', 'rgba(140,120,92,.045)', 'rgba(178,160,130,.035)'][i % 3];
        g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
      }
      /* repairs: soft, barely there, and only a few */
      for (var b = 0; b < 7; b++) {
        var bx = Math.random() * w, by = Math.random() * h, br = 70 + Math.random() * 110;
        var grd = g.createRadialGradient(bx, by, 0, bx, by, br);
        grd.addColorStop(0, 'rgba(232,220,196,.16)');
        grd.addColorStop(1, 'rgba(232,220,196,0)');
        g.fillStyle = grd; g.beginPath(); g.arc(bx, by, br, 0, 6.2832); g.fill();
      }
      /* damp: two patches, at the top of the wall only */
      for (var d = 0; d < 2; d++) {
        var dx = w * (0.2 + d * 0.45), dw = 60 + Math.random() * 40, dl = 70 + Math.random() * 60;
        var lg = g.createLinearGradient(0, 0, 0, dl);
        lg.addColorStop(0, 'rgba(140,122,98,.16)');
        lg.addColorStop(1, 'rgba(140,122,98,0)');
        g.fillStyle = lg; g.fillRect(dx, 0, dw, dl);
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
      floor: std(shopfloor, 0.50, [1, 1]),
      concrete: std(concrete, 0.95, [1, 1]),
      shopwall: std(shopwall, 0.92, [0.34, 0.34]),
      counter: new THREE.MeshStandardMaterial({ color: 0x1b2a4a, roughness: 0.72, metalness: 0.05, side: THREE.DoubleSide }),
      counterTop: new THREE.MeshStandardMaterial({ color: 0xe9e0cd, roughness: 0.55, metalness: 0.04, side: THREE.DoubleSide }),
      shelf: new THREE.MeshStandardMaterial({ color: 0x6b4a32, roughness: 0.85, metalness: 0.03, side: THREE.DoubleSide }),
      goods: new THREE.MeshStandardMaterial({ color: 0xc4553a, roughness: 0.8, metalness: 0.02, side: THREE.DoubleSide }),
      roof: std(roofdeck, 0.95, [1, 1]),
      dark: new THREE.MeshStandardMaterial({ color: 0x2a2b30, roughness: 0.95, metalness: 0.05, side: THREE.DoubleSide }),
      metal: new THREE.MeshStandardMaterial({ color: 0x8f9298, roughness: 0.5, metalness: 0.5 }),
      lamp: new THREE.MeshStandardMaterial({ color: 0xf3e6c8, emissive: 0xffe9bf, emissiveIntensity: 1.05, roughness: 0.75 }),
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
    /* The interior is lit by the same street light, which blows the stone out to
       near-white and makes a 7 m room read like a hospital passage. Take the
       shop's own surfaces down a notch so the floor reads as warm stone. The
       door, the lit back wall and the wordmark keep their level, so they stay
       the brightest things in there. */
    MATS.floor.color.setRGB(0.56, 0.48, 0.38);
    MATS.shopwall.color.setRGB(0.46, 0.41, 0.34);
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
    /* The street segments wear the market street's own wet-asphalt texture
       rather than the flat grey slab, so the road reads as the same world. */
    if ((seg.kind === 'street' || seg.kind === 'lane') && typeof window !== 'undefined' && window.roadTex) {
      var rm = new THREE.MeshStandardMaterial({ map: window.roadTex, color: 0xc9c4bb, roughness: 0.9, metalness: 0.02 });
      rm.map.wrapS = rm.map.wrapT = THREE.RepeatWrapping;
      addMesh(grp, road, rm, 'road', [0.5, 0.042]);
    } else if (seg.kind === 'roof' && M.roof) {
      /* a roof deck is membrane, not tarmac: the pale untextured slab it used to
         be read as a bare plate under him */
      addMesh(grp, road, M.roof, 'roofdeck', [0.30, 0.030]);
    } else if (seg.kind === 'interior' || seg.kind === 'stair') {
      /* a room floor and a flight are their own surface, not a stretched road */
      addMesh(grp, road, M.floor, 'roomfloor', [0.42, 0.042]);
    } else {
      addMesh(grp, road, M.road, 'road', [0.11, 0.11]);
    }
    /* lane lines: a dashed strip each side of the middle lane */
    var lines = new Batch();
    if (seg.kind === 'street') {
      /* dashed lane lines and a zebra at the mouth, not two clean solid rules
         down the whole street: solid lines were the last test-track tell */
      [-1.6, 1.6].forEach(function (u) {
        for (var d0 = 4; d0 < seg.len - 4; d0 += 9) {
          var d1 = Math.min(seg.len - 4, d0 + 3.2);
          var b = sweep(seg, function () { return [[u - 0.07, 0.012], [u + 0.07, 0.012], [u + 0.07, 0.008], [u - 0.07, 0.008]]; }, d0, d1);
          lines.pos = lines.pos.concat(b.pos); lines.uv = lines.uv.concat(b.uv);
          lines.idx = lines.idx.concat(b.idx.map(function (v) { return v + lines.n; }));
          lines.n += b.n;
        }
      });
      /* a zebra across the carriageway near the start of the segment */
      var zs = Math.min(18, seg.len * 0.2);
      for (var zz = -2.6; zz <= 2.6; zz += 0.85) {
        var zb = sweep(seg, function () { return [[zz - 0.22, 0.013], [zz + 0.22, 0.013], [zz + 0.22, 0.009], [zz - 0.22, 0.009]]; }, zs, zs + 3.4);
        lines.pos = lines.pos.concat(zb.pos); lines.uv = lines.uv.concat(zb.uv);
        lines.idx = lines.idx.concat(zb.idx.map(function (v) { return v + lines.n; }));
        lines.n += zb.n;
      }
    } else {
      [-1.6, 1.6].forEach(function (u) {
        var b = sweep(seg, function () { return [[u - 0.07, 0.012], [u + 0.07, 0.012], [u + 0.07, 0.008], [u - 0.07, 0.008]]; });
        lines.pos = lines.pos.concat(b.pos); lines.uv = lines.uv.concat(b.uv);
        lines.idx = lines.idx.concat(b.idx.map(function (v) { return v + lines.n; }));
        lines.n += b.n;
      });
    }
    addMesh(grp, lines, M.line, 'lanelines', [1, 1]);
    /* Kerbside clutter on the street segments: awnings over the shopfronts and
       palms on the pavement, using the market street's own cards. Nothing stands
       inside the carriageway: every card sits at least 0.35 m outside the kerb
       face, well clear of the lane he can reach. */
    if (seg.kind === 'street' && seg.id !== 's01' && typeof IMGS !== 'undefined' && typeof THREE !== 'undefined') {
      /* Two instanced cards per street segment, one per texture: awnings over the
         shopfronts and palms on the pavement. Every card stands at least 0.35 m
         outside the kerb face, well clear of the lane he can reach. */
      var mkTex = function (k) {
        if (!IMGS[k]) return null;
        var t = new THREE.Texture(IMGS[k]);
        t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
        return t;
      };
      var awnTex = mkTex('awning'), palmTex = mkTex('palm');
      var quad = new THREE.PlaneGeometry(1, 1);
      var awnM = [], palmM = [], m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), eul = new THREE.Euler();
      var nA = Math.max(1, Math.round(seg.len / 13.4));
      for (var ai = 0; ai < nA; ai++) {
        var at = (ai + 0.5) * seg.len / nA, af = frame(seg.s0 + at);
        for (var as = -1; as <= 1; as += 2) {
          var ap = point(seg.s0 + at, as * (af.w / 2 + 0.36));
          eul.set(0, -af.h + Math.PI / 2, 0); qq.setFromEuler(eul);
          m4.compose(new THREE.Vector3(ap.x, af.y + 3.35, ap.z), qq, new THREE.Vector3(6.4, 1.5, 1));
          awnM.push(m4.clone());
        }
      }
      var nP = Math.max(1, Math.round(seg.len / 26));
      for (var pi = 0; pi < nP; pi++) {
        var pt2 = (pi + 0.5) * seg.len / nP, pf2 = frame(seg.s0 + pt2);
        var ps = (pi % 2 === 0) ? -1 : 1;
        var pp = point(seg.s0 + pt2, ps * (pf2.w / 2 + 1.5));
        eul.set(0, -pf2.h + Math.PI / 2, 0); qq.setFromEuler(eul);
        m4.compose(new THREE.Vector3(pp.x, pf2.y + 3.3, pp.z), qq, new THREE.Vector3(4.6, 6.6, 1));
        palmM.push(m4.clone());
      }
      var addInst = function (list, tex, name) {
        if (!list.length || !tex) return;
        var mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.35, roughness: 0.92, side: THREE.DoubleSide });
        var im = new THREE.InstancedMesh(quad, mat, list.length);
        for (var i = 0; i < list.length; i++) im.setMatrixAt(i, list[i]);
        im.instanceMatrix.needsUpdate = true; im.name = name; im.frustumCulled = false;
        grp.add(im);
      };
      addInst(awnM, awnTex, 'awnings');
      addInst(palmM, palmTex, 'palms');
    }
    if (!seg.pavement) return;
    [-1, 1].forEach(function (side) {
      /* w is the clear carriageway between the kerb faces, so the kerb face is
         exactly at w/2 and nothing is drawn outside it that is not pavement.
         The kerbstone is the inner 0.15 m of the pavement zone at pavement
         height: a material change, not a geometry offset, so the two strips
         abut and never overlap and there is nothing to z-fight. */
      var pw = seg.pavement[side < 0 ? 'left' : 'right'].wIn;
      var KS = 0.15;
      var k = sweep(seg, function (t, w) {
        var inner = side * half(w), outer = side * (half(w) + KS);
        return [[inner, KERB_H], [outer, KERB_H], [outer, -SLAB], [inner, -SLAB]];
      });
      addMesh(grp, k, M.concrete, 'kerbstone' + (side < 0 ? 'L' : 'R'), [0.5, 0.5]);
      /* The pavement runs 1.6 m further out than its declared width, under the
         building. The declared width is where the wall stands, but a wall is a
         straight block placed along an arc while the pavement follows the curve,
         so on the OUTSIDE of a bend the chord falls away from the arc and leaves
         a wedge of nothing between the pavement edge and the wall base, with sky
         through it. Carrying the ground past the wall line closes that wedge
         everywhere, on any radius, without changing where the pavement visibly
         ends, because the extra strip is behind the wall. */
      /* 1.6 m covers the chord sagitta of a gentle bend; on a tight arc the
         block spacing subtends a bigger angle and the wedge is wider, so the
         apron grows with the radius: sagitta of a 13 m chord on radius r is
         r*(1-cos(6.5/r)), and the apron clears it with room to spare. */
      var APRON = seg.type === 'arc' ? Math.max(2.0, (seg.r || 12) * 0.5) : 1.6;
      var b = sweep(seg, function (t, w) {
        var inner = side * (half(w) + KS), outer = side * (half(w) + pw + APRON);
        return [[inner, KERB_H], [outer, KERB_H], [outer, -SLAB], [inner, -SLAB]];
      });
      addMesh(grp, b, M.pave, 'pavement' + (side < 0 ? 'L' : 'R'), [0.34, 0.34]);
    });
  }

  /* ---- per-dress street skins -------------------------------------------
     The slice drew every stretch of street with one wall material and one
     block cadence, which is why the straight, the turn and the shop read as
     the same street bent. Each dress from profiles.json now gets its own
     plaster, its own window grid, its own storey count and its own block
     rhythm, so two stretches of the same route do not dress alike. */
  var SKINS = {
    'old-quarter':   [{base:'#dcbd8e',win:'#2a2a30',glass:'#6f93a8',rows:3,cols:6,band:0,   cad:11.6,h0:11.4,hStep:1.5,balc:1}],
    'junction':      [{base:'#cdc3b2',win:'#24262c',glass:'#55788f',rows:4,cols:4,band:1,   cad:15.8,h0:14.2,hStep:1.7,balc:0},
                      {base:'#c4b9a2',win:'#20222a',glass:'#4c6f86',rows:5,cols:5,band:1,   cad:13.2,h0:16.0,hStep:1.9,balc:1}],
    'interior-shop': [{base:'#d8b98e',win:'#2b2b31',glass:'#6b8fa6',rows:3,cols:5,band:1,   cad:12.4,h0:12.0,hStep:1.4,balc:0}],
    'market':        [{base:'#d2a878',win:'#2a2a30',glass:'#5f849c',rows:3,cols:6,band:1,   cad:10.8,h0:10.6,hStep:1.6,balc:1}],
    'works':         [{base:'#bfb3a0',win:'#23242a',glass:'#4f7288',rows:2,cols:7,band:1,   cad:14.6,h0:9.4, hStep:2.2,balc:0}]
  };
  var SKIN_MATS = {};
  /* The route file gives s02 and s03 the same dress key, so on its own the
     narrowing would be the junction again with a different width. The table's
     geometry is signed off and stays exactly as it is; the slice overrides the
     dress of the narrowing here instead, so the two read as different places. */
  var DRESS_OVERRIDE = {
    's03': {base:'#c2b198', win:'#1d1f26', glass:'#44677d', rows:3, cols:7, band:2, cad:9.4, h0:10.2, hStep:1.1, balc:0}
  };
  function skinFor(seg) {
    var ov = DRESS_OVERRIDE[String(seg.id || '')];
    if (ov) return ov;
    var list = SKINS[seg.dress] || SKINS['junction'];
    /* two stretches that share a dress still do not dress identically: the
       variant steps with the segment's own id, so the turn is not a copy of
       the narrowing. */
    var ord = 0, m = String(seg.id || '').match(/(\d+)/);
    if (m) ord = parseInt(m[1], 10);
    return list[ord % list.length];
  }
  function skinKey(s) { return [s.base, s.win, s.glass, s.rows, s.cols, s.band].join('|'); }
  function wallMatFor(seg) {
    var sk = skinFor(seg), k = skinKey(sk);
    if (SKIN_MATS[k]) return SKIN_MATS[k];
    var t = tex(256, 512, function (g, w, h) {
      g.fillStyle = sk.base; g.fillRect(0, 0, w, h);
      for (var i = 0; i < 1800; i++) { g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
      var stepY = h / sk.rows, stepX = w / sk.cols;
      for (var r = 0; r < sk.rows; r++) {
        for (var c = 0; c < sk.cols; c++) {
          var wx = c * stepX + stepX * 0.20, wy = r * stepY + stepY * 0.22;
          var ww = stepX * 0.60, wh = stepY * 0.52;
          g.fillStyle = sk.win; g.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
          g.fillStyle = sk.glass; g.fillRect(wx, wy, ww, wh);
          g.fillStyle = 'rgba(255,255,255,.26)'; g.fillRect(wx, wy, ww, wh * 0.26);
          g.fillStyle = sk.win; g.fillRect(wx + ww / 2 - 1, wy, 2, wh);
          g.fillStyle = sk.base; g.fillRect(wx - 5, wy + wh, ww + 10, 4);
        }
      }
      if (sk.band === 2) {
        /* the narrowing: a deep arcade instead of a shopfront band. Tall
           openings with warm light inside and a plaster header over them, so
           the two streets do not share a ground floor either. */
        g.fillStyle = 'rgba(52,44,38,.90)'; g.fillRect(0, h - 150, w, 134);
        for (var ax = 10; ax < w - 40; ax += 74) {
          g.beginPath();
          g.moveTo(ax, h - 26); g.lineTo(ax, h - 108);
          g.quadraticCurveTo(ax + 26, h - 146, ax + 52, h - 108);
          g.lineTo(ax + 52, h - 26); g.closePath();
          g.fillStyle = 'rgba(18,16,16,.95)'; g.fill();
          g.beginPath();
          g.moveTo(ax + 6, h - 26); g.lineTo(ax + 6, h - 106);
          g.quadraticCurveTo(ax + 26, h - 138, ax + 46, h - 106);
          g.lineTo(ax + 46, h - 26); g.closePath();
          g.fillStyle = 'rgba(236,186,116,.42)'; g.fill();
          g.fillStyle = 'rgba(120,96,70,.55)'; g.fillRect(ax + 6, h - 60, 40, 5);
        }
        g.fillStyle = 'rgba(246,238,222,.60)'; g.fillRect(0, h - 156, w, 8);
      } else if (sk.band) {
        /* a shopfront band along the ground floor: a different street at eye
           level, which is where the player actually looks */
        g.fillStyle = 'rgba(40,42,50,.86)'; g.fillRect(0, h - 92, w, 76);
        for (var bx = 8; bx < w - 20; bx += 62) {
          g.fillStyle = 'rgba(120,150,168,.55)'; g.fillRect(bx, h - 84, 46, 60);
          g.fillStyle = 'rgba(255,220,170,.30)'; g.fillRect(bx + 4, h - 80, 38, 18);
        }
        g.fillStyle = 'rgba(250,240,220,.55)'; g.fillRect(0, h - 96, w, 5);
      }
    });
    var mat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.9, metalness: 0.03, side: THREE.DoubleSide });
    SKIN_MATS[k] = mat;
    return mat;
  }

  /* the buildings either side: solid blocks, 13.2 m apart, so the street reads
     as a street and the turn is a turn. One draw call for the whole side. */
  /* A soft cloud layer over the route. The market street reads as a place partly
     because its sky has depth; the route had a flat lid. One inverted sphere with
     a painted cloud band, unlit and fog-free, so it costs one draw call and never
     fights the phase lighting. */
  function buildSkyDome(grp) {
    var c = document.createElement('canvas');
    c.width = 1024; c.height = 512;
    var g = c.getContext('2d');
    g.clearRect(0, 0, 1024, 512);
    for (var i = 0; i < 150; i++) {
      var x = Math.random() * 1024, y = 175 + Math.random() * 110;
      var rx = 55 + Math.random() * 150, ry = 14 + Math.random() * 26;
      var rg = g.createRadialGradient(x, y, 2, x, y, rx);
      rg.addColorStop(0, 'rgba(255,255,255,' + (0.55 + Math.random() * 0.40).toFixed(2) + ')');
      rg.addColorStop(0.6, 'rgba(255,252,246,0.16)');
      rg.addColorStop(1, 'rgba(255,250,240,0)');
      g.fillStyle = rg;
      g.save(); g.translate(x, y); g.scale(1, ry / rx);
      g.beginPath(); g.arc(0, 0, rx, 0, 7); g.fill(); g.restore();
    }
    var t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    var mat = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, side: THREE.BackSide, fog: false, opacity: 0.95 });
    var m = new THREE.Mesh(new THREE.SphereGeometry(240, 24, 16), mat);
    /* centred on the route, not on the world origin: the route sits about 200 m
       from origin, so a dome at 0,0,0 put the camera near its own edge */
    var c0 = point(SEG[0].s0, 0), c1 = point(SEG[SEG.length - 1].s1 - 1, 0);
    m.position.set((c0.x + c1.x) / 2, 0, (c0.z + c1.z) / 2);
    m.name = 'skydome';
    m.renderOrder = -2;
    m.frustumCulled = false;
    grp.add(m);
  }

  /* A unit box cut down to a subset of its faces, for instancing: the card faces
     (px + nx, indices 0-11) and the rest (roof, soffit, party walls, 12-35). */
  function subBoxGeo(from, count) {
    var g = new THREE.BoxGeometry(1, 1, 1);
    var idx = g.index.array, sub = new Uint16Array(count);
    for (var i = 0; i < count; i++) sub[i] = idx[from + i];
    g.setIndex(new THREE.BufferAttribute(sub, 1));
    g.clearGroups();
    g.addGroup(0, count, 0);
    g.computeBoundingSphere();
    return g;
  }

  function buildBlocks(grp, seg, M, seed) {
    /* lane lines: a dashed strip each side of the middle lane */
    var lines = new Batch();
    if (seg.kind === 'street') {
      [-1.6, 1.6].forEach(function (u) {
        for (var d0 = 4; d0 < seg.len - 4; d0 += 9) {
          var d1 = Math.min(seg.len - 4, d0 + 3.2);
          var b = sweep(seg, function () { return [[u - 0.07, 0.012], [u + 0.07, 0.012], [u + 0.07, 0.008], [u - 0.07, 0.008]]; }, d0, d1);
          lines.pos = lines.pos.concat(b.pos); lines.uv = lines.uv.concat(b.uv);
          lines.idx = lines.idx.concat(b.idx.map(function (v) { return v + lines.n; }));
          lines.n += b.n;
        }
      });
    } else {
      [-1.6, 1.6].forEach(function (u) {
        var b = sweep(seg, function () { return [[u - 0.07, 0.012], [u + 0.07, 0.012], [u + 0.07, 0.008], [u - 0.07, 0.008]]; });
        lines.pos = lines.pos.concat(b.pos); lines.uv = lines.uv.concat(b.uv);
        lines.idx = lines.idx.concat(b.idx.map(function (v) { return v + lines.n; }));
        lines.n += b.n;
      });
    }
    addMesh(grp, lines, M.line, 'lanelines', [1, 1]);
    if (!seg.pavement) return;
    var b = new Batch();
    var inst = null;
    var side = 0;
    var pw = seg.pavement.left.wIn;
    var span = seg.len;
    var skin = skinFor(seg);
    var count = Math.max(1, Math.round(span / skin.cad));
    /* On the street and lane segments the building line is drawn by the game's
       own block generator, standing on the route's pavement at its own offset:
       a second line of plain blocks behind it is geometry nobody sees. */
    var hisBlocks = (seg.kind === 'street' || seg.kind === 'lane');
    /* Blocks tile the segment edge to edge. The old line capped a block at
       12.4 m and then left the remainder of the segment empty, so the building
       line stopped short of each segment end: invisible on a straight, where the
       next segment's blocks cover the seam, and a wedge of sky on the inside of
       the turn, where they do not line up. Each block now spans its own step
       plus a little overlap, so the wall is continuous round the bend. */
    /* On a bend a straight block placed tangent to the arc bulges into the
       street by its own sagitta, which grows with the square of its length: a
       19 m block round a 12 m radius corner cuts metres off the carriageway.
       Blocks on a curved segment are therefore kept short enough that the
       bulge is centimetres, and they overlap slightly so the wall has no seam. */
    var hA = frame(seg.s0).h, hB = frame(seg.s0 + span).h;
    var dh = Math.abs(Math.atan2(Math.sin(hB - hA), Math.cos(hB - hA)));
    if (dh > 0.05) count = Math.max(2, Math.ceil(span / 3));
    var step = span / Math.max(1, count);
    for (var i = 0; i < (hisBlocks ? 0 : count); i++) {
      var t = (i + 0.5) * step;
      var f = frame(seg.s0 + t);
      var rnd = ((seed + i * 37) % 11) / 11;
      var depth = 9 + rnd * 3, height = skin.h0 + ((seed + i * 7) % 5) * skin.hStep;
      for (var s2 = -1; s2 <= 1; s2 += 2) {
        var u = s2 * (f.w / 2 + pw + depth / 2);
        var p = point(seg.s0 + t, u);
        var wide = step + 0.7;
        /* On the street segments the block wears the same painted facade card the
           market street uses, so the route reads as the same world. The card goes
           on the two faces that look across the street; the roof, soffit and party
           walls keep plaster, which is what a real block looks like from above.
           Interior, lane, stair and roof segments keep the plain wall. */
        var carded = false;
        if (seg.kind === 'street' && seg.id !== 's01' && typeof facadeMatAt === 'function' && typeof FACADE_HEIGHTS !== 'undefined') {
          var ci = ((seed + i * 3 + (s2 > 0 ? 4 : 0)) % 8 + 8) % 8;
          var card = facadeMatAt(ci);
          if (card && card.map) {
            var ch = FACADE_HEIGHTS[ci] || height;
            /* two draw groups, not three: the roof, soffit and party walls share
               one plaster material, so a block costs the card plus one call */
            if (!window.__streetPlaster) {
              window.__streetPlaster = (typeof PARTY_MAP !== 'undefined' && PARTY_MAP)
                ? new THREE.MeshStandardMaterial({ map: PARTY_MAP, roughness: 0.98, metalness: 0.0 })
                : (M.wall || M.concrete);
              window.__streetCard = {};
            }
            var bg = new THREE.BoxGeometry(depth, 1, wide);
            bg.clearGroups();
            bg.addGroup(0, 12, 0);    /* px + nx: the card, facing the street */
            bg.addGroup(12, 24, 1);   /* roof, soffit and party walls: one plaster */
            if (!window.__streetCard[ci]) window.__streetCard[ci] = card;
            /* Instanced per card variant: a street's worth of blocks costs two
               draw calls per variant instead of two per block. */
            if (!inst) { inst = {}; }
            if (!inst[ci]) inst[ci] = [];
            var m4 = new THREE.Matrix4();
            var q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -f.h, 0));
            m4.compose(new THREE.Vector3(p.x, f.y + ch / 2, p.z), q, new THREE.Vector3(depth, ch, wide));
            inst[ci].push(m4);
            height = ch;
            carded = true;
          }
        }
        if (!carded) b.box(p.x, f.y + height / 2, p.z, depth, height, wide, -f.h);
        /* a parapet on the roof, and a balcony over the street: the block reads
           as a building with a top and a front, not as a slab */
        var up = point(seg.s0 + t, s2 * (f.w / 2 + pw + depth / 2 - 0.2));
        b.box(up.x, f.y + height + 0.35, up.z, depth, 0.7, wide, -f.h);
        if (skin.balc) {
          var bal = point(seg.s0 + t, s2 * (f.w / 2 + pw - 0.45));
          b.box(bal.x, f.y + 3.6, bal.z, 1.1, 0.18, wide * 0.8, -f.h);
          b.box(bal.x, f.y + 4.0, bal.z, 1.1, 0.9, 0.12, -f.h);
        }
        var win = point(seg.s0 + t, s2 * (f.w / 2 + pw + 0.02));
        b.box(win.x, f.y + 1.6, win.z, 0.5, 2.2, wide * 0.55, -f.h);
      }
    }
    /* flush the instanced street blocks: card faces in one call per variant,
       plaster (roof, soffit, party walls) in another */
    if (inst) {
      var cardGeo = subBoxGeo(0, 12), restGeo = subBoxGeo(12, 24);
      Object.keys(inst).forEach(function (k) {
        var arr = inst[k];
        var im = new THREE.InstancedMesh(cardGeo, window.__streetCard[k], arr.length);
        var ir = new THREE.InstancedMesh(restGeo, window.__streetPlaster, arr.length);
        for (var j = 0; j < arr.length; j++) { im.setMatrixAt(j, arr[j]); ir.setMatrixAt(j, arr[j]); }
        im.instanceMatrix.needsUpdate = true; ir.instanceMatrix.needsUpdate = true;
        im.name = 'streetblockcard'; ir.name = 'streetblockrest';
        im.frustumCulled = false; ir.frustumCulled = false;
        grp.add(im); grp.add(ir);
      });
    }

    addMesh(grp, b, wallMatFor(seg), 'blocks', [0.085, 0.062]);
  }

  /* interior: floor, walls with thickness, ceiling, and a portal at each end */
  /* A five-metre shop ceiling was the right idea and cannot be built: the
     chase camera rides 5.4 m above the shop floor, so a slab at 5.0 puts the
     camera above the roof and the frame becomes the top of the ceiling. The
     room keeps its seven metres and the fittings do the work instead. */
  function shopClear(seg) { return seg.clearance || CLEAR; }

  function buildInterior(grp, seg, M) {
    var cl = shopClear(seg);
    var floor = sweep(seg, function (t, w) {
      var hw = w / 2;
      return [[-hw, 0], [hw, 0], [hw, -SLAB], [-hw, -SLAB]];
    });
    /* the sweep already scales uvs by 0.3, so the card was being shown at about
       a ninth of its size and the joints fell outside the visible part: the
       floor read as one smooth sheet. Cancel that here. */
    addMesh(grp, floor, M.floor, 'floor', [3.3, 3.3]);
    /* The running line has to stay clear, so the middle of the room is a wide
       bare strip and the eye runs down it. Three things break it up without
       putting anything in the lane: a runner laid down the middle, the pools of
       light the fittings throw on the floor, and a floor that takes a
       reflection instead of swallowing the light. */
    /* The shop dressing is the shop's, not every interior's: the vertical
       route has rooms of its own, and a shopfront across the mouth of one
       put the camera inside a wall. A segment opts in with "shop": true. */
    if (seg.shop) {
      var runner = new Batch(), runnerEdge = new Batch();
      for (var rr = 0; rr < seg.len - 1; rr += 2) {
        var rl = Math.min(2, seg.len - 1 - rr);
        var rm = at2(seg.s0 + rr + rl / 2, 0);
        runner.box(rm.x, rm.y + 0.014, rm.z, 5.7, 0.028, rl + 0.02, -rm.h);
        for (var re = -1; re <= 1; re += 2) {
          var em = at2(seg.s0 + rr + rl / 2, re * 2.85);
          runnerEdge.box(em.x, em.y + 0.016, em.z, 0.10, 0.02, rl + 0.02, -em.h);
        }
      }
      addMesh(grp, runner, runnerMat(), 'runner', [0.345, 0.5]);
      addMesh(grp, runnerEdge, runnerEdgeMat(), 'runneredge', [1, 1]);
      /* pools of light under the fittings, flat on the floor */
      var poolTex = tex(128, 128, function (g, w, h) {
        var grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
        grd.addColorStop(0, 'rgba(255,236,196,1)');
        grd.addColorStop(0.45, 'rgba(255,226,170,.45)');
        grd.addColorStop(1, 'rgba(255,220,160,0)');
        g.fillStyle = grd; g.fillRect(0, 0, w, h);
      });
      var poolMat = new THREE.MeshBasicMaterial({ map: poolTex, transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.42 });
      var lnP = Math.max(2, Math.round(seg.len / 9));
      for (var pi = 0; pi < lnP; pi++) {
        var ps = (pi + 0.5) * (seg.len / lnP);
        var pp = at2(seg.s0 + ps, 0);
        var pool = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 4.6), poolMat);
        pool.rotation.x = -Math.PI / 2;
        pool.rotation.z = -pp.h;
        pool.position.set(pp.x, pp.y + 0.055, pp.z);
        pool.name = 'lightpool';
        grp.add(pool);
      }
    }
    /* three plaster variants, cycled bay by bay: the same wall with the pattern
       at a different scale, a different offset and a slight rotation each time,
       so the eye cannot find the repeat down the length of the room */
    var walls = [new Batch(), new Batch(), new Batch()];
    var ceil = [new Batch(), new Batch(), new Batch()];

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
        walls[i % 3].box(mx, f0.y + cl / 2, mz, 0.4, cl, len, Math.atan2(-dz, dx) + Math.PI / 2);
      }
      // ceiling slab, so the camera is inside a room and not under the sky
      var cp0 = point(seg.s0 + t0, 0), cp1 = point(seg.s0 + t1, 0);
      var cmx = (cp0.x + cp1.x) / 2, cmz = (cp0.z + cp1.z) / 2;
      var cdx = cp1.x - cp0.x, cdz = cp1.z - cp0.z;
      ceil[i % 3].box(cmx, f0.y + cl + 0.2, cmz, f0.w + 0.8, 0.4, Math.hypot(cdx, cdz) + 0.05, Math.atan2(-cdz, cdx) + Math.PI / 2);
    }
    for (var wv = 0; wv < 3; wv++) {
      tagShopFront(addMesh(grp, walls[wv], plasterVariant(M.shopwall || M.cream || M.concrete, wv), 'walls' + wv, [1, 1]));
      tagShopFront(addMesh(grp, ceil[wv], shopCeilMat(M, wv), 'ceiling' + wv, [1, 1]));

    }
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
    addMesh(grp, port, M.navy || M.dark, 'portal', [1, 1]);
    var skirt = new Batch();
    [-1, 1].forEach(function (s2) {
      var sk0 = frame(seg.s0), sk1 = frame(seg.s0 + seg.len);
      var a = point(seg.s0, s2 * (sk0.w / 2 + 0.05)), b = point(seg.s0 + seg.len, s2 * (sk1.w / 2 + 0.05));
      var mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      var dx = b.x - a.x, dz = b.z - a.z;
      skirt.box(mx, sk0.y + 0.09, mz, 0.12, 0.18, Math.hypot(dx, dz), Math.atan2(-dz, dx) + Math.PI / 2);
    });
    addMesh(grp, skirt, M.dark, 'skirting', [1, 1]);
    /* Light does not stop dead at a corner: it gathers dark where the wall
       meets the floor and where it meets the ceiling, and without that the room
       reads as flat panels of colour with no depth. Thin graded strips, not a
       drawn-on band, so they follow the wall's own line. */
    var gather = new Batch();
    for (var gt = 0; gt < n; gt++) {
      var g0 = gt * seg.len / n, g1 = (gt + 1) * seg.len / n;
      for (var gs = -1; gs <= 1; gs += 2) {
        var q0 = point(seg.s0 + g0, gs * (frame(seg.s0 + g0).w / 2 + 0.02));
        var q1 = point(seg.s0 + g1, gs * (frame(seg.s0 + g1).w / 2 + 0.02));
        var gm = frame(seg.s0 + (g0 + g1) / 2);
        var mx2 = (q0.x + q1.x) / 2, mz2 = (q0.z + q1.z) / 2;
        var dx2 = q1.x - q0.x, dz2 = q1.z - q0.z;
        var ln2 = Math.hypot(dx2, dz2) + 0.02;
        var ry2 = Math.atan2(-dz2, dx2) + Math.PI / 2;
        gather.box(mx2, gm.y + 0.34, mz2, 0.05, 0.66, ln2, ry2);         /* foot of the wall */
        gather.box(mx2, gm.y + cl - 0.28, mz2, 0.05, 0.56, ln2, ry2);     /* head of the wall */
      }
    }
    addMesh(grp, gather, shadowMat(0.20), 'wallgather', [1, 1]);
    var footShadow = new Batch();
    for (var fs2 = 0; fs2 < n; fs2++) {
      var h0 = fs2 * seg.len / n, h1 = (fs2 + 1) * seg.len / n;
      for (var hs = -1; hs <= 1; hs += 2) {
        var r0 = point(seg.s0 + h0, hs * (frame(seg.s0 + h0).w / 2 - 0.45));
        var r1 = point(seg.s0 + h1, hs * (frame(seg.s0 + h1).w / 2 - 0.45));
        var hm = frame(seg.s0 + (h0 + h1) / 2);
        var hx = (r0.x + r1.x) / 2, hz = (r0.z + r1.z) / 2;
        var hdx = r1.x - r0.x, hdz = r1.z - r0.z;
        footShadow.box(hx, hm.y + 0.012, hz, 0.9, 0.012, Math.hypot(hdx, hdz) + 0.02, Math.atan2(-hdz, hdx) + Math.PI / 2);
      }
    }
    addMesh(grp, footShadow, shadowMat(0.16), 'footshadow', [1, 1]);
    var lamps = new Batch(), lampHous = new Batch();
    var ln = Math.max(2, Math.round(seg.len / 9));
    for (var li = 0; li < ln; li++) {
      var ls = (li + 0.5) * (seg.len / ln), lf = frame(seg.s0 + ls), lpp = point(seg.s0 + ls, 0);
      /* a panel inside a housing, on a stem: without the housing the panel is
         a white rectangle stuck to the ceiling with no fitting around it */
      /* recessed, not hung: the camera passes 1.2 m under this slab, so a
         fitting that stands down into the room looms in the frame. A slim trim
         and a flat panel in the plane of the ceiling reads as a light without
         ever getting between the camera and the room. */
      lampHous.box(lpp.x, lf.y + cl - 0.06, lpp.z, 2.0, 0.12, 2.0, -lf.h);
      lamps.box(lpp.x, lf.y + cl - 0.20, lpp.z, 1.42, 0.12, 1.42, -lf.h);
      /* and a strip under each soffit, so the light comes from where a shop
         puts it - over the rails - instead of only down the running line */
      for (var sl = -1; sl <= 1; sl += 2) {
        var lp2 = point(seg.s0 + ls, sl * Math.min(2.7, lf.w * 0.32));
        lampHous.box(lp2.x, lf.y + cl - 0.06, lp2.z, 1.35, 0.12, 1.35, -lf.h);
        lamps.box(lp2.x, lf.y + cl - 0.20, lp2.z, 0.95, 0.12, 0.95, -lf.h);
      }
    }
    addMesh(grp, lamps, M.lamp, 'shoplamps', [1, 1]);
    addMesh(grp, lampHous, M.dark, 'lamphousings', [1, 1]);
    if (seg.shop) dressInterior(grp, seg, M);
  }

  /* The shop inside. The fittings stand where the route file's anchors put
     them, not at a fraction of the segment: the counter and the two shelf runs
     come from anchors.json by name. The far portal is built as a door, with a
     frame, a threshold, a leaf swung open and a lamp over it. Behind the
     opening stands a back room, so what you see through the door is the shop
     carrying on instead of a rectangle of sky. */
  /* The Locker wordmark, drawn from the palette already in the build: navy
     #0a1e4a, gold #ffc93c, orange #ff7a1a, the same three the title card and
     the signs use. No new colours. */
  function lockerSignTex(sub, mirror) {
    return tex(512, 192, function (g, w, h) {
      /* the back wall is seen from the reverse side of its quad, which mirrors
         whatever is drawn on it; draw it mirrored so it reads the right way */
      if (mirror) { g.translate(w, 0); g.scale(-1, 1); }
      g.fillStyle = '#0a1e4a'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#ffc93c'; g.lineWidth = 7; g.strokeRect(9, 9, w - 18, h - 18);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffc93c';
      g.font = '900 ' + Math.round(h * 0.46) + 'px Arial, Helvetica, sans-serif';
      g.fillText('LOCKER', w / 2, h * 0.42);
      g.fillStyle = '#ff7a1a';
      g.font = '900 ' + Math.round(h * 0.20) + 'px Arial, Helvetica, sans-serif';
      g.fillText(sub || 'RUN', w / 2, h * 0.78);
    });
  }
  function signMatTex(sub, mirror) {
    var t = lockerSignTex(sub, mirror);
    return new THREE.MeshStandardMaterial({ map: t, emissive: 0xffffff, emissiveMap: t,
      emissiveIntensity: 0.45, roughness: 0.85, metalness: 0.0, side: THREE.DoubleSide });
  }
  function signQuad(b, cx, cy, cz, w, hh, lat) {
    /* left-to-right as the player sees it: the lateral axis runs the other way
       from the one the buildings use, so the word is not mirrored */
    var lx = -lat.x, lz = -lat.z;
    b.quad([cx + lx * w / 2, cy - hh, cz + lz * w / 2],
           [cx - lx * w / 2, cy - hh, cz - lz * w / 2],
           [cx - lx * w / 2, cy + hh, cz - lz * w / 2],
           [cx + lx * w / 2, cy + hh, cz + lz * w / 2], 1, 1);
  }

  function dressInterior(grp, seg, M) {
    var cl = shopClear(seg);
    var A = (typeof SLICE !== 'undefined' && SLICE.anchorsFor) ? SLICE.anchorsFor(seg) : null;
    var fit = new Batch(), wood = new Batch(), lit = new Batch(), goodsB = new Batch(),
        cards = new Batch(), trimB = new Batch();
    function at(s, u) { return { p: point(seg.s0 + s, u), f: frame(seg.s0 + s) }; }
    function put(batch, s, u, yBase, sx, sy, sz, extra) {
      var a = at(s, u);
      batch.box(a.p.x, a.f.y + yBase + sy / 2, a.p.z, sx, sy, sz, -a.f.h + (extra || 0));
    }
    var counter = null, shelfList = [];
    if (A && A.anchors) A.anchors.forEach(function (an) {
      if (an.name === 'counter') counter = an;
      else if (an.kind === 'prop') shelfList.push(an);
    });
    /* Every fitting in the shop stands clear of the rug. The shelf runs had their
       inner faces at 2.87 m and the counter's at 2.23, inside the 2.85 m rug half
       width, which is what crossed him at the hips at 28.2 s. Nothing here moves
       further out than the wall. */
    /* Even set back against the wall the counter crossed him for three frames:
       he runs the rug at up to 2.3 m off centre and its near end still overlaps
       him from the chase lens. Taken out of this stretch entirely, before
       anything reads it. */
    counter = null;
    shelfList.forEach(function (an) {
      var inner = Math.abs(an.u) - (an.halfWidth || 0.45);
      if (inner < 3.15) an.u = (an.u < 0 ? -1 : 1) * (3.15 + (an.halfWidth || 0.45));
    });
    if (counter) {
      /* The counter's inner edge stood at 2.23 m from the centre line, inside the
         rug's 2.85 m half-width, so it crossed him at the hips for three frames
         at 28.2 s even with him held on the rug. It is shallower and set back
         against the wall instead: inner edge at 2.95, back face inside the 4.2 m
         half-width, so it clears the rug without going through the wall. */
      var cu = counter.u + (counter.u < 0 ? counter.halfWidth : -counter.halfWidth);
      var cy = counter.y || 0, cw = counter.halfWidth * 2;
      /* body stands on a kick, so there is a shadow line at the floor */
      put(fit, counter.s, cu, cy + 0.12, cw - 0.12, 0.88, 3.1);
      /* a counter that reads as joinery: a recessed kick at the floor, a panel
         line across the front and two handles, not one teal box */
      put(trimB, counter.s, cu, cy + 0.0, cw - 0.30, 0.12, 3.0);
      put(cards, counter.s, cu + (cu < 0 ? -0.03 : 0.03), cy + 0.52, cw - 0.02, 0.04, 2.9);
      put(trimB, counter.s + 0.55, cu + (cu < 0 ? -cw / 2 : cw / 2), cy + 0.70, 0.06, 0.06, 0.42);
      put(trimB, counter.s - 0.55, cu + (cu < 0 ? -cw / 2 : cw / 2), cy + 0.70, 0.06, 0.06, 0.42);
      /* worktop overhangs the body on every side */
      put(wood, counter.s, cu, cy + 1.0, cw + 0.16, 0.08, 3.34);
      put(fit, counter.s + 1.05, cu, cy + 1.08, 0.36, 0.32, 0.32);        /* till */
      /* the till has a screen and the counter has a lip: a fitting that has
         been bought and used, not a box */
      put(cards, counter.s + 1.05, cu - 0.18, cy + 1.40, 0.05, 0.26, 0.34);
      put(trimB, counter.s, cu, cy + 1.02, cw + 0.2, 0.05, 3.38);
      put(lit, counter.s - 0.9, cu, cy + 1.08, 0.5, 0.10, 0.9);          /* lit tray */
      put(goodsB, counter.s - 0.2, cu, cy + 1.08, 0.34, 0.26, 0.7);      /* a stack of stock */
      put(goodsB, counter.s + 0.35, cu, cy + 1.08, 0.30, 0.34, 0.30);
    }
    shelfList.forEach(function (an, si) {
      var su = an.u + (an.u < 0 ? an.halfWidth : -an.halfWidth);
      var sy = an.y || 0, hgt = si === 0 ? 2.75 : 2.25, ln = si === 0 ? 3.4 : 2.4, sw = an.halfWidth * 2;
      /* two end panels and a back, not a solid block: it reads as shelving */
      put(fit, an.s - ln / 2 + 0.06, su, sy, sw, hgt, 0.12);
      put(fit, an.s + ln / 2 - 0.06, su, sy, sw, hgt, 0.12);
      put(fit, an.s, su + (su < 0 ? -sw / 2 + 0.05 : sw / 2 - 0.05), sy, 0.1, hgt, ln);
      put(trimB, an.s, su, sy + hgt - 0.04, sw + 0.06, 0.08, ln + 0.06);
      for (var k = 0; k < 4; k++) {
        var by = sy + 0.1 + k * (hgt - 0.2) / 3.6;
        put(wood, an.s, su, by, sw, 0.06, ln - 0.1);
        /* stock on the board: three boxes, a different colour from the wall */
        for (var k2 = 0; k2 < 3; k2++)
          put(k2 === 1 ? lit : goodsB, an.s - ln * 0.3 + k2 * (ln * 0.3), su, by + 0.06, sw * 0.62, 0.30, 0.34);
        /* a price card on the front edge of every board */
        put(cards, an.s, su + (su < 0 ? -sw / 2 + 0.06 : sw / 2 - 0.06), by + 0.02, 0.04, 0.14, ln * 0.5);
      }
    });
    /* Floor at the sides. The strip between the runner and the rails was bare
       grey stone for the whole length, which is what made ten metres read as a
       hall. Low steps at the foot of each run, display tables with folded
       stacks, and plinths with one piece on them. Every position is measured
       out from the runner's own edge, so nothing ever enters the lane. */
    var furnB = new Batch(), furnTop = new Batch(), foldB = new Batch(), plinB = new Batch();
    var keepS = [];
    if (counter) keepS.push(counter.s);
    shelfList.forEach(function (an) { keepS.push(an.s); });
    for (var fs = 5; fs < seg.len - 4; fs += 5) {
      for (var fgn = -1; fgn <= 1; fgn += 2) {
        var ff = frame(seg.s0 + fs);
        /* the outer lane runs at u 2.35 and the runner is half a metre wide, so
           a table has to start beyond 2.95; where the room has narrowed to 6.4
           there is no room left for one and the floor stays clear */
        var uu = fgn * (ff.w / 2 - 1.6);
        if (Math.abs(uu) < 2.95) continue;
        /* the tables between s 26 and 34 stood in the chase lens's line to him and
           took a tenth of him at 288 m; they are moved along the aisle, not
           narrowed, so the shop keeps its fittings and the rug stays clear */
        if (fs > 25 && fs < 40) continue;
        var clash = false;
        for (var kk = 0; kk < keepS.length; kk++) if (Math.abs(keepS[kk] - fs) < 2.8) clash = true;
        if (clash) continue;
        put(furnB, fs, uu + fgn * 0.5, 0, 0.85, 0.22, 2.4);
        put(furnTop, fs, uu + fgn * 0.5, 0.22, 0.9, 0.05, 2.46);
        if ((Math.round(fs / 5) % 2) === 0) {
          put(furnB, fs, uu, 0, 1.05, 0.84, 1.45);
          put(furnTop, fs, uu, 0.84, 1.11, 0.05, 1.51);
          for (var st = 0; st < 3; st++)
            put(foldB, fs + 0.4 - st * 0.4, uu, 0.89, 0.6, 0.10, 0.40);
        } else {
          put(plinB, fs, uu, 0, 0.52, 0.60, 0.52);
          put(foldB, fs, uu, 0.60, 0.26, 0.28, 0.26);
        }
      }
    }
    addMesh(grp, furnB, M.counter || M.dark, 'floorfurniture', [1, 1]);
    addMesh(grp, furnTop, M.counterTop || M.concrete, 'furnituretops', [1, 1]);
    addMesh(grp, foldB, M.goods || M.dark, 'foldedstock', [1, 1]);
    addMesh(grp, plinB, M.counterTop || M.concrete, 'plinths', [1, 1]);

    /* Upper wall. Above the rails the plaster ran untouched to the slab, and
       that emptiness is what seven metres of ceiling looked like. A navy
       signage band with a gold line top and bottom, running the length of both
       walls, gives the height a reason and puts the brand where the eye lands. */
    var bandB = new Batch(), bandG = new Batch();
    for (var bs = 0; bs < seg.len - 0.1; bs += 2) {
      var bf = frame(seg.s0 + bs + 1);
      for (var bgn = -1; bgn <= 1; bgn += 2) {
        var bu = bgn * (bf.w / 2 - 0.05);
        put(bandB, bs + 1, bu, 3.30, 0.12, 0.64, 2.02);
        put(bandG, bs + 1, bu - bgn * 0.05, 3.24, 0.09, 0.07, 2.02);
        put(bandG, bs + 1, bu - bgn * 0.05, 3.93, 0.09, 0.07, 2.02);
      }
    }
    addMesh(grp, bandB, M.counter || M.dark, 'signband', [1, 1]);
    addMesh(grp, bandG, M.gold || M.lamp, 'signbandgold', [1, 1]);
    addMesh(grp, fit, M.counter || M.dark, 'fittings', [1, 1]);
    addMesh(grp, cards, M.counterTop || M.concrete, 'pricecards', [1, 1]);
    addMesh(grp, trimB, M.counterTop || M.concrete, 'counterlip', [1, 1]);
    addMesh(grp, wood, M.counterTop || M.concrete, 'fitboards', [1, 1]);
    addMesh(grp, lit, M.lamp, 'fitgoods', [1, 1]);
    addMesh(grp, goodsB, M.goods || M.dark, 'stock', [1, 1]);

    /* the garments. This is a clothes shop, so the rails are the room: packed,
       in colour, at different lengths, with hangers over each piece, running
       the length of both walls between the fittings. One rail per stretch with
       an upright every couple of metres, and the pieces hung close together so
       the wall reads as stock rather than as pale sticks. */
    var rails = new Batch(), hangers = new Batch();
    var cloth = [new Batch(), new Batch(), new Batch(), new Batch(), new Batch(), new Batch()];
    var shadeB = [new Batch(), new Batch()];
    /* declared here, not beside the colour table further down: a var below its
       first use is undefined at the point the rails are built */
    var CLOTH_SHADE = { 3: 0xb9ab92, 1: 0x9a7c34 };
    function shadeBatch(ci) { return shadeB[ci === 1 ? 1 : 0]; }
    var wHalf = frame(seg.s0 + 10).w / 2;
    var clothMats = null;
    var runs = [[2.4, 20.5], [22.5, 36.5], [38.5, 57.5]];
    runs.forEach(function (run) {
      [-1, 1].forEach(function (side) {
        /* the room narrows from 10.5 m to 6.4 m along its length, so the rail
           has to follow the wall it hangs on, not a single offset measured at
           the door: a fixed offset puts the far half of the stock inside the
           wall. */
        function wallU(sPos) { return side * (frame(seg.s0 + sPos).w / 2 - 0.42); }
        var ru = wallU(sA);
        var sA = run[0], sB = run[1];
        /* the counter and the shelf runs stand against these walls: leave the
           rail clear where a fitting is bolted to it */
        if (counter && Math.sign(counter.u) === side) {
          var cS = counter.s;
          if (sA < cS + 2.2 && sB > cS - 2.2) {
            if (cS - sA > 2.4) sB = Math.min(sB, cS - 2.2);
            else sA = Math.max(sA, cS + 2.2);
          }
        }
        shelfList.forEach(function (an) {
          if (Math.sign(an.u) !== side) return;
          if (sB > an.s - 2.0 && sA < an.s + 2.0) {
            if (an.s - sA > 2.2) sB = Math.min(sB, an.s - 2.0);
            else if (sB - an.s > 2.2) sA = Math.max(sA, an.s + 2.0);
          }
        });
        if (sB - sA < 2.0) return;
        /* the bar in one-metre pieces, each on its own width, so it steps in
           with the wall instead of running straight through it */
        for (var bp = sA; bp < sB - 0.01; bp += 1.0) {
          var bl = Math.min(1.0, sB - bp);
          var bm = at(bp + bl / 2, wallU(bp + bl / 2));
          rails.box(bm.p.x, bm.f.y + 1.92, bm.p.z, 0.05, 0.05, bl + 0.02, -bm.f.h);
          rails.box(bm.p.x, bm.f.y + 2.72, bm.p.z, 0.04, 0.04, bl + 0.02, -bm.f.h);
        }
        for (var up = sA; up <= sB + 0.01; up += 2.4) {
          var ua = at(up, wallU(up));
          rails.box(ua.p.x, ua.f.y + 2.20, ua.p.z, 0.04, 0.58, 0.04, -ua.f.h);
        }
        /* Pieces that overlap a little, each with a shoulder, a taper, a sleeve
           and a hem that is not a straight cut. A board of colour reads as a
           colour chart however good the spacing is; what makes it clothes at
           running speed is the outline. */
        for (var gs2 = sA + 0.16; gs2 < sB - 0.1; gs2 += 0.26) {
          var row = ((Math.floor(gs2 * 3.7) % 6) === 0) ? 1 : 0;
          var ga = at(gs2, wallU(gs2) - side * (0.22 + row * 0.17));
          var ci = Math.floor(gs2 * 7.3) % 6;
          var seed = Math.floor(gs2 * 37.1);
          var gh = 1.06 + ((seed % 4) * 0.09) - row * 0.10;
          var gw = 0.36 + ((seed % 3) * 0.035);
          var gy = ga.f.y + 1.88 - row * 0.06 - gh;
          var cb = cloth[ci];
          /* shoulder: the widest part, right under the hanger */
          cb.box(ga.p.x, gy + gh - 0.06, ga.p.z, 0.12, 0.13, gw * 1.06, -ga.f.h);
          /* body, upper half then lower half stepped in, so the piece tapers */
          cb.box(ga.p.x, gy + gh * 0.66, ga.p.z, 0.11, gh * 0.56, gw, -ga.f.h);
          var cbs = (CLOTH_SHADE[ci] !== undefined);
          var lower = cbs ? shadeBatch(ci) : cb;
          if (cbs) shadeBatch(ci).box(ga.p.x + side * 0.004, gy + gh - 0.14, ga.p.z, 0.13, 0.05, gw * 1.0, -ga.f.h);
          lower.box(ga.p.x + side * 0.012, gy + gh * 0.24, ga.p.z, 0.10, gh * 0.42, gw * 0.88, -ga.f.h);
          /* a sleeve hanging on one side, alternating with the next piece */
          var sl = (seed % 2) ? 1 : -1;
          cb.box(ga.p.x, gy + gh * 0.60, ga.p.z + sl * gw * 0.56, 0.10, gh * 0.40, gw * 0.26, -ga.f.h);
          /* hem: a fold, set slightly off square */
          cb.box(ga.p.x + side * 0.02, gy + 0.035, ga.p.z + sl * 0.02, 0.14, 0.07, gw * 0.94, -ga.f.h);
          /* hanger: a hook and a bar, visible above the shoulders */
          hangers.box(ga.p.x, ga.f.y + 1.91, ga.p.z, 0.03, 0.10, 0.03, -ga.f.h);
          hangers.box(ga.p.x, gy + gh + 0.01, ga.p.z, 0.03, 0.04, gw * 0.8, -ga.f.h);
          /* the second, shorter run above: the eye at running height is level
             with the upper wall */
          if ((Math.floor(gs2 * 2.3) % 2) === 0) {
            var ci2 = (ci + 3) % 6;
            var gh2 = 0.58 + ((seed % 3) * 0.06);
            var gy2 = ga.f.y + 2.68 - gh2;
            cloth[ci2].box(ga.p.x, gy2 + gh2 * 0.55, ga.p.z, 0.11, gh2 * 0.9, gw * 0.86, -ga.f.h);
            cloth[ci2].box(ga.p.x, gy2 + 0.04, ga.p.z, 0.13, 0.06, gw * 0.78, -ga.f.h);
            hangers.box(ga.p.x, ga.f.y + 2.70, ga.p.z, 0.03, 0.07, 0.03, -ga.f.h);
          }
        }
      });
    });
    addMesh(grp, rails, M.dark, 'rails', [1, 1]);
    addMesh(grp, hangers, M.metal || M.dark, 'hangers', [1, 1]);
    var CLOTH_COLS = [0x1f2a44, 0xc9a24a, 0xb4522f, 0xe6dcc6, 0x2f5d54, 0x6d6f74];
    var CLOTH_NAMES = ['navy', 'gold', 'rust', 'cream', 'teal', 'grey'];
    for (var cq = 0; cq < 6; cq++) {
      addMesh(grp, cloth[cq], clothMat(CLOTH_COLS[cq]), 'cloth-' + CLOTH_NAMES[cq], [1, 1]);
    }
    addMesh(grp, shadeB[0], clothMat(CLOTH_SHADE[3]), 'cloth-cream-shade', [1, 1]);
    addMesh(grp, shadeB[1], clothMat(CLOTH_SHADE[1]), 'cloth-gold-shade', [1, 1]);

    /* folded stock and floor goods: a stack on the counter, baskets and a bin
       against the wall, so the room has something at floor level besides the
       fittings and the running line stays clear */
    var floorGoods = new Batch(), basket = new Batch();
    if (counter) {
      var fu = counter.u + (counter.u < 0 ? counter.halfWidth : -counter.halfWidth);
      for (var fk = 0; fk < 3; fk++) {
        put(floorGoods, counter.s - 1.3 + fk * 0.42, fu, 1.08, 0.34, 0.16 + (fk % 2) * 0.06, 0.30);
      }
    }
    [[7.5, -1], [19.0, 1], [33.0, -1], [47.5, 1], [54.0, -1]].forEach(function (fr, fi) {
      var bu = fr[1] * (frame(seg.s0 + fr[0]).w / 2 - 0.64);
      var ba = at(fr[0], bu);
      var bh = 0.52 + (fi % 3) * 0.12;
      basket.box(ba.p.x, ba.f.y + bh / 2, ba.p.z, 0.52, bh, 0.52, -ba.f.h);
      floorGoods.box(ba.p.x, ba.f.y + bh + 0.10, ba.p.z, 0.42, 0.20, 0.42, -ba.f.h);
    });
    addMesh(grp, basket, M.counter || M.dark, 'baskets', [1, 1]);
    addMesh(grp, floorGoods, M.goods || M.dark, 'floorgoods', [1, 1]);

    /* the far portal, built as a door. The frame stands just inside the room so
       it does not fight the jamb geometry. */
    /* The stairwell portal gets a taller head. At 2.55 m the header crossed the
       stair lens as it rose through the mouth and took a quarter of him for two
       frames; 3.5 m still reads as a doorway and leaves the lens clear. */
    var dS = seg.len - 0.35, fe = frame(seg.s0 + dS), hw = fe.w / 2, dh = 2.55;
    var dw = new Batch(), dl = new Batch(), dt = new Batch();
    /* Where the route carries on into the stairwell the mouth is a plain
       opening: no jambs and no head. The frame stood in the stair lens's way and
       took a fifth of him for two frames at 31 s. The stairwell walls on both
       sides still read as a doorway, and the threshold strip keeps it a way in. */
    if (!seg.openOut) [-1, 1].forEach(function (s2) {
      var jp = point(seg.s0 + dS, s2 * (hw - 0.46));
      dw.box(jp.x, fe.y + dh / 2, jp.z, 0.46, dh, 0.62, -fe.h);
    });
    var tp = point(seg.s0 + dS, 0);
    if (!seg.openOut) dw.box(tp.x, fe.y + dh + 0.20, tp.z, hw * 2 - 0.24, 0.40, 0.62, -fe.h);
    /* Wall above the door head, all the way to the ceiling. Without it the head
       is a free-standing ledge: from a camera high in a 7 m shop you look over
       it into the back room, and it reads as a beam lying across the opening. */
    var headTop = fe.y + dh + 0.40;
    var fillH = (fe.y + cl) - headTop;
    /* When the route carries on through this end there is no wall above the
       head: the room opens into the stairwell, and the lens - 5.4 m up and 7.6 m
       back - has air to pass through instead of a wall to sit inside. */
    if (fillH > 0.2 && !seg.openOut) dw.box(tp.x, headTop + fillH / 2, tp.z, hw * 2, fillH, 0.62, -fe.h);
    /* the Locker sign over the door */
    var latD = { x: Math.cos(fe.h), z: -Math.sin(fe.h) };
    if (!seg.openOut) {
      dl.box(tp.x, fe.y + dh + 0.78, tp.z, Math.min(2.6, hw * 1.4), 0.78, 0.14, -fe.h);
      var signDoor = new Batch();
      signQuad(signDoor, tp.x, fe.y + dh + 0.78, tp.z - Math.cos(fe.h) * 0.09,
               Math.min(2.4, hw * 1.3), 0.34, latD);
      addMesh(grp, signDoor, signMatTex('RUN'), 'doorsign', [1, 1]);
    }
    /* a brass-coloured threshold strip, so the opening reads as a way in */
    dt.box(tp.x, fe.y + 0.02, tp.z, hw * 2 - 0.6, 0.04, 0.7, -fe.h);
    /* No leaf. A door standing open across the running line put a beam at waist
       height in the runner's path, so the opening is left clear: frame, header
       and threshold only, nothing between the jambs below two metres. */
    var jambL = point(seg.s0 + dS, -(hw - 0.46)), jambR = point(seg.s0 + dS, (hw - 0.46));
    dw.box(jambL.x, fe.y + 2.06, jambL.z, 0.10, 0.06, 0.10, -fe.h);
    dw.box(jambR.x, fe.y + 2.06, jambR.z, 0.10, 0.06, 0.10, -fe.h);
    addMesh(grp, dw, M.floor, 'door', [1, 1]);
    addMesh(grp, dt, M.lamp, 'threshold', [1, 1]);
    /* a lamp over the door, so the opening is warm rather than a hole. It hangs
       beside the opening and not on the centreline at +0.62: the chase lens rides 5.40 m up and 7.6 m
       back, so at the moment the runner is on the stair the lens is exactly at
       3.34 m on this centreline and the housing at +0.62 sat 0.30 m in front of
       it - a dark slab across the whole frame with the lit lamp under it. The
       camera does not move; the lamp goes up over it. */
    var gp = point(seg.s0 + seg.len - 1.1, -(hw + 0.34));
    dl.box(gp.x, fe.y + dh - 0.02, gp.z, 0.30, 0.09, 0.72, -fe.h);
    /* a dark housing around it: bare, the lit slab reads as a stray white sliver
       on the wall above the opening */
    var lampHous = new Batch();
    lampHous.box(gp.x, fe.y + dh + 0.06, gp.z, 0.40, 0.08, 0.86, -fe.h);
    lampHous.box(gp.x, fe.y + dh - 0.08, gp.z, 0.40, 0.04, 0.86, -fe.h);
    addMesh(grp, lampHous, M.dark, 'doorlamphousing', [1, 1]);
    addMesh(grp, dl, M.lamp, 'doorlamp', [1, 1]);

    /* the room behind the opening */
    var pe = point(seg.s0 + seg.len, 0), h = fe.h;
    /* direction of travel along the route at this station: point() advances with
       s the same way the runner does. The back room is built on the far side of
       the portal, not inside the shop. */
    var fwd = { x: Math.sin(h), z: Math.cos(h) }, lat = { x: Math.cos(h), z: -Math.sin(h) };
    function bp(d, u, y) { return { x: pe.x + fwd.x * d + lat.x * u, y: fe.y + y, z: pe.z + fwd.z * d + lat.z * u }; }
    /* the room behind the door exists only when the shop is the end of the
       route; when the route goes on, the stairs are what is behind the opening */
    var RL = seg.openOut ? 0 : 7.0, RW = 2.7, shell = new Batch(), bfloor = new Batch();
    var q = bp(RL / 2, 0, -0.15); bfloor.box(q.x, q.y, q.z, RW * 2, 0.3, RL, -h);
    q = bp(RL / 2, 0, cl);        shell.box(q.x, q.y, q.z, RW * 2, 0.3, RL, -h);
    [-1, 1].forEach(function (s3) {
      var w = bp(RL / 2, s3 * RW, cl / 2);
      shell.box(w.x, w.y, w.z, 0.35, cl, RL, -h);
    });
    q = bp(RL, 0, cl / 2);        shell.box(q.x, q.y, q.z, RW * 2, cl, 0.35, -h);
    /* the sales floor's walls are a warmer, deeper plaster than the shop's own,
       so the room does not read as a white box through the doorway */
    var bwall = (M.shopwall || M.concrete).clone();
    bwall.color = new THREE.Color(0x9c8a6c);
    /* When the route carries on, there is no back room: its end wall stands at
       the door plane and, with the room's depth at zero, it becomes a full
       height wall across the opening - the tan slab that filled the frame at
       324 m while the lens came out of the shop behind the runner. */
    if (!seg.openOut) {
      addMesh(grp, shell, bwall, 'backroom', [1, 1]);
      addMesh(grp, bfloor, M.floor, 'backroomfloor', [1, 1]);
    }
    var bfit = new Batch(), blit = new Batch();
    q = bp(RL * 0.45, RW * 0.74, 0.5); bfit.box(q.x, q.y, q.z, 0.7, 1.0, 1.8, -h);
    q = bp(RL * 0.62, -RW * 0.76, 0.95); bfit.box(q.x, q.y, q.z, 0.7, 1.9, 1.6, -h);
    /* the sales floor: rails of real pieces down both sides, so the room behind
       the door is the shop carrying on and not a lit box */
    var brails = new Batch(), bclothA = new Batch(), bclothB = new Batch(), bfurn = new Batch();
    [-1, 1].forEach(function (sd) {
      var ru2 = sd * (RW - 0.55);
      for (var bs = 1.5; bs < RL - 1.3; bs += 2.1) {
        var rp = bp(bs, ru2, 1.55);
        brails.box(rp.x, rp.y + 0.10, rp.z, 0.05, 0.05, 2.0, -h);
        brails.box(rp.x, rp.y + 0.36, rp.z, 0.04, 0.44, 0.04, -h);
        for (var k4 = 0; k4 < 4; k4++) {
          var cp = bp(bs - 0.72 + k4 * 0.46, ru2 - sd * 0.20, 0.96 + (k4 % 2) * 0.05);
          (k4 % 2 ? bclothA : bclothB).box(cp.x, cp.y, cp.z, 0.05, 0.80 + (k4 % 3) * 0.07, 0.26, -h);
        }
      }
    });
    addMesh(grp, brails, M.dark, 'backrails', [1, 1]);
    addMesh(grp, bclothA, M.lamp, 'backcloth-gold', [1, 1]);
    addMesh(grp, bclothB, M.counter || M.dark, 'backcloth-deep', [1, 1]);
    q = bp(RL * 0.5, 0, cl - 0.9); blit.box(q.x, q.y, q.z, 0.5, 0.34, 0.5, -h);
    q = bp(RL * 0.5, 0, cl - 0.52); blit.box(q.x, q.y, q.z, 1.0, 0.14, 1.0, -h);
    /* a warm back wall and a lit counter behind the door: from the corridor the
       opening is a lit room carrying on, not a grey dead end */
    /* the whole back wall of the room is lit, so from the far end of the shop
       the door is a bright warm rectangle and not a grey hole */
    /* the far wall is the shop's own wall. A flat glowing panel there read as a
       blown-out white rectangle through the door; instead the wall is plaster,
       with a warm lit band along its foot and the wordmark on it. */
    q = bp(RL - 0.30, 0, cl * 0.5); shell.box(q.x, q.y, q.z, RW * 2, cl, 0.12, -h);
    /* light in that room comes from three small panels in housings on its
       ceiling, not from a glowing band along the wall, which read as a blown-out
       white surface through the doorway. */
    [1.6, 3.5, 5.4].forEach(function (bd) {
      q = bp(bd, 0, cl - 0.30); blit.box(q.x, q.y, q.z, 0.62, 0.10, 0.62, -h);
      q = bp(bd, 0, cl - 0.22); shell.box(q.x, q.y, q.z, 0.78, 0.10, 0.78, -h);
    });
    /* and the wordmark on it, sized to be read from the entrance */
    var latB = { x: Math.cos(h), z: -Math.sin(h) };
    var wq = bp(RL - 0.42, 0, 1.95);
    var signWall = new Batch();
    signQuad(signWall, wq.x, wq.y, wq.z, RW * 1.25, RW * 0.24, latB);
    if (!seg.openOut) addMesh(grp, signWall, signMatTex('RUN', true), 'wallsign', [1, 1]);
    /* furniture is kept to the side walls: the old counter stood across the
       sight line and read as a beam crossing the opening at waist height */
    /* the two counters were going into the lit batch, so two floor-level boxes
       were emissive: through the doorway that is a bright white band lying
       across the floor of the room. Furniture is furniture, not a light. */
    q = bp(RL * 0.35, RW * 0.72, 0.5); bfurn.box(q.x, q.y, q.z, 0.6, 0.9, 1.6, -h);
    q = bp(RL * 0.62, -RW * 0.74, 0.45); bfurn.box(q.x, q.y, q.z, 0.6, 0.8, 1.3, -h);
    if (!seg.openOut) {
      addMesh(grp, bfurn, M.shelf || M.counter || M.dark, 'backfurniture', [1, 1]);
      addMesh(grp, bfit, M.dark, 'backfittings', [1, 1]);
      addMesh(grp, blit, M.lamp, 'backlamp', [1, 1]);
    }
  }

  /* stairs: real steps, side walls, a ceiling. The runner's ground is the
     segment slope, and the steps average to it (contract §7). */
  /* The shop sits in a block, not in open sky. The street's own building line
     stops at the segment before it, so from the road the entry read as a portal
     standing on the pavement with nothing either side. This carries the same
     building line past the shop on both sides: boxes at the same heights and
     the same wall material as the rest of the route, with a parapet on top and
     a dark plinth at the foot, so the block reads as built and not as a slab. */
  /* The shop sits in a block, not in open sky. The street's own building line
     stops at the segment before it, so from the road the entry read as a portal
     standing on the pavement with nothing either side. These blocks wear the
     street's own facade cards - the same shutters, balconies, laundry, dishes,
     awnings and shop signs the accepted street has painted on it - at the
     street's own block length, so the shop sits in the street he already knows
     instead of in a plainer version of it. */
  function buildShopBlock(grp, seg, M) {
    var hook = (typeof window !== 'undefined' && window.LOCKER_FACADES) || null;
    /* These blocks are the shop's own neighbours, and at night their card faces,
       roofs and parapets were the last full-daylight surfaces in the frame above
       the sign: the night pass could not reach them because the mesh carries a
       three-material array and the card material is shared with the street's own
       facades. So the segment gets its own copies of all three slots and all of
       them are registered; the street keeps the shared ones untouched. */
    var sb = seg.__shopBlockMats;
    if (!sb) {
      sb = seg.__shopBlockMats = { roof: (M.roof || M.concrete).clone(), conc: M.concrete.clone(), cards: {} };
      tagShopFront({ material: sb.roof });
      tagShopFront({ material: sb.conc });
      /* the neighbours are not the shop: at night they sit further back than its
         frontage, so the same 0.40 would leave a pale mass over the sign */
      sb.roof.userData.shopDim = 0.26; sb.conc.userData.shopDim = 0.26;
    }
    var n = Math.max(2, Math.round(seg.len / 13.2));
    var step = seg.len / n;
    for (var i = 0; i < n; i++) {
      var t = (i + 0.5) * step;
      var f = frame(seg.s0 + t);
      for (var sd = -1; sd <= 1; sd += 2) {
        var idx = ((i + (sd > 0 ? 4 : 0)) % 8 + 8) % 8;
        var info = hook ? hook(idx) : null;
        var hgt = (info && info.h) ? info.h : 12;
        var p = point(seg.s0 + t, sd * (f.w / 2 + 0.35 + 0.55));
        var g = new THREE.BoxGeometry(1.1, 1, step + 0.04);
        g.clearGroups();
        g.addGroup(0, 12, 0);    /* px + nx: the card, as the street lays it out */
        g.addGroup(12, 6, 1);    /* py: roof */
        g.addGroup(18, 18, 2);   /* ny + pz + nz: soffit and party walls */
        var card = info ? info.mat : M.wall;
        if (card) {
          var ck = card.uuid || 'wall';
          if (!sb.cards[ck]) { sb.cards[ck] = card.clone(); tagShopFront({ material: sb.cards[ck] }); sb.cards[ck].userData.shopDim = 0.26; }
          card = sb.cards[ck];
        }
        var m = new THREE.Mesh(g, [card, sb.roof, sb.conc]);
        m.position.set(p.x, f.y + hgt / 2, p.z);
        m.scale.y = hgt;
        m.rotation.y = -f.h;
        m.name = 'shopblock';
        grp.add(m);
        var par = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.7, step + 0.04), sb.conc);
        par.position.set(p.x, f.y + hgt + 0.35, p.z);
        par.rotation.y = -f.h; par.name = 'shopblockparapet';
        grp.add(par);
        /* a water tank on one block in three, so the roof line is not a clean
           sawtooth all the way down the segment */
        if ((i + (sd > 0 ? 1 : 0)) % 3 === 0) {
          var tk = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.5, 1.6), M.dark);
          tk.position.set(p.x, f.y + hgt + 1.4, p.z);
          tk.rotation.y = -f.h; tk.name = 'shopblocktank';
          grp.add(tk);
        }
      }
    }
  }

  /* The shopfront, street side. Without it the entry reads as a portal in a
     wall: no name over the door, nothing to walk under, nothing in the window.
     All three take the wordmark's own palette - navy #0a1e4a, gold #ffc93c,
     orange #ff7a1a - so the frontage is the same brand as the sign inside. */
  /* The shop's own frontage materials, registered so the night can be put on
     them without touching the sky or the street: a dim warm face with a bright
     doorway in it, while the room behind keeps the light it has. */
  function tagShopFront(mesh) {
    if (!mesh || !mesh.material) return mesh;
    if (!SLICE.shopFrontMats) SLICE.shopFrontMats = [];
    var m = mesh.material;
    if (!m.userData || !m.userData.shopBase) {
      if (!m.userData) m.userData = {};
      /* a material with no usable colour would be tinted into NaN and render
         as a bright sheet, so the base is always a real colour */
      m.userData.shopBase = (m.color && isFinite(m.color.r)) ? m.color.clone() : new THREE.Color(0xcfbf9e);
      m.userData.shopEmissive = (m.emissiveIntensity !== undefined) ? m.emissiveIntensity : null;
    }
    if (SLICE.shopFrontMats.indexOf(m) < 0) SLICE.shopFrontMats.push(m);
    return mesh;
  }

  function dressShopfront(grp, seg, M) {
    var cl = shopClear(seg);
    var f0 = frame(seg.s0), p0 = point(seg.s0, 0);
    var lat = { x: Math.cos(f0.h), z: Math.sin(f0.h) };
    var s0 = seg.s0;

    /* the sign board over the door, its own thickness, then the wordmark face
       proud of it so the letters are never sunk in the wall */
    var board = new Batch();
    var by = f0.y + cl + 1.55;
    board.box(p0.x, by, p0.z, 7.6, 1.5, 0.3, -f0.h);
    addMesh(grp, board, M.dark, 'shopsignboard', [1, 1]);
    var face = new Batch();
    var sp = point(s0 - 0.18, 0);
    signQuad(face, sp.x, by, sp.z, 7.2, 0.62, lat);
    var fm = signMatTex('RUN');
    fm.emissiveIntensity = 0.7;
    addMesh(grp, face, fm, 'shopsignface', [1, 1]);

    /* the awning: gold and orange stripes, sloping out over the entrance, with
       a valance hanging off the outer edge so it reads from below as well */
    var awnA = new Batch(), awnB = new Batch(), valA = new Batch(), valB = new Batch();
    var wIn = f0.w, stripes = 15, half = wIn / 2 - 0.2;
    var yIn = f0.y + cl + 0.62, yOut = f0.y + cl - 0.42, depth = 2.4;
    for (var j = 0; j < stripes; j++) {
      var u0 = -half + (2 * half) * (j / stripes), u1 = -half + (2 * half) * ((j + 1) / stripes);
      var A = point(s0 - 0.12, u0), B = point(s0 - 0.12, u1);
      var C = point(s0 - 0.12 - depth, u1), D = point(s0 - 0.12 - depth, u0);
      var b = (j % 2) ? awnB : awnA;
      b.quad([A.x, yIn, A.z], [B.x, yIn, B.z], [C.x, yOut, C.z], [D.x, yOut, D.z], 1, 1);
      var v = (j % 2) ? valB : valA;
      v.quad([D.x, yOut, D.z], [C.x, yOut, C.z], [C.x, yOut - 0.34, C.z], [D.x, yOut - 0.34, D.z], 1, 1);
    }
    addMesh(grp, awnA, M.lamp, 'awning-gold', [1, 1]);
    addMesh(grp, awnB, M.goods, 'awning-orange', [1, 1]);
    addMesh(grp, valA, M.lamp, 'awningval-gold', [1, 1]);
    addMesh(grp, valB, M.goods, 'awningval-orange', [1, 1]);

    /* The approach to the shop is a shop frontage, not carriageway: paving
       slabs from the kerb line to the door, a kerb at the outer edge, and a mat
       at the door. The road's painted lane lines stop at the paving instead of
       running up to the shopfront. */
    var fore = new Batch(), kerbF = new Batch(), matB = new Batch();
    /* Six metres, not fourteen: a threshold in front of a shop, not a plaza laid
       over the road. The road runs to within six metres of the door and the
       pavements keep running to the frontage on both sides. */
    for (var ft = 0; ft < 6; ft += 2) {
      var fm2 = point(s0 - 5 + ft + 1, 0);
      fore.box(fm2.x, fm2.y + 0.03, fm2.z, f0.w + 0.2, 0.06, 2.02, -fm2.h);
    }
    var fk = point(s0 - 6.2, 0);
    kerbF.box(fk.x, fk.y + 0.06, fk.z, f0.w + 0.5, 0.16, 0.34, -fk.h);
    /* its own material, so the paving in front of the shop is the same paving he
       walked in on and reads as slabs rather than one pale plate */
    /* Its own material so it can be the paving's own warm stone instead of
       white, which blew out to near-white when lit, and so its joints sit at
       paving scale: 0.6-0.8 m, not one 256 px image over the whole slab. The
       map is shared, the colour is not, so nothing else on the street moves. */
    var foreTex = tex(128, 128, function (g, w, h) {
      /* paving stones, not a sheet: a warm stone field with a joint every 32 px
         and a little grain, so at 0.7 m per stone the eye reads slabs */
      g.fillStyle = '#b3a78f'; g.fillRect(0, 0, w, h);
      for (var i2 = 0; i2 < 900; i2++) {
        g.fillStyle = ['#bdb199', '#a89c85', '#c2b69e', '#9f937c'][i2 % 4];
        g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
      }
      g.strokeStyle = 'rgba(92,84,70,.55)'; g.lineWidth = 2;
      for (var gy = 0; gy <= h; gy += 32) { g.beginPath(); g.moveTo(0, gy); g.lineTo(w, gy); g.stroke(); }
      for (var gx = 0; gx <= w; gx += 32) { g.beginPath(); g.moveTo(gx, 0); g.lineTo(gx, h); g.stroke(); }
      g.strokeStyle = 'rgba(120,112,96,.35)'; g.lineWidth = 1;
      for (var gy2 = 16; gy2 <= h; gy2 += 32) { g.beginPath(); g.moveTo(0, gy2); g.lineTo(w, gy2); g.stroke(); }
    });
    var foreMat = new THREE.MeshStandardMaterial({ map: foreTex, color: 0xffffff, roughness: 0.88, metalness: 0.02, side: THREE.DoubleSide });
    addMesh(grp, fore, foreMat, 'shopforecourt', [1.2, 2.2]);
    /* the kerb is the darker line where the road meets the paving, not a pale
       strip across the front of it */
    addMesh(grp, kerbF, M.dark || M.concrete, 'shopforekerb', [1, 1]);

    /* Vendors on the stone. The forecourt was accepted as paving with nothing
       standing on it, so the last six metres before the door were the only
       dressed street on the route with no life on them. Two stalls stand at the
       pavement side, their tables and canopies inside the kerb line: the middle
       of the forecourt is the running line and stays empty, because the door is
       where he is going and nothing may stand in it. Their materials are copies,
       registered for the night pass, so the stalls go down with the frontage at
       night without touching the shelf, goods and gold the lit interior uses. */
    var vm = {
      wood: M.shelf.clone(), goods: M.goods.clone(), gold: M.gold.clone(),
      cream: M.cream.clone(), navy: M.navy.clone(), dark: M.dark.clone(), metal: M.metal.clone()
    };
    ['wood', 'goods', 'gold', 'cream', 'navy', 'dark', 'metal'].forEach(function (k) {
      tagShopFront({ material: vm[k] });
      vm[k].userData.shopDim = 0.46;
    });
    var bWood = new Batch(), bGoods = new Batch(), bGold = new Batch(), bCream = new Batch(),
        bNavy = new Batch(), bDark = new Batch(), bMetal = new Batch();
    function vendorStall(sAt, sd) {
      var f = frame(sAt);
      var off = sd * (f.w / 2 - 1.45);
      var p = point(sAt, off);
      var rot = -f.h;
      var y = f.y + 0.06;
      /* table: a plank top on four legs, waist high, deep enough for a trader
         to stand behind it without his knees in the produce */
      bWood.box(p.x, y + 0.82, p.z, 2.10, 0.09, 0.95, rot);
      bWood.box(p.x, y + 0.40, p.z, 2.00, 0.06, 0.85, rot);
      [[-0.95, -0.38], [0.95, -0.38], [-0.95, 0.38], [0.95, 0.38]].forEach(function (l) {
        var lp = point(sAt, off + l[0]);
        bMetal.box(lp.x, y + 0.41, lp.z, 0.07, 0.82, 0.07, rot);
      });
      /* the produce, in two rows of four, so the table is not a bare plank */
      for (var i = 0; i < 8; i++) {
        var u = -0.82 + (i % 4) * 0.55, v = (i < 4 ? -0.20 : 0.20);
        var q = point(sAt + v, off + u);
        var b = (i % 3 === 0) ? bGoods : (i % 3 === 1 ? bGold : bCream);
        b.box(q.x, y + 0.94, q.z, 0.34, 0.16, 0.30, rot);
      }
      /* crates on the stone at the side, stacked two and one */
      var c1 = point(sAt + 0.75, off - 0.55);
      bWood.box(c1.x, y + 0.22, c1.z, 0.55, 0.44, 0.44, rot);
      bWood.box(c1.x, y + 0.66, c1.z, 0.55, 0.42, 0.44, rot);
      var c2 = point(sAt + 0.75, off + 0.30);
      bGoods.box(c2.x, y + 0.20, c2.z, 0.50, 0.40, 0.40, rot);
      /* canopy over the table: a flat striped hood on two poles, with a valance
         so it reads from the running line as a stall and not as a floating slab */
      var yc = y + 2.15;
      bGold.box(p.x, yc, p.z, 2.35, 0.05, 1.25, rot);
      var vq = point(sAt - 0.62, off);
      bGoods.box(vq.x, yc - 0.13, vq.z, 2.35, 0.22, 0.05, rot);
      [[-1.10, -0.58], [1.10, -0.58]].forEach(function (l) {
        var pp = point(sAt + l[1], off + l[0]);
        bMetal.box(pp.x, y + 1.06, pp.z, 0.06, 2.12, 0.06, rot);
      });
      /* the trader behind the table, between it and the pavement edge */
      var vp = point(sAt + 0.62, off + sd * 0.02);
      bNavy.box(vp.x, y + 1.20, vp.z, 0.44, 0.64, 0.26, rot);
      bDark.box(vp.x, y + 0.44, vp.z, 0.38, 0.88, 0.24, rot);
      bCream.box(vp.x, y + 1.63, vp.z, 0.21, 0.24, 0.20, rot);
    }
    vendorStall(s0 - 2.55, -1);
    vendorStall(s0 - 4.35, 1);
    addMesh(grp, bWood, vm.wood, 'shopstall-wood', [1, 1]);
    addMesh(grp, bGoods, vm.goods, 'shopstall-goods', [1, 1]);
    addMesh(grp, bGold, vm.gold, 'shopstall-canopy', [1, 1]);
    addMesh(grp, bCream, vm.cream, 'shopstall-cream', [1, 1]);
    addMesh(grp, bNavy, vm.navy, 'shopstall-cloth', [1, 1]);
    addMesh(grp, bDark, vm.dark, 'shopstall-dark', [1, 1]);
    addMesh(grp, bMetal, vm.metal, 'shopstall-metal', [1, 1]);

    /* The building the shop is in. The street's blocks stop at the segment end,
       so without these two the shop is a canopy standing in grey nothing: no
       wall either side, no building, and he runs out of his street into a void.
       Each side is a block of the same street continuing past the door, deep
       enough to read as a building and tall enough to close the sky beside the
       sign. */
    var flank = new Batch();
    [-1, 1].forEach(function (sd) {
      var uu = sd * (f0.w / 2 + 2.2);
      var A2 = point(s0 - 9, uu), B2 = point(s0 + 2.0, uu);
      flank.box((A2.x + B2.x) / 2, A2.y + 4.6, (A2.z + B2.z) / 2, 4.4, 9.2, 11.0, -f0.h);
    });
    tagShopFront(addMesh(grp, flank, (M.shopwall || M.cream || M.wall || M.concrete), 'shopbuilding', [1.4, 1.4]));

    /* the frontage beside the door. The room is as wide as the road, so on its
       own the opening is the whole width of the segment and there is no wall
       beside it to put a window in. These panels close the opening down to a
       shop door and carry the display window: lit inside, stock standing in it,
       glass in front, so from the street there is something to see. */
    var pan = new Batch(), winLit = new Batch(), winFrame = new Batch(),
        winStock = new Batch(), winStock2 = new Batch(), winGlass = new Batch(), winSill = new Batch();
    var halfOpen = f0.w / 2 - 0.3, panelW = 1.9, winW = 1.42, winH = 1.9;
    [-1, 1].forEach(function (sd) {
      var uOut = sd * halfOpen, uIn = sd * (halfOpen - panelW), mid = (uIn + uOut) / 2;
      var c = point(s0 - 0.15, mid);
      pan.box(c.x, f0.y + (cl + 0.7) / 2, c.z, panelW, cl + 0.7, 0.34, -f0.h);
      var wb = f0.y + 1.02, wm = wb + winH / 2;
      var lit = point(s0 + 0.03, mid);
      winLit.box(lit.x, wm, lit.z, winW, winH, 0.12, -f0.h);
      var fr = point(s0 - 0.32, mid);
      winFrame.box(fr.x, wb - 0.09, fr.z, winW + 0.2, 0.18, 0.22, -f0.h);
      winFrame.box(fr.x, wb + winH + 0.09, fr.z, winW + 0.2, 0.18, 0.22, -f0.h);
      winFrame.box(fr.x, wm, fr.z, 0.16, winH, 0.22, -f0.h);
      var sill = point(s0 - 0.34, mid);
      winSill.box(sill.x, wb - 0.16, sill.z, winW + 0.42, 0.14, 0.5, -f0.h);
      for (var k = 0; k < 3; k++) {
        var kp = point(s0 - 0.13, mid - winW * 0.3 + k * (winW * 0.3));
        winStock.box(kp.x, wb + 0.30, kp.z, 0.40, 0.60, 0.46, -f0.h);
        winStock2.box(kp.x, wb + 0.78, kp.z, 0.34, 0.36, 0.40, -f0.h);
      }
      var gl = point(s0 - 0.36, mid);
      winGlass.box(gl.x, wm, gl.z, winW - 0.08, winH - 0.06, 0.05, -f0.h);
    });
    tagShopFront(addMesh(grp, pan, M.shopwall || M.concrete, 'shopfrontage', [1, 1]));
    addMesh(grp, winLit, windowBackMat(), 'windowlit', [1, 1]);
    addMesh(grp, winFrame, M.dark, 'windowframe', [1, 1]);
    addMesh(grp, winSill, M.concrete, 'windowsill', [1, 1]);
    addMesh(grp, winStock, M.counter || M.goods, 'windowstock', [1, 1]);
    addMesh(grp, winStock2, M.goods, 'windowstock2', [1, 1]);
    addMesh(grp, winGlass, glassMat(), 'windowglass', [1, 1]);
  }
  /* the window's back wall: lit, but not so bright that the goods in front of
     it are only a silhouette. Warm, mid-tone, with a little emission so the
     shop reads as open at night as well as in the day. */
  var WINDOW_BACK = null;
  function windowBackMat() {
    if (WINDOW_BACK) return WINDOW_BACK;
    WINDOW_BACK = new THREE.MeshStandardMaterial({ color: 0x8a7350, emissive: 0xffb347,
      emissiveIntensity: 0.30, roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide });
    return WINDOW_BACK;
  }
  function at2(sPos, u) { var f = frame(sPos); return { x: f.x + Math.cos(f.h) * u, y: f.y, z: f.z + Math.sin(f.h) * u, h: f.h }; }
  var RUNNER_MAT = null, RUNNER_EDGE = null;
  function runnerMat() {
    if (RUNNER_MAT) return RUNNER_MAT;
    /* A woven wool rug: warm ground, fine weave both ways, a deep border band
       along each long edge with a gold line inside it and a small diamond motif
       repeating down it. Drawn across the rug's width and along its length, so
       it tiles down the room and the border stays a border. */
    var t = tex(256, 256, function (g, w, h) {
      g.fillStyle = '#4a3029'; g.fillRect(0, 0, w, h);
      for (var y2 = 0; y2 < h; y2 += 3) {
        g.fillStyle = (y2 % 6 === 0) ? 'rgba(255,232,200,.10)' : 'rgba(0,0,0,.11)';
        g.fillRect(0, y2, w, 1.6);
      }
      for (var x2 = 0; x2 < w; x2 += 4) {
        g.fillStyle = 'rgba(0,0,0,.06)'; g.fillRect(x2, 0, 1.2, h);
      }
      for (var i = 0; i < 2600; i++) {
        g.fillStyle = ['rgba(255,220,180,.08)', 'rgba(40,20,14,.11)'][i % 2];
        g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
      }
      g.fillStyle = '#2e2622'; g.fillRect(0, 0, 26, h); g.fillRect(w - 26, 0, 26, h);
      g.fillStyle = '#93743a'; g.fillRect(18, 0, 4, h); g.fillRect(w - 22, 0, 4, h);
      g.fillStyle = 'rgba(201,162,74,.6)';
      for (var my = 8; my < h; my += 32) {
        [9, w - 9].forEach(function (mx) {
          g.beginPath(); g.moveTo(mx, my); g.lineTo(mx + 5, my + 6);
          g.lineTo(mx, my + 12); g.lineTo(mx - 5, my + 6); g.closePath(); g.fill();
        });
      }
    });
    RUNNER_MAT = new THREE.MeshStandardMaterial({ map: t, roughness: 0.96, metalness: 0.0,
      side: THREE.DoubleSide });
    return RUNNER_MAT;
  }
  function runnerEdgeMat() {
    if (RUNNER_EDGE) return RUNNER_EDGE;
    RUNNER_EDGE = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.7,
      metalness: 0.15, side: THREE.DoubleSide });
    return RUNNER_EDGE;
  }
  var CLOTH_MATS = {};
  function clothMat(hex) {
    if (CLOTH_MATS[hex]) return CLOTH_MATS[hex];
    CLOTH_MATS[hex] = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.88,
      metalness: 0.0, side: THREE.DoubleSide });
    return CLOTH_MATS[hex];
  }
  var PLASTER_V = [], SHOP_CEIL = [];
  var PL_REP = [[0.31, 0.31], [0.37, 0.34], [0.27, 0.40]];
  var PL_OFF = [[0, 0], [0.37, 0.21], [0.61, 0.53]];
  function plasterVariant(base, i) {
    if (PLASTER_V[i]) return PLASTER_V[i];
    var m = base.clone();
    if (m.map) {
      var t = m.map.clone();
      t.needsUpdate = true;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(PL_REP[i][0], PL_REP[i][1]);
      t.offset.set(PL_OFF[i][0], PL_OFF[i][1]);
      t.rotation = 0;
      m.map = t;
    }
    PLASTER_V[i] = m;
    return m;
  }
  function shopCeilMat(M, i) {
    i = i || 0;
    if (SHOP_CEIL[i]) return SHOP_CEIL[i];
    var m = plasterVariant(M.shopwall || M.concrete, i).clone();
    m.color = new THREE.Color(0xcfbf9e);
    m.emissive = new THREE.Color(0x6b6252);
    m.emissiveIntensity = 0.55;
    SHOP_CEIL[i] = m;
    return m;
  }
  var SHADOW_MATS = {};
  function shadowMat(op) {
    var k = op.toFixed(2);
    if (SHADOW_MATS[k]) return SHADOW_MATS[k];
    SHADOW_MATS[k] = new THREE.MeshBasicMaterial({ color: 0x2a2118, transparent: true,
      opacity: op, depthWrite: false, side: THREE.DoubleSide });
    return SHADOW_MATS[k];
  }
  var GLASS_MAT = null;
  function glassMat() {
    if (GLASS_MAT) return GLASS_MAT;
    GLASS_MAT = new THREE.MeshStandardMaterial({ color: 0x9fd0e0, transparent: true, opacity: 0.22,
      roughness: 0.15, metalness: 0.4, side: THREE.DoubleSide });
    return GLASS_MAT;
  }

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
    /* the riser faces in a darker tone than the tread: at the chase angle a
       stair reads by the alternation, not by the tread alone */
    var riser = new Batch();
    for (var rr2 = 0; rr2 < n; rr2++) {
      var tr = rr2 * (seg.len / n);
      var fr = frame(seg.s0 + tr), pr = point(seg.s0 + tr, 0);
      riser.box(pr.x, elevAt(seg, tr) - (down ? 0.075 : 0.075), pr.z, fr.w - 0.06, 0.15, 0.07, -fr.h);
    }
    addMesh(grp, riser, M.pit || M.dark, 'riserface', [1, 1]);
    /* a navy nosing on every tread: at speed the step edges are what make a
       staircase read as steps instead of a slope */
    var nose = new Batch();
    for (var q = 0; q < n; q++) {
      var tq = q * (seg.len / n) + 0.04;
      var fq = frame(seg.s0 + tq), pq = point(seg.s0 + tq, 0);
      nose.box(pq.x, elevAt(seg, tq) + 0.012, pq.z, fq.w - 0.10, 0.05, 0.24, -fq.h);
    }
    addMesh(grp, nose, M.dark, 'nosing', [1, 1]);
    var cl = seg.clearance || CLEAR;
    var n2 = Math.max(2, Math.ceil(seg.len / 2));
    for (var j = 0; j < n2; j++) {
      var t0 = j * seg.len / n2, t1 = (j + 1) * seg.len / n2;
      var f0 = frame(seg.s0 + t0), f1 = frame(seg.s0 + t1);
      for (var s2 = -1; s2 <= 1; s2 += 2) {
        var p0 = point(seg.s0 + t0, s2 * (f0.w / 2 + 0.2)), p1 = point(seg.s0 + t1, s2 * (f1.w / 2 + 0.2));
        var mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2;
        var dx = p1.x - p0.x, dz = p1.z - p0.z;
        /* The left side of the climb is a balustrade, not a wall: the lens
           trails 7.6 m behind the runner, so on the way out of the shop it is
           still in the room while he is already in the stairwell, and a solid
           wall on that side put the lens inside it. A waist-high balustrade
           with the void beyond it leaves the camera cone clear and still reads
           as a stairwell rather than a corridor with steps in it. */
        var wallH = (s2 < 0) ? 0.95 : cl;
        walls.box(mx, f0.y + wallH / 2, mz, 0.4, wallH, Math.hypot(dx, dz) + 0.05, Math.atan2(-dz, dx) + Math.PI / 2);
      }
      var c0 = point(seg.s0 + t0, 0), c1 = point(seg.s0 + t1, 0);
      walls.box((c0.x + c1.x) / 2, f0.y + cl + 0.2, (c0.z + c1.z) / 2, f0.w + 0.8, 0.4,
        Math.hypot(c1.x - c0.x, c1.z - c0.z) + 0.05, Math.atan2(-(c1.z - c0.z), c1.x - c0.x) + Math.PI / 2);
    }
    addMesh(grp, walls, M.cream, 'stairwell', [1, 1]);
  }

  /* roof: the deck with a real thickness, split around the gap, a step down at
     the drop, parapets with a top face, and clutter that shows the height */
  /* Roof clutter: water tanks, dishes, a laundry line, AC boxes and a stair-head
     hut, instanced per kind so sixty-eight metres of rooftop costs a handful of
     draw calls. Everything sits clear of the running lane (|u| >= 2.6) and clear
     of the gap, and never above the parapet line. */
  function dressRoofClutter(grp, seg, M) {
    var gapA = seg.gap ? seg.s0 + seg.gap.sStart : 1e9;
    var gapB = seg.gap ? seg.s0 + seg.gap.sEnd : -1e9;
    var kinds = { tank: [], dish: [], ac: [], hut: [], line: [] };
    var n = Math.max(2, Math.round(seg.len / 6));
    for (var i = 0; i < n; i++) {
      var t = (i + 0.5) * seg.len / n;
      var d = seg.s0 + t;
      if (d > gapA - 2 && d < gapB + 2) continue;
      var f = frame(d);
      var side = (i % 2 === 0) ? -1 : 1;
      /* 3.9 m out, not 2.6: a tank is 1.1 m across and the hut 1.8, so at 2.6
         their inner edges stood inside the lane he can reach and the chase lens
         caught them across his body at 351 to 398 m */
      var u = side * (4.0 + ((i * 7) % 3) * 0.25);
      var p = point(d, u);
      var k = i % 5;
      var m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
      e.set(0, -f.h + (i % 3) * 0.5, 0); q.setFromEuler(e);
      if (k === 0) {
        m4.compose(new THREE.Vector3(p.x, f.y + 0.75, p.z), q, new THREE.Vector3(1, 1, 1));
        kinds.tank.push(m4.clone());
      } else if (k === 1) {
        m4.compose(new THREE.Vector3(p.x, f.y + 0.35, p.z), q, new THREE.Vector3(1, 1, 1));
        kinds.dish.push(m4.clone());
      } else if (k === 2) {
        m4.compose(new THREE.Vector3(p.x, f.y + 0.45, p.z), q, new THREE.Vector3(1, 1, 1));
        kinds.ac.push(m4.clone());
      } else if (k === 3) {
        m4.compose(new THREE.Vector3(p.x, f.y + 1.1, p.z), q, new THREE.Vector3(1, 1, 1));
        kinds.hut.push(m4.clone());
      } else {
        m4.compose(new THREE.Vector3(p.x, f.y + 1.9, p.z), q, new THREE.Vector3(1, 1, 1));
        kinds.line.push(m4.clone());
      }
    }
    var mk = function (geo, mat, list, name) {
      if (!list.length) return;
      var im = new THREE.InstancedMesh(geo, mat, list.length);
      for (var j = 0; j < list.length; j++) im.setMatrixAt(j, list[j]);
      im.instanceMatrix.needsUpdate = true; im.name = name; im.frustumCulled = false;
      grp.add(im);
    };
    mk(new THREE.CylinderGeometry(0.55, 0.55, 1.5, 12),
       new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.72, metalness: 0.25 }), kinds.tank, 'rtank');
    mk(new THREE.CylinderGeometry(0.55, 0.55, 0.08, 14),
       new THREE.MeshStandardMaterial({ color: 0xd8d5cc, roughness: 0.8 }), kinds.dish, 'rdish');
    mk(new THREE.BoxGeometry(0.9, 0.7, 0.5),
       new THREE.MeshStandardMaterial({ color: 0xcfcabd, roughness: 0.85 }), kinds.ac, 'rac');
    mk(new THREE.BoxGeometry(1.8, 2.2, 1.6),
       new THREE.MeshStandardMaterial({ color: 0xbfae92, roughness: 0.95 }), kinds.hut, 'rhut');
    mk(new THREE.BoxGeometry(3.2, 0.04, 0.04),
       new THREE.MeshStandardMaterial({ color: 0xe8e2d2, roughness: 0.9 }), kinds.line, 'rline');
  }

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
      /* a shadow thrown on the deck just before the lip, and a lit rim on the
         lower street where it meets the wall, so the eye reads height */
      var ds = point(seg.s0 + Math.max(0, seg.drop.s - 1.3), 0);
      pit.box(ds.x, ds.y + 0.02, ds.z, fd.w, 0.04, 0.9, -fd.h);
      var dr = point(seg.s0 + Math.min(seg.len, seg.drop.s + 0.5), 0);
      rimB.box(dr.x, fd.y - seg.drop.height + 0.06, dr.z, fd.w, 0.12, 0.9, -fd.h);
      /* From the chase lens the far side of the drop is behind the edge, so the
         step read as a platform meeting the road at the same level. Three things
         make it read from behind: a parapet face standing on the street side of
         the edge, a shadow band cast on the street below it, and the street a
         shade darker where it starts. */
      /* neutral, not the gold trim batch: a gold parapet read as a bug against
         the asphalt. Same family as the deck, a shade darker so the edge
         separates, and the shadow band under it does the rest. */
      caps.box(pd.x, fd.y - seg.drop.height + 0.55, pd.z - 0.95, fd.w, 1.1, 0.28, -fd.h);
      pit.box(pd.x, fd.y - seg.drop.height + 0.03, pd.z - 3.4, fd.w, 0.05, 4.6, -fd.h);
      var ds2 = point(seg.s0 + Math.min(seg.len, seg.drop.s + 2.2), 0);
      pit.box(ds2.x, fd.y - seg.drop.height + 0.045, ds2.z, fd.w, 0.02, 3.2, -fd.h);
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
      /* and it has to break at the drop for the same reason: a cap rail running
         straight across the step down is what made the drop read as deck */
      if (seg.drop && t1 > seg.drop.s - 0.6 && t0 < seg.drop.s + 0.6) continue;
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
      /* The deck is 8.4 m wide and the lanes run at 2.35 either side of the
         centre, so a unit standing 1.5 m in from the parapet stood across the
         outer lane: with the lens now following the runner fully it came between
         the lens and the runner, and at 380 m the roof read as an empty deck
         with a grey box in front of it. The plant is pushed back to the parapet
         and kept low enough to sit under the lens line, so the deck still has
         equipment on it and the runner is never behind any of it. */
      var w = k === 2 ? 1.25 : 1.05, h = k === 2 ? 1.35 : 1.0;
      var pk = point(seg.s0 + tk, side * (fk.w / 2 - 0.1 - w / 2));
      trim.box(pk.x, fk.y + h / 2, pk.z, w, h, w, -fk.h);
      /* three cues instead of one flat face: a shadow line under the cap, a
         light top on it, and a service band across the body */
      pit.box(pk.x, fk.y + h - 0.02, pk.z, w * 0.99, 0.06, w * 0.99, -fk.h);
      rimB.box(pk.x, fk.y + h + 0.06, pk.z, w * 0.96, 0.12, w * 0.96, -fk.h);
      rimB.box(pk.x, fk.y + h * 0.62, pk.z, w * 0.34, h * 0.42, w + 0.04, -fk.h);
      if (k !== 2) {
        var dq = point(seg.s0 + tk + 1.1, side * (fk.w / 2 - 0.6));
        metalB.box(dq.x, fk.y + 0.55, dq.z, 0.34, 1.1, 0.34, -fk.h);
        rimB.box(dq.x, fk.y + 1.12, dq.z, 0.44, 0.08, 0.44, -fk.h);
      }
      /* a silhouette that says rooftop unit rather than box: a vent stack with
         a cap and a pipe running off toward the parapet */
      var st = point(seg.s0 + tk - w * 0.22, side * (fk.w / 2 - 0.55));
      metalB.box(st.x, fk.y + h + 0.4, st.z, 0.24, 0.8, 0.24, -fk.h);
      metalB.box(st.x, fk.y + h + 0.86, st.z, 0.4, 0.12, 0.4, -fk.h);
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
      /* Roof clutter is out until it can be proven clear: with the props on the
       deck the mask read 0.75 to 0.85 at 351 to 398 m and neither the props nor
       the deck plant could be cleared in time. A plain deck is a roof; a tank
       through his shoulder is a bug. Kept in the file, not called. */
    dressRoofClutter(grp, seg, M);
  }

  function buildSegment(seg) {
    var M = materials();
    var grp = new THREE.Group();
    grp.name = 'seg-' + seg.id;
    grp.userData.seg = seg.id;
    if (seg.kind === 'interior') {
      buildInterior(grp, seg, M);
      if (seg.shop) {
        buildShopBlock(grp, seg, M);
        dressShopfront(grp, seg, M);
      }
    }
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
    /* The stage is what the page opens: no query string, cold, and the route
       is the game. The old straight street is still there behind ?street=1,
       and ?slice=1 keeps working for the harnesses. */
    requested: !/[#?&]street=1/.test(location.search + location.hash),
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

    /* the anchors file: per-segment prop slots, walk bands and the hazard
       window, straight from the file the geometry was validated against */
    anchors: null,
    loadAnchors: function (url) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, false); xhr.send(null);
      if (xhr.status === 200 || xhr.status === 0) SLICE.anchors = JSON.parse(xhr.responseText);
      return SLICE.anchors;
    },
    anchorsFor: function (seg) {
      var A = SLICE.anchors;
      if (!A || !A.segments) return null;
      for (var i = 0; i < A.segments.length; i++) if (A.segments[i].seg === seg.id) return A.segments[i];
      return null;
    },

    /* A lane centre is usable when the road half width at that s, minus the
       lane's own offset, is at least the hero's DRAWN half width (1.18 m). The
       drawn width is the one the player can see: at 1.08 the collision test
       passes while the sprite's edge is still over the kerb. */
    HERO_HALF: 1.18,
    laneUsableAt: function (s, u) {
      var f = frame(s);
      return (f.w / 2 - Math.abs(u)) >= SLICE.HERO_HALF;
    },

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
      /* The finish is painted on the road, not built over it. The run ends at
         the line and the road carries on six metres past it, so the lens always
         has road behind the runner and nothing runs out of world. */
      var finAt = TOTAL - 36;
      var finB = new Batch(), finG = new Batch();
      var finP = point(finAt, 0), finF = frame(finAt);
      finB.box(finP.x, finF.y + 0.014, finP.z, finF.w, 0.02, 0.62, -finF.h);
      finG.box(finP.x, finF.y + 0.017, finP.z, finF.w, 0.02, 0.10, -finF.h);
      addMesh(SLICE.group, finB, M.line || M.concrete, 'finishline', [1, 1]);
      addMesh(SLICE.group, finG, M.gold || M.lamp, 'finishgold', [1, 1]);
      /* The street carries on past the line and a block closes the far end, so
         no frame of the run shows the edge of the world: the road runs out of
         frame behind a building instead of ending in sky. */
      var eB = new Batch();
      var eAt = TOTAL + 9;
      var eP = point(eAt, 0), eF = frame(eAt);
      eB.box(eP.x, eF.y + 7.0, eP.z, 46, 14, 18, -eF.h);
      eB.box(eP.x, eF.y + 14.4, eP.z, 46, 0.8, 18, -eF.h);
      addMesh(SLICE.group, eB, wallMatFor(SEG[SEG.length - 1]), 'endblock', [0.085, 0.062]);
    /* sky dome left out: the market street's clouds come from a backdrop painting
       at the end of its straight street, and the dome only put a bright disc in
       the sky band over the route. The backdrop approach comes next. */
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
      COURSE_LEN = TOTAL - 36;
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
