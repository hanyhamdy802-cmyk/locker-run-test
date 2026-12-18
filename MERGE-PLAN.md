# Draw-call plan — LOCKER RUN stage 1

Target: 350 draw calls. Measured on `stage1-redesign`, 390x844, autopilot, at 600 m
unless stated.

## Where we are

| step | calls at 600 m | note |
| --- | --- | --- |
| before any merge work | 878 | the street as Hany played it, plus the path work |
| merge pass (one mesh per material inside each scroller group) | 874 to 878 by distance, 828 at the end of a run | 74 calls saved at the end of a run; groups that animate or rebuild a child are skipped |
| static material dedup (one shared material per signature) | 874 | 4 calls. Almost nothing. |

Across a full run the count moves between about 820 and 920 depending on what is on
screen: obstacles, crowd and parked cars come and go.

## Why the two cheap passes barely move it

There are about 1175 visible meshes and only 187 distinct material signatures, so the
floor for merging by material looked like 187. It is not reachable this way because the
calls are not the buildings: they are **billboards**. Every pedestrian, cart, stall,
parked car and palm is its own plane with its own material, and each material is
**tinted every frame** from a per-material base colour (`billboardMats` in the day/night
phase update) and **disposed individually** when that prop recycles. That is why they
were deliberately left out of both passes: sharing one of those materials would make
one prop's tint and one prop's disposal hit every prop that shares it.

## Composition, measured at 600 m (873 calls)

| group | meshes | distinct textures |
| --- | --- | --- |
| sidewalk props that rebuild on recycle | 606 | 19 |
| not in a scroller (obstacles, hero, backdrop, kerbs, signs) | 331 | 27 |
| crowd / people billboards | 69 | 22 |
| scroller static (building blocks, tanks, parapets) | 61 | 4 |
| sway (palms, flags) | 52 | 3 |
| road and pavement tiles | 33 | 33 |
| props that bob | 24 | 7 |

The headline: **606 meshes share 19 textures**. That is the sidewalk prop set, two
meshes each (the cut-out and its shadow plane). Instanced per texture, that block goes
from 606 calls to about 19 for the cut-outs plus about 1 for the shadows, which alone
takes the whole frame from 873 to roughly 300, inside the target.

The road and pavement tiles are 33 meshes with 33 separate texture clones purely so each
tile can own its own UV offset object. They all use the same offset formula, so they are
the second target, but they are the smaller half.

## The real win: instance the billboards per texture

One `InstancedMesh` per texture, with a per-instance matrix written each frame.

- Roughly 102 textures are in play, so the billboard cost drops from several hundred
  calls to about one per texture, and the street's static meshes stay around 190.
  That lands inside the 350 target with room for Omar's scene content.
- Per-frame work: recompute each instance's matrix from the position the scroller
  already computes (z scroll, curve offset, sway, the person bob). The maths exists;
  it moves from the object transform to a matrix write.
- Tint: a per-instance colour (`instanceColor`) carrying the material's base tint,
  multiplied by the day/night phase once per frame, instead of one material each.
- Recycling: an instance is a slot, so a prop that recycles just rewrites its slot
  instead of disposing a material. This also removes the per-recycle allocation that
  the memory work already had to fight.
- The hero stays a plain mesh with its eight pose planes: exactly one visible pose per
  frame is a rule that must not be broken by batching.

### What must be checked before it ships

1. Exactly one hero pose visible at every distance, as now (checked every 25 m from
   50 to 1150 m: 45 samples, always 1, on this build and on the frozen build).
2. Draw order: the hero draws last (renderOrder 6) and his reflection under the
   contact shadow; instanced props must not reorder around him.
3. Alpha edges: props are alpha-tested cut-outs, so instance batching must keep the
   same `alphaTest` and depth settings or the edges change.
4. The scene tint, the seam band and the night phase must still reach every prop.
5. Autopilot finishes 1180 m and the console stays clean at 390 and 360.

## What the prop pass has to carry (learned from the shadow pass)

The shadow pass proved the matrix path: a transform-only proxy in the scene graph,
`p.updateWorldMatrix(true,false)`, copy `p.matrixWorld` into `instanceMatrix`. Same
world matrix as the mesh, verified element by element. Reuse it, do not reinvent it.

Props are harder than shadows in four ways, all of which the pass must carry:

1. **Per-instance tint.** Each person gets one of five tints on its material, and the
   day/night phase multiplies every billboard's base tint each frame. Use
   `InstancedMesh.setColorAt` and fold the phase colour into the instance colour.
2. **Per-instance scale.** People are mirrored (`scale.x` negative, 46% of the time)
   and scaled 0.93-1.06. A negative x scale is a valid matrix, so this survives the
   matrix path; it must be copied, not approximated.
3. **Reflections.** Every person also gets a `reflectionPlane` mesh under it. Those are
   separate draws with the same texture as the person, so they instance the same way
   and should share the person's bucket.
4. **Rebuild on recycle.** `entry.reset()` disposes the prop and builds a new one from
   the deck. With instancing, a slot must instead take an instance index in the bucket
   for its new texture, and release the old one. The dispose path in `reset()` has to
   stop disposing materials that are now shared.

Also: the bob and lean write `s.prop.position.y` and `s.prop.rotation.z` every frame,
and the road-walkers get a lateral "step aside". All of those are transforms on the
proxy, so they need no change.

## Order of work

1. Instanced billboards per texture (the big one), with the four points above.
2. Re-measure at 600 m and at the end of a run, and re-run the red-tint check with
   the seed pinned: paint the instanced props a solid colour and confirm they land in
   exactly the same places as the meshes did.
3. Only then re-pace the beats to one challenge per scene, so the pacing work is not
   measured against a build whose draw calls are still moving.
