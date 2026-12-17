# PATH-CONTRACT — what Omar's team delivers, what the engine consumes

Status: v1, 17 Dec 2026. Written against the engine as it stands on
`stage1-redesign` @ `ce26a2d`. Nothing in this document requires the existing
street to change: a straight street is the degenerate case (see §8).

Units: **metres**, 1 engine unit = 1 m. Y up. Right-handed. Heading 0 = forward
along **-Z**; forward = `(sin h, 0, -cos h)`, right = `(cos h, 0, sin h)`.
Positive heading turns right.

---

## 1. What arrives, as files

```
path/path.json            the segment table (§2), contiguous, ordered by arc length
path/profiles.json        named cross-section profiles (§5)
path/anchors.json         per-segment prop/hazard anchors (§6)
segments/<segId>.glb      one mesh per segment, built in that segment's own frame (§4)
segments/<segId>.report.json  verts, tris, draw calls by material, texture list
```

One folder, no loose files, no zip of zips. `path.json` is the only source of
truth for where the path is; the meshes are checked against it, never the
reverse.

A complete, passing set of all four files ships with this contract in
`path/example/` (§9 is that path). Copy its shape and change the numbers.

## 2. Segment schema, field by field

```json
{
  "id": "s03",
  "kind": "street",              // street | lane | interior | stair | roof
  "type": "straight",            // straight | arc
  "len": 96.0,                   // arc length along the centreline, >= 4 m
  "start": { "x": 0.0, "y": 0.0, "z": -160.0 },   // centreline, road surface
  "end":   { "x": 0.0, "y": 0.0, "z": -256.0 },   // must match the computed end
  "dirIn": 1.5708,               // heading at entry, radians
  "dirOut": 1.5708,              // heading at exit, radians
  "r": 0.0,                      // arc radius, straight = 0
  "arcDir": 0,                   // +1 right, -1 left, 0 straight
  "wIn": 14.0,                   // road width, kerb face to kerb face
  "wOut": 9.0,                   // interpolated linearly over the segment
  "yIn": 0.0,                    // road surface elevation at entry
  "yOut": 0.0,                   // linear slope over the segment
  "surface": "asphalt-A",        // key in profiles.json
  "pavement": {                  // "none" for interior / roof
    "left":  { "wIn": 2.85, "wOut": 2.85, "h": 0.15, "profile": "pav-A" },
    "right": { "wIn": 2.85, "wOut": 2.85, "h": 0.15, "profile": "pav-A" }
  },
  "clearance": 0.0,              // minimum clear height above the road surface
  "enclosed": false,             // true = walls + ceiling: crowd off, camera inside
  "gap": null,                   // roof only: { "sStart": 40.0, "sEnd": 44.5 }
  "stairs": null                 // stair only: { "riser": 0.18, "tread": 0.72 }
}
```

Rules the table itself must satisfy:

- `start` of the first segment is the stage origin. Every later `start` equals
  the previous `end` exactly (§3).
- `len` is arc length, not chord. For an arc, `len = r * |dirOut - dirIn|`, and
  `arcDir` must match the sign of `dirOut - dirIn`.
- `end` is supplied **and** checked: the engine recomputes the end by integrating
  the heading and rejects a mismatch over 1 mm. This catches a radius or heading
  that was typed wrong.
- `wIn`/`wOut` ≥ **6.4** (see §7). `yIn`/`yOut` are the road surface, not the
  pavement top; the pavement sits at `+h` above it.
- `kind` is a declaration of content rules only. It never changes how the engine
  samples the path.

## 3. How two segments meet, with no seam

All eight hold at every joint, or the table is rejected:

| # | rule | tolerance |
| --- | --- | --- |
| 1 | `end(i)` == `start(i+1)` | 1 mm |
| 2 | `dirOut(i)` == `dirIn(i+1)` | 0.5° |
| 3 | `wOut(i)` == `wIn(i+1)` | 1 mm |
| 4 | `yOut(i)` == `yIn(i+1)` | 1 mm |
| 5 | `surface` and both pavement `profile` keys match | exact |
| 6 | end cross-section of mesh *i* == sampled cross-section at its exit frame | 0.02 m lateral, 0.005 m vertical |
| 7 | segments do not overlap; the table is monotone in arc length | exact |
| 8 | no kink. A real corner is an `arc` with `r >= 6` | 2° between tangents |

