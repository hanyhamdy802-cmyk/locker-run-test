# PATH-CONTRACT — what Omar's team delivers, what the engine consumes

Status: v2, 17 Dec 2026. Written against the engine as it stands on
`stage1-redesign` @ `ce26a2d`. Nothing here requires the existing street to
change: a straight street is the degenerate case (§8).

Units: **metres**, 1 engine unit = 1 m. Y up. Right-handed. Heading 0 = forward
along **-Z**; forward = `(sin h, 0, -cos h)`, right = `(cos h, 0, sin h)`.
Positive heading turns right.

---

## 1. What arrives, as files

```
path/path.json            the segment table (§2), contiguous, ordered by arc length
path/profiles.json        surfaces, pavements and dress (§5)
path/anchors.json         per-segment prop/hazard anchors (§6)
segments/<segId>.glb      one mesh per segment, built in that segment's own frame (§4)
segments/<segId>.report.json  verts, tris, draw calls by material, texture list
```

One folder, no loose files, no zip of zips. `path.json` is the only source of
truth for where the path is; the meshes are checked against it, never the
reverse.

A complete, passing set of all four files ships with this contract in
`path/example/` (§10 is that path). Copy its shape and change the numbers.

**The route is joined segments — straights and arcs — not a spline.** Every
joint is a declared point with a declared heading, width and elevation, so a
seam can be checked against the table: position, heading, width and elevation
are compared at the joint and the mesh's end cross-section is measured against
the same frame (§3). A spline gives smooth curvature but no checkable seam: the
curvature is continuous, the *join* is not a value anyone can assert, and a mesh
built from a different sampling of the same spline lands a few centimetres off
with nothing to compare it to. Two segment types are enough for every shape in
§10, and an arc of a large radius is a gentle bend.

## 2. Segment schema, field by field

```json
{
  "id": "s03",
  "kind": "lane",                // street | lane | interior | stair | roof
  "type": "straight",            // straight | arc
  "len": 96.0,                   // arc length along the centreline, 4..200 m
  "start": { "x": 0.0, "y": 0.0, "z": -160.0 },   // centreline, road surface
  "end":   { "x": 0.0, "y": 0.0, "z": -256.0 },   // must match the computed end
  "dirIn": 1.5708,               // heading at entry, radians
  "dirOut": 1.5708,              // heading at exit, radians
  "r": 0.0,                      // arc radius, straight = 0
  "arcDir": 0,                   // +1 right, -1 left, 0 straight
  "wIn": 9.0,                    // road width, kerb face to kerb face
  "wOut": 9.0,                   // interpolated linearly over the segment
  "yIn": 0.0,                    // road surface elevation at entry
  "yOut": 0.0,                   // linear slope over the segment
  "surface": "asphalt-A",        // key in profiles.json
  "dress": "side-street",        // key in profiles.json: what this stretch looks like
  "pavement": {                  // "none" for interior / roof / stair
    "left":  { "wIn": 2.85, "wOut": 2.85, "h": 0.15, "profile": "pav-A" },
    "right": { "wIn": 2.85, "wOut": 2.85, "h": 0.15, "profile": "pav-A" }
  },
  "clearance": 0.0,              // minimum clear height above the road surface
  "enclosed": false,             // true = walls + ceiling: crowd off, camera inside
  "gap": null,                   // roof only: { "sStart": 40.0, "sEnd": 44.5 }
  "drop": null,                  // descent: { "s": 10.0, "height": 3.0 }
  "step": null,                  // threshold up: { "s": 1.5, "rise": 0.15 }
  "stairs": null                 // stair only: { "riser": 0.18, "tread": 0.72 }
}
```

Rules the table itself must satisfy:

- `start` of the first segment is the stage origin. Every later `start` equals
  the previous `end` exactly (§3).
- `len` is arc length, not chord, and is 4–200 m. A stretch longer than 200 m is
  split even if nothing about it changes.
