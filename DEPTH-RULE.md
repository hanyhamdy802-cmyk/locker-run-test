# Standing rule: depth in every form

Hany's rule, given 16 Dec 23:08, relayed by main:

> across the entire design, the depth of the form has to be preserved.

It applies to every piece of the game from here on, and it is a rule for new
work, not a clean-up pass. Nothing on screen is allowed to read flat. Every form
carries depth and dimension that reads at 390 px wide from the low chase camera:
buildings, windows, kerbs, vehicles, props, signage, the crowd.

The test for anything new is not "does it look right in the editor" and not
"is it correct in the scene graph". The test is: does its volume show in the
frame, from the camera's angle, at 390 wide. Judge it on a rendered frame, at
full size, cropped into the thing being judged.

## What this already changed

- The building cards are flat painted planes. At this camera angle a card with
  painted windows is exactly what reads as "no mass": windows need real inset
  geometry or a depth illusion strong enough to hold at 390, with the reveal
  catching the same light as the rest of the street. Near buildings and the
  blocks that face the camera down the street first; far ones can stay cards.
- The pavement met the road on a painted line. It now has a 0.15 m kerb with a
  stone face and a gutter channel (done).
- The shopfront band is geometry now: step, awning, roller shutter, door frame
  with a proud reveal (done, first two slices).
- Keys were flat gold shapes over the road; they now carry a contact shadow and
  a smaller glow (done).

## What is still flat and queued

- Window openings on the near buildings (next, and the answer to "the building
  has no mass").
- The pale blocks above the rooflines: many of them, not two. Find the rule that
  lets a block stand pale and flat above a card, fix the rule, then walk the
  whole street for the result.
- Roofline dressing: parapet with a cornice, water tanks, dishes, stair heads,
  washing lines, so the sky above the roofs has something at that level.
- Road: tar seams, drain covers, grit and tone variation, contact shadows under
  the player and the vehicles.
