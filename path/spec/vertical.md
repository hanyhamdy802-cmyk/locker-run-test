# Verticality mockup — path/spec/vertical.json

The vertical half of stage 1 as one route: street, through the shop door, the
stairs, the room above, the roof with a 4 m gap, the landing roof, the drop back
to street level. Eight segments, 170 m.

| id | kind | len | width | elevation | what it proves |
| --- | --- | --- | --- | --- | --- |
| v01 | street | 36 | 9.6 → 9.6 | 0 → 0 | the approach, the shop sits on a street |
| v02 | interior | 16 | 9.6 → 8.4 | 0 → 0.15 | through the door, asphalt apron, 0.15 m riser at 1.5 m |
| v03 | stair | 12 | 8.4 → 8.4 | 0.15 → 3.75 | 24 risers of 0.15 m, 0.5 m tread, averaging the 16.7° slope |
| v04 | interior | 18 | 8.4 → 8.4 | 3.75 → 3.75 | the room above |
| v05 | roof | 24 | 8.4 → 8.4 | 3.75 → 3.75 | out onto the roof, 4.0 m gap at s 9 to 13 |
| v06 | roof | 18 | 8.4 → 8.4 | 3.75 → 3.75 | the landing roof |
| v07 | roof | 26 | 8.4 → 9.6 | 3.75 → 1.05 | 2.7 m drop at s 8, then the slope down |
| v08 | street | 20 | 9.6 → 9.6 | 1.05 → 0 | back at street level, arriving somewhere else |

`node tools/validate-path.js path/spec/vertical.json` ACCEPTs it: 170 m, and the
only warnings are the declared surface changes at the joints (asphalt → floor →
concrete → floor → roofdeck → asphalt), which is what a route that changes
material at a door or a stairwell is supposed to look like.

## Verified by measurement, not by eye

Downward raycast at each feature, from 3 m above the deck:

- s 88: deck at y 3.75, ground 3.75 (roof before the gap)
- s 93: **ground null, no deck in the 12 m below** — the gap is a real hole; the
  first thing under it is the street at y 0, 6.75 m down
- s 97: deck at y 3.75 again (the landing side)
- s 131: deck at y 3.75 (before the drop)
- s 133: deck at y 1.05 (after the drop) — the 2.7 m step is real

## The camera bug this mockup found

The reference follower placed the lens at the runner's elevation plus `CAM.h`
while standing `CAM.back` (7.6 m) behind him along the path. On a climb that
puts the camera 7.6 × slope metres above the surface it is standing over: on the
stairs (slope 0.3) it was 2.3 m high, which is inside the stairwell ceiling, and
the frame came back solid grey. The camera's height has to be sampled from the
path at the camera's own s, not the runner's. Fixed in index.html for the slice.

This is worth carrying into the real engine: the camera aim can follow the
player's tangent, but the camera's own ground has to come from the camera's own
s, or every ramp, stair and drop puts the lens through geometry.