- For an arc, `len = r * |dirOut - dirIn|`, and `arcDir` must match the sign of
  `dirOut - dirIn`.
- `end` is supplied **and** checked: the engine recomputes the end by integrating
  the heading and rejects a mismatch over 1 mm. This catches a radius or heading
  that was typed wrong.
- `wIn`/`wOut` ≥ **6.4** (see §7). `yIn`/`yOut` are the road surface, not the
  pavement top; the pavement sits at `+h` above it.
- `dress` is required on every segment. It is what keeps a place looking like
  itself when the street turns (§5).
- `kind` is a declaration of content rules only. It never changes how the engine
  samples the path.

## 3. How two segments meet, with no seam

All nine hold at every joint, or the table is rejected:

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
| 9 | `dress` may change only at a joint, and the new dress is blended in over the segment's first 15 m | exact |

A material change at a **flat joint** (asphalt to interior floor, pavement to
stair) is allowed only inside a `transition` band: the segment that starts at the
joint delivers its first 1.5 m as the blend. There is no other kind of flat joint.

A material change at a **declared step is not a flat joint and needs no blend at
all**: asphalt at road height to `s`, the riser face at `s`, floor at floor
height behind it, two materials, no fade. A riser is a hard edge by definition,
so a hard material change there is correct.

**Vertex alpha is not supported by this engine and never was.** Every surface
material is a plain `MeshStandardMaterial` with a map, roughness and metalness,
`vertexColors` false, `transparent` false and no four-component colour
attribute, so a fade delivered as vertex colour renders opaque and the fade is
silently dropped. If a cosmetic threshold strip is ever wanted, the only
supported route is texture-driven: its own profile key, `transparent: true`,
`depthWrite: false`, an alpha map across the strip's UVs, on a thin mesh at floor
height.

The engine samples the path itself at 0.5 m for the camera and 1 m for
placement, and never reads the mesh for collision. So rule 6 is what keeps the
picture and the mechanics on the same line.

**Cost, at the seam:** one segment is at most **12 static draw calls after
per-material merge** on a phone at 390×844. At most four segments are inside the
122 m the camera draws, so the path adds at most 48 calls to a frame that must
stay inside 350. A segment that cannot fit 12 calls is split by material or cut
back, never waved through.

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
- No geometry below the road surface except inside a declared `gap`, a declared
  `drop`, or a declared kerb/gutter channel.
- Anything the player can reach must be solid geometry with volume: walls have
  thickness (≥ 0.15 m), doorways have jambs and a reveal (≥ 0.25 m), stair
  treads have a riser face, roof parapets have a top face and an inner face.
  Flat cards are accepted only above 6 m and beyond 25 m from the centreline.
- No baked lighting, no vertex-baked AO. Materials: `MeshStandardMaterial`
  equivalents, one material per surface type per segment, unique names.

## 5. Surfaces, pavements and dress

`profiles.json` holds every named profile, once, so the same road and the same
place read the same through every segment: **surfaces** (`asphalt-A`), 
**pavements** (`pav-A`) and **dress**. Dress is the street's look — the eight
facade cards a block may wear, the prop set, the crowd density, the accent tint
and the pavement tint — so on a path that turns, the market still looks like the
market. It is the same vocabulary the engine already uses per scene
(`old-quarter`, `market`, `works`, `junction`, `cafe-kiosk`, `side-street`,
`flyover`, `station`, `laundry`, `night`, `locker-door`), plus whatever a new
kind needs (`interior-shop`, `stairwell`, `rooftops`).

```json
{
  "asphalt-A": { "kind": "surface", "texture": "asphalt.webp", "repeat": 0.25,
                 "roughness": 0.92, "tint": "#ffffff" },
  "pav-A":     { "kind": "pavement", "texture": "pavement.webp", "repeat": 0.4,
                 "kerb": { "h": 0.15, "face": "kerbstone.webp", "gutter": 0.34 } },
  "market":    { "kind": "dress", "name": "السوق", "tint": "#ffdcb4",
                 "props": "market", "crowd": 0.62, "facades": [7, 0, 2, 1],
                 "pavementTint": "#d8cdbd" }
}
```