A material change at a joint (asphalt to interior floor, pavement to stair) is
allowed only inside a `transition` band: the segment that starts at the joint
declares `surface` as a blend and delivers its first 1.5 m as the blend. There
is no other kind of joint.

The engine samples the path itself at 0.5 m for the camera and 1 m for
placement, and never reads the mesh for collision. So rule 6 is what keeps the
picture and the mechanics on the same line.

## 4. Per-segment geometry rules

- One GLB per segment, built in **that segment's local frame**: origin at the
  segment's `start` point on the road surface, +X right of `dirIn`, +Y up, -Z
  along `dirIn`. Identity transform inside the file. The engine applies exactly
  one transform per segment, derived from the table.
- Curvature and elevation are baked into the mesh from the segment's own
  `r`, `arcDir`, `wIn/wOut`, `yIn/yOut`. A curved segment is built curved.
- Cross-section must come from the named profile in `profiles.json` at 1 m arc
  length steps, so width and elevation interpolate the same way the engine
  samples them.
- Anchors, scale and units: metres, no baked scale, no mirrored transforms.
- No geometry below the road surface except inside a declared `gap` or a
  declared kerb/gutter channel.
- Anything the player can reach must be solid geometry with volume: walls have
  thickness (≥ 0.15 m), doorways have jambs and a reveal (≥ 0.25 m), stair
  treads have a riser face, roof parapets have a top face and an inner face.
  Flat cards are accepted only above 6 m and beyond 25 m from the centreline.
- No baked lighting, no vertex-baked AO. Materials: `MeshStandardMaterial`
  equivalents, one material per surface type per segment, unique names.

## 5. Surfaces and pavements

`profiles.json` holds the named cross-sections, once, so the same road reads the
same in every segment:

```json
{
  "asphalt-A": { "kind": "surface", "texture": "asphalt.webp", "repeat": 0.25,
                 "roughness": 0.92, "tint": "#ffffff" },
  "pav-A":     { "kind": "pavement", "texture": "pavement.webp", "repeat": 0.4,
                 "kerb": { "h": 0.15, "face": "kerbstone.webp", "gutter": 0.34 } }
}
```

Pavement definition per side: width at entry and exit, height above the road
surface, profile key. `pavement: "none"` is legal for `interior` and `roof`; a
street segment without pavement is rejected.

## 6. What the engine needs to place props and hazards

`anchors.json`, one entry per segment:

```json
{ "seg": "s03", "anchors": [
  { "name": "shopfront-3", "kind": "facade", "s": 8.5,  "u": -7.40, "y": 0.15, "facing": "left" },
  { "name": "kerb-gap",    "kind": "access", "s": 12.0, "u": -4.80, "y": 0.00 },
  { "name": "parapet-l",   "kind": "edge",   "s": 0.0,  "u": -3.60, "y": 6.20 }
],
  "walkBand":   { "left": { "uMin": -7.40, "uMax": -4.90, "y": 0.15 },
                  "right": { "uMin": 4.90, "uMax": 7.40, "y": 0.15 } },
  "hazardWindow": [4.0, 92.0],
  "hazardLanes":  [ { "u": -2.35 }, { "u": 0 }, { "u": 2.35 } ]
}
```

- `s` = metres from the segment's `start`, `u` = lateral offset from the
  centreline (negative = left), `y` = height above the road surface.
- `hazardWindow` is the only band the spawner may put an obstacle in. It must
  exclude doorways, stair lips, gap edges (6 m either side) and the first 4 m.
- `walkBand` is where pedestrians and pavement props may stand, per side.
- `hazardLanes` is the runner's three lanes: fixed at **u = -2.35, 0, +2.35 in
  every segment**. Do not move them; the lane feel is signed off.

## 7. Engine-side requirements the geometry must respect

These are not negotiable, they come from the camera and the physics that are
already signed off:

- **Clearance**: the camera sits 5.4 m above the road surface, 7.6 m behind the
  runner and 16 m ahead of it. Any `enclosed` segment needs `clearance >= 6.6`
  (7.0 recommended), and its entry portal must be at least that tall for the
  first 8 m.
