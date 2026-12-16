# Shopfront band, kerb and light: the form-and-light pass

Brief from Hany, 16 Dec 21:54, relayed by main: "the street, the pavement and the
buildings need to be at the quality of the player and the people, and then it is
a world-class game." The gap is not texture resolution, it is that the characters
are lit 3D objects with contact shadows and the street is flat painted planes.

Order of work, his order:

1. Shopfront band at eye level as geometry: recessed doorway, awning projecting
   over the pavement, a step up, roller shutter with thickness, goods standing
   on the pavement.
2. Pavement: real kerb with a visible height, tiles, gutter line where the road
   meets it. Today it is a flat grey strip with a painted edge.
3. Balconies and window recesses as geometry on the lowest two or three floors
   only. Above that the cards are fine.
4. Light: contact shadow and occlusion where a wall meets the pavement, under
   awnings and balconies, and the buildings receiving the same key light as the
   characters.
5. Grade the street to the characters (saturated, warm rim on them) so it does
   not read as two renders glued together.

The floating dome (done: the sky card now carries clouds only) and the plain
pale walls are inside this pass, not beside it.

## Cost rule

Hany wants it fast on a phone. This pass is the one that can wreck that.

- one material per prop type, shared across the street
- instanced or merged, never one mesh per block per part
- far buildings stay cards
- report draw calls and frame time with every frame set

Current honest baseline: 619 draw calls at 390x844, 250 m (v9, after the
coordinate-space fix that stopped wrongly culled obstacles).

## Where it hooks in the code

- `worldGroup` travels along PATH (`worldGroup.position.set(pf.x,0,pf.z)`), and
  everything placed in the camera's frame must be a child of it. Obstacles, keys,
  gates, crossing vehicles and the finish group were moved into it; anything new
  goes in too.
- Front-row blocks: `bGrp` in the block loop (`for(var bs=0;bs<15;bs++)`),
  positioned at `(side*7.75, 0, 6.6-bs*13.2)`, re-skinned on recycle through
  `scrollers.push({obj:grp,...,reset:function(){skinBlock(...)}})`.
- The street face is at `side*7.75` plus the block depth; the pavement plane is
  `y=0` and the card bottom edge sits exactly on it (verified: every card's
  Box3 min.y is 0.00).
- Facade cards: `FACADE_MATS[0..7]`, `FACADE_HEIGHTS[0..7]`, registered at boot
  from `assets/facade-{a..h}.jpg`.

## Plan for item 1 (first slice)

- Build three shopfront variants, each as a small set of parts: recessed door,
  roller shutter, awning, step, two or three goods props.
- One `InstancedMesh` per part type per side, 15 instances each, updated when a
  block recycles (hook the existing `reset` callback), not every frame.
- Variant chosen by block index so neighbours differ, using the same
  no-adjacent-repeat rule as the cards.
- Target: under 40 added draw calls for both sides of the whole street. If a
  variant cannot fit that, cut the variant, not the rule.
- Verify on the frame: awning height above the player's head, door recess deep
  enough to read at 80 m, nothing poking through the card's painted band, and
  the card's own painted shopfront band made quieter underneath so the geometry
  reads instead of fighting it (main's earlier note).

## Verification before any frame goes to main

- 390x844 at 80 m and 250 m, 360x780 at 80 m, plus a close frame on a shopfront
  at eye level with the player beside it.
- card identity per block, heights, card bottoms at y=0, adjacency, console
  errors, draw calls and frame time.

## Camera change (his direction, 16 Dec 21:56), after the band

Once the street is solid the frame has to open up: the top of the buildings, a
balcony coming down into the shot, and the runner inside the scene rather than
in front of it, with his size in proportion to a real street.

Main's instruction, and the reason it is not simply a pull-back: pulling
straight back shrinks the player and the distant obstacles, which makes jump
timing harder to read at speed. Widen moderately and raise the camera a little
instead. That buys the building height and the balcony overhang without costing
the player his size.

- its own commit, after the band stands
- judge the band again in the new frame; all review frames come from it
- one review frame must hold a balcony and a shopfront together with the player
- same ceiling: 619 draw calls at 390x844 is the peak the pass may not exceed;
  opening the frame puts more in view, so the savings have to come from the
  merge/instance work, not from the ceiling moving