Pavement definition per side: width at entry and exit, height above the road
surface, profile key. `pavement: "none"` is legal for `interior`, `stair` and
`roof`; a street segment without pavement is rejected.

**The kerb convention, settled 17 Dec, and it has bitten three implementations.**
`w` is the clear carriageway between the kerb faces, so **the kerb face is at
w/2**. The kerbstone is the first 0.15 m of the pavement zone, at pavement
height, and it is a **material change, not a geometry offset**: the pavement zone
runs from w/2 outward for its declared width, and its inner 0.15 m is drawn as
kerbstone. Nothing is drawn outside w/2 that is not pavement.

At w = 9.6 with a 2.85 m pavement, per side: kerb face 4.80, kerbstone 4.80 to
4.95, pavement zone to 7.65. At w = 10.5: kerb face 5.25, kerbstone 5.25 to
5.40, pavement zone to 8.10, and 8.10 is the building line.

Two figures that follow and must not be re-derived by subtraction:

- the **corridor half width is w/2 + pavement**, which is the building line; it
  is unchanged by this convention, because the pavement zone is measured from the
  kerb face, not from the back of the kerbstone;
- the **walk band is w(s)/2 + 0.1 to w(s)/2 + pavement**, so at w = 9.6 that is
  4.90 to 7.65, and at w = 7 it is 3.60 to 6.35.

This supersedes the earlier reading in which `w` was measured to the pavement's
inner edge with a 0.34 m kerb outside it. Two implementations already in front of
the owner read the kerb as inside the declared width (the live game's kerb at
4.72 inside a half width of 4.8, and the delivered mesh's kerbstone from 6.66 to
7.00 inside a half width of 7.00), so inside is the convention.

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

- **Clearance is measured above the segment's own surface, never as a world
  height.** The camera sits 5.4 m above the surface the runner is on, 7.6 m
  behind him and 16 m ahead. An `enclosed` segment needs `clearance >= 6.6`
  (7.0 is what stage 1 uses). The portal top, the ceiling and the wall tops are
  at **floor datum at the portal + clearance**: for a shop floor 0.15 m above
  the street that is y = 7.15, which is 7.15 m of clear air at the portal where
  the floor is still at 0 and exactly 7.0 m once he is over the threshold. A
  builder who reads `clearance` as a world height gets a camera clipping the
  ceiling; that is the one mistake this paragraph exists to prevent.
- **Minimum width 6.4 m.** The outer lanes sit at ±2.35 and the kerb face is at
  `w/2`; below 6.4 the runner's shoulder is over the kerb.
- **Slope**: `street`/`lane`/`roof` segments max 10° (0.18 rise per metre).
  `stair` segments declare `riser`/`tread`; max riser 0.18 m, max slope 25°.
  The visual steps must average to the segment slope: the runner's ground is the
  interpolated slope, so a lip above it is a visual trip.
- **Roof gap**: max 4.5 m clear. The jump covers about 7.4 m at the slowest
  speed (8.8 m/s), and the gap has to be jumpable without touching the arc.
- **Crowd**: `enclosed` segments spawn no crowd and no pavement props.
- **Shopfront returns**: where an enclosed interior meets a street with a wider
  road, the interior owns two panels in the plane of the joint, each spanning
  from the road edge at w/2 out to the street's building line at w/2 + pavement,
  0.15 m thick into the interior and rising to the interior's ceiling datum. At
  w = 10.5 that is 5.25 to 8.10. (The 0.15 m kerbstone is the inner part of that
  zone, not an extra 0.15 on top of it: subtracting it twice gives 7.95, which is
  wrong.) Without them there is a
  see-through gap either side of the opening at the threshold, and the validator
  will not catch it because the *road* width matches at the joint.