- **Minimum width 6.4 m.** The outer lanes sit at ±2.35 and the kerb face is at
  `w/2`; below 6.4 the runner's shoulder is over the kerb.
- **Slope**: `street`/`lane`/`roof` segments max 10° (0.18 rise per metre).
  `stair` segments declare `riser`/`tread`; max riser 0.18 m, max slope 25°.
  The visual steps must average to the segment slope: the runner's ground is the
  interpolated slope, so a lip above it is a visual trip.
- **Roof gap**: max 4.5 m clear. The jump covers about 7.4 m at the slowest
  speed (8.8 m/s), and the gap has to be jumpable without touching the arc.
- **Crowd**: `enclosed` segments spawn no crowd and no pavement props.

## 8. Straight street = degenerate case

The existing stage 1 maps onto the schema with no change in look:

```json
{ "id": "stage1", "kind": "street", "type": "straight", "len": 1180,
  "start": {"x":0,"y":0,"z":0}, "end": {"x":0,"y":0,"z":-1180},
  "dirIn": 0, "dirOut": 0, "r": 0, "arcDir": 0,
  "wIn": 9.6, "wOut": 9.6, "yIn": 0, "yOut": 0,
  "surface": "asphalt-A",
  "pavement": { "left":  {"wIn":2.85,"wOut":2.85,"h":0.15,"profile":"pav-A"},
                "right": {"wIn":2.85,"wOut":2.85,"h":0.15,"profile":"pav-A"} },
  "clearance": 0, "enclosed": false, "gap": null, "stairs": null }
```

That is today's road width (9.6), kerb height (0.15), pavement (2.85 to the
block face at 7.75), lanes (±2.35), lane lines (±1.6) and block rhythm (13.2).
The engine keeps a hardcoded fast path for this case, so nothing that exists
today can regress while the new path is being wired.

## 9. Worked example — the five-feature path Hany asked for

One continuous run, 571 m, about 60 s at stage-1 speed. This is the template;
the numbers are the engine's, the geometry is Omar's.

| id | kind | type | len | width in→out | y in→out | note |
| --- | --- | --- | --- | --- | --- | --- |
| s01 | street | straight | 150 | 14.0 → 14.0 | 0 → 0 | wide street, the current look |
| s02 | lane | arc | 40.84 | 14.0 → 9.0 | 0 → 0 | r 26, arcDir +1, turns right |
| s03 | lane | straight | 130 | 9.0 → 7.0 | 0 → 0 | narrower street, walls close |
| s04 | lane | straight | 40 | 7.0 → 13.0 | 0 → 0 | widens out again |
| s05 | interior | straight | 56 | 13.0 → 9.0 | 0 → 0 | shop/passage, narrows inside, clearance 7.2, enclosed |
| s06 | stair | straight | 8 | 9.0 → 9.0 | 0 → 2.0 | riser 0.18, tread 0.72 |
| s07 | stair | straight | 8 | 9.0 → 9.0 | 2.0 → 4.0 | |
| s08 | stair | straight | 8 | 9.0 → 10.0 | 4.0 → 6.0 | arrives at roof level |
| s09 | roof | straight | 130 | 10.0 → 10.0 | 6 → 6 | gap `{sStart:40, sEnd:44.5}` |

Every joint in that table satisfies §3 by construction: heading continuous
through the arc (0 → π/2), width and elevation carried across as the next
segment's entry value.

## 10. Acceptance: what the engine runs before anything is wired

1. `node tools/validate-path.js path/path.json path/anchors.json
   path/profiles.json` — every rule in §2, §3, §5, §6, §7. Errors block; the
   only warnings allowed are declared surface/pavement changes at a joint.
   `--self-test` proves the checker itself still bites.
2. Per segment: mesh bounding box against the sampled cross-section corners at
   entry and exit (§3 rule 6), plus the joint gap measured between neighbouring
   end cross-sections.
3. Rendered frames at 390 wide at every joint, from the chase camera, plus one
   inside each `interior`, one on the stair, one on the roof before the gap.
4. Draw calls per segment at 390×844 and the frame total against the 350 target.
5. Autopilot finishes the whole path; console clean; no visible pop at any
   joint; the runner's ground never departs from the segment slope by more than
   0.05 m.

Nothing is pushed to the trial branch until all five pass and main has the
frames.