- **Raised entrance bay**: an interior at clearance 7.0 inside a street whose
  buildings are 6.0 m stands 1.0 m proud of the roofline either side of it. The
  bay is part of the interior's segment, not the street's.

### The way down — legal descents, and their limits

A route that climbs and never comes down is not the stage Hany asked for: he
wants the player back at street level, arriving somewhere else. Exactly four
descents are legal, and every one of them is expressed in the table:

| descent | how it is declared | limits |
| --- | --- | --- |
| descending stairs | `kind: "stair"` with `yIn > yOut` | riser ≤ 0.18 m, slope ≤ 25°, `stairs` must average to the segment slope; a flight is ≤ 8 m and two flights are separated by a landing of ≥ 2 m |
| stairwell inside a building | the same, inside `enclosed: true` segments | flights of ≤ 8 m, landings ≥ 2 m, the turn between flights is an `arc`; `clearance` ≥ 6.6 m throughout |
| ramp | an ordinary `street`/`lane` segment with a slope | slope ≤ 10° (the street limit); no other field needed |
| drop | `drop: { s, height }` on a `roof`, `lane` or `street` segment | one drop ≤ 3.5 m, declared inside the segment, and `yOut` must equal `yIn - height`; after a drop the landing segment is ≥ 8 m |
| threshold step up | `step: { s, rise }` on an `interior`, `lane` or `street` segment | rise ≤ 0.2 m, inside the first 2 m of the segment, `yOut = yIn + rise`. **It is a riser, not a ramp**: the mesh carries a vertical riser face at `s`, and the runner's ground steps by `rise` at `s` and nowhere else. Smoothing it across the segment turns a 0.15 m step into a 90 m invisible slope, which the player feels before he sees it |

Not legal: a vertical shaft (stair slope over 25°), a single drop over 3.5 m, two
drops inside one segment, or a descent that leaves the runner above the datum at
the finish. **The last segment must be `street` or `lane` and must end at
`y = 0` ± 0.05**, so he arrives back on the ground, in a different place, which
the final segment's `dress` names.

## 8. Straight street = degenerate case

The existing stage 1 maps onto the schema with no change in look:

```json
{ "id": "stage1", "kind": "street", "type": "straight", "len": 1180,
  "start": {"x":0,"y":0,"z":0}, "end": {"x":0,"y":0,"z":-1180},
  "dirIn": 0, "dirOut": 0, "r": 0, "arcDir": 0,
  "wIn": 9.6, "wOut": 9.6, "yIn": 0, "yOut": 0,
  "surface": "asphalt-A", "dress": "market",
  "pavement": { "left":  {"wIn":2.85,"wOut":2.85,"h":0.15,"profile":"pav-A"},
                "right": {"wIn":2.85,"wOut":2.85,"h":0.15,"profile":"pav-A"} },
  "clearance": 0, "enclosed": false, "gap": null, "drop": null, "stairs": null }
```

That is today's road width (9.6), kerb height (0.15), pavement (2.85 to the
block face at 7.75), lanes (±2.35), lane lines (±1.6) and block rhythm (13.2).
The engine keeps a hardcoded fast path for this case, so nothing that exists
today can regress while the new path is being wired.

## 9. Length and segment budget — what a stage is, not a slice

- **Target 3,200 m for the whole stage, one continuous run.** The signed-off
  speed curve runs 8.8 m/s at the start to 12.8 m/s at the finish, linear in
  distance, so time = 0.0937 × length: 3,200 m is 5:00. Today's 1,180 m is 1:50.
  The speed curve is not the lever for the five-minute cap, so length is.
- **Acceptable band 3,000–3,400 m** (4:45–5:15). **Floor 2,600 m** (4:10).
  Under 2,000 m it is a slice, not a stage, and it is rejected.
- **45–65 segments**, average about 60 m, each 4–200 m. A stage below 30
  segments is rejected; above 90 it is over-fragmented.
- **Feature cadence: never more than 180 m (about 18 s) without a change of
  place** — a `kind` change, or a turn of at least 20°. A stage therefore
  carries at least 18 features, and 570 m of geometry is roughly one fifth of
  what the stage needs.
- **Cost**: at most 4 segments sit inside the 122 m the camera draws, so at 12
  primitives each the path adds at most 48 draw calls, inside the 350 target.
  Length is an authoring budget, not a draw-call budget.

## 10. Worked example — every feature, and back down to the ground

663 m, about 1:02 at stage-1 speed. This is the **reference delivery**: one of
each thing Hany asked for, in the order he asked for them, plus the way down.
It is not a stage — §9 says how long the stage has to be. Each row names its
`dress`, which is how the look survives the turn.

| id | kind | type | len | width in→out | y in→out | dress | note |
| --- | --- | --- | --- | --- | --- | --- | --- |
| s01 | street | straight | 150 | 14.0 → 14.0 | 0 → 0 | old-quarter | wide street, the current look |
| s02 | lane | arc | 40.84 | 14.0 → 9.0 | 0 → 0 | junction | r 26, arcDir +1, turns right |
| s03 | lane | straight | 130 | 9.0 → 7.0 | 0 → 0 | side-street | narrower street, walls close |
| s04 | lane | straight | 40 | 7.0 → 13.0 | 0 → 0 | cafe-kiosk | widens out again |
| s05 | interior | straight | 56 | 13.0 → 9.0 | 0 → 0 | interior-shop | clearance 7.2, enclosed, narrows inside |
| s06 | stair | straight | 8 | 9.0 → 9.0 | 0 → 2.0 | stairwell | riser 0.18, tread 0.72 |
| s07 | stair | straight | 8 | 9.0 → 9.0 | 2.0 → 4.0 | stairwell | |
| s08 | stair | straight | 8 | 9.0 → 10.0 | 4.0 → 6.0 | stairwell | arrives at roof level |
| s09 | roof | straight | 130 | 10.0 → 10.0 | 6 → 6 | rooftops | gap `{sStart:40, sEnd:44.5}` |
| s10 | roof | straight | 20 | 10.0 → 10.0 | 6 → 3 | rooftops | drop `{s:10, height:3}` onto the next roof |
| s11 | stair | straight | 8 | 10.0 → 9.0 | 3 → 1 | stairwell | descending flight |
| s12 | stair | straight | 4 | 9.0 → 9.0 | 1 → 0 | stairwell | lands at the datum |
| s13 | street | straight | 60 | 13.0 → 13.0 | 0 → 0 | station | the other location he arrives in |

Every joint satisfies §3 by construction: heading continuous through the arc
(0 → π/2), width and elevation carried across as the next segment's entry value,
dress changes only at joints.

## 11. Named test: arc endpoints (any follower must reproduce these)

Three implementations got this wrong in one night, so it is a test with numbers
rather than a formula to interpret. `dir` is +1 right, -1 left; `a = (len/r)*dir`.

    p.x = p0.x + dir*r*(cos(h0) - cos(h0+a))
    p.z = p0.z + dir*r*(sin(h0) - sin(h0+a))
    h(t) = h0 + a

With r = 26, len = 20.4204 m (a 45 degree turn), starting at the origin:

| case | dir | entry heading | end x | end z | exit heading |
| --- | --- | --- | --- | --- | --- |
| right 45 | +1 | 0 | **7.6152** | **-18.3848** | 0.7854 |
| left 45 | -1 | 0 | **-7.6152** | **-18.3848** | -0.7854 |
| right 45 | +1 | 1.047198 (60 deg) | **19.7293** | **-2.5974** | 1.8326 |
| left 45 | -1 | 1.047198 (60 deg) | **12.1141** | **-15.7874** | 0.2618 |

`node tools/validate-path.js --arc-test` prints exactly this table.

The two traps this test exists to catch:

- the wrong form `x += sin(a)*r*dir`, `z -= (1-cos(a))*r` is **correct at entry
  heading 0 and 90 degrees**, which is where it was first tested. It returns
  (18.385, -7.615) for case 1: the same numbers with the axes swapped;
- a 90 degree turn cannot see the bug at all, because at 90 degrees `sin` and
  `1-cos` are equal. A 45 degree case, a left turn and a non-zero entry heading
  are each individually sufficient to expose it, so all four are kept.

## 12. Acceptance: what the engine runs before anything is wired

1. `node tools/validate-path.js path/path.json path/anchors.json
   path/profiles.json` — every rule in §2, §3, §5, §6, §7, §9. Errors block; the
   only warnings allowed are declared surface/pavement changes at a joint.
   `--self-test` proves the checker itself still bites.
   Then `node tools/check-anchors.js path/path.json path/anchors.json`: every
   anchor's footprint, `|u| - halfWidth` to `|u| + halfWidth`, must sit inside
   the zone at that anchor's own `s` — the pavement from `w(s)/2` to
   `w(s)/2 + pavement`, or the floor from 0 to `w(s)/2` inside. A fixed `u`
   carried over from a narrower street fails on the wide side of a taper, and a
   slot centred on a wider segment's pavement fails on the narrow one; both are
   reported with the overshoot in metres. `--self-test` seeds both, plus the
   same `u` legal at a taper's entry and illegal at its exit.
2. `node tools/check-segments.js path/path.json segments/` — a GLB per segment,
   no baked transform, road surface on local y=0, entry and exit cross-sections
   matching `wIn`/`wOut` within 0.02 m, length matching `len`, and the per-segment
   cost against the budget. The surface at each end is taken **from the geometry,
   not from the declared surface**: a segment that declares a step or a drop
   begins with an apron of the previous material, so the declared surface starts
   at the riser and the entry plane legitimately carries something else. That
   case is a note. The same material change with no step or drop declared is an
   error, an apron whose far edge does not land on the declared riser `s` is an
   error, and an exit seam that cannot be measured while the next segment's entry
   verifies is a joint failure, not a warning. `--self-test` seeds all four.
3. Rendered frames at 390 wide at every joint, from the chase camera, plus one
   inside each `interior`, one on the stair up, one on the stair down, one on the
   roof before the gap and one on the landing after the drop.
4. Draw calls per segment at 390×844 and the frame total against the 350 target.
5. Autopilot finishes the whole path; console clean; no visible pop at any
   joint; the runner's ground never departs from the segment slope by more than
   0.05 m.

Nothing is pushed to the trial branch until all five pass and main has the
frames.

## 13. Review notes — a suspected defect and the test that disproved it

17 Dec: a wedge of geometry at the inside of the 26 m turn in a 3D joint
preview looked like it projected into the roadway. It did not, and the record is
kept so nobody relitigates it.

- The test: at a turn, measure the minimum |x| of the geometry at mid-segment
  against the kerb line at that point. A wall or kerb extruded along the chord
  instead of the arc bulges into the road by `r*(1 - cos(theta/2))`, which at
  r = 26 is **1.98 m at a 45 degree turn and 7.6 m at 90 degrees** — on a 9 m
  road that blocks the lane outright.
- The measurement: bucketing the delivered vertices by angle around the turn
  centre, the radii were constant within each 10 degree bucket and tapered
  smoothly across the sweep (asphalt inner 19.40 to 21.60, outer 32.66 to 30.40;
  kerb 19.06 to 33.00 then 21.26 to 30.74; pavement 16.21 to 35.85 then 18.41 to
  33.59). A chord-built inner edge would have measured about 14.3 m at
  mid-segment instead of about 20.25 m.
- Verdict: a true arc. The joint plane carried road to 6.66, kerb 6.66 to 7.00,
  pavement 7.00 to 9.85 and wall 9.85 to 10.00 on both sides, matching the
  previous segment exactly. What the preview showed was the inside wall surface
  turning in perspective, which is legal and which this contract wants.

The lesson kept: a suspected geometry defect is settled by measuring the
delivered vertices against the table, not by reading a render.
