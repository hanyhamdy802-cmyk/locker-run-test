# Scene content contract — LOCKER RUN stage 1

The mechanics never know what a scene looks like. The street is a list of scenes with
ids and distance windows; what each one contains lives in a content registry. Content
can be replaced without touching the path, camera, collision, course or difficulty.

## Where things live

- `SCENES` — the street order. One entry per scene: `{id, a, b}` where `a`/`b` are the
  distance window in metres. This list is the stage's pacing; content does not change it.
- `SCENE_CONTENT` — one entry per scene id: what that scene looks like and how it behaves.
- `registerSceneContent(id, content)` — replace or extend a scene's content at runtime.
  Fields you leave out keep their previous value; a missing scene id falls back to
  `SCENE_DEFAULTS`. Partial content is safe.
- `sceneAt(distance)` — what the mechanics ask for: `{id, a, b, name, tint, props, crowd,
  facades, hazards, discovery}`.

## The fields

| field | type | meaning |
| --- | --- | --- |
| `name` | string | shown once when the player enters the scene |
| `tint` | hex colour | the scene's single accent hue, applied to block facades and props. 60–70% saturation, one hue per scene, never shared with a neighbouring scene |
| `props` | `"objects" \| "market" \| "people" \| "build"`, or a list of them | which prop set fills the pavement. A list lets one scene mix sets: `props: ["market","objects"]` draws each slot from either. An unknown set name is warned about and ignored. |
| `crowd` | 0..1 | how many people walk in the road itself |
| `facades` | `[int,int]` | which facade skin pair the blocks wear in this scene |
| `hazards` | array of ids | the scene's own hazard(s), at most one clear challenge at a time |
| `discovery` | id or null | the one thing a replay can find here (a shortcut, a crate to slide under, a cart that only moves on the second play) |

## What content may change, and what it may not

May change: prop set, facade skin, crowd density, one accent colour, signage and
awnings, the scene's single hazard, the scene's single discoverable.

May not change: asphalt and kerb geometry, the 5–6 storey block rhythm, the light
direction (one sun, from the left), the dust haze, the lane geometry, the course rows,
the spawn logic or the difficulty curve. Those belong to the mechanics and to the
street, and they are what make eleven different places read as one street.

## Integration steps

1. Build the scene as content: geometry and textures that fit the block rhythm and the
   kerb line, plus the prop set the scene uses.
2. Register it: `registerSceneContent("<id>", {...})` with the fields above.
3. If the scene needs a hazard the game does not have, describe it as a row (distance,
   lane, type, what the player must do) rather than as a new mechanic. New mechanics go
   through the path/collision owner.
4. Verify: autopilot still finishes at the course length, console clean, and the scene
   looks right at 390 wide. Then hand it over with the scene id and the distance window
   it belongs in.

## Facade skins

Indices 0-7 are painted cards built at boot: eight different buildings, each with its
own base colour, bay rhythm, shutter pattern, ground-floor shops with Arabic signage,
and a mashrabiya on two of them.

A scene names its whole list, not a pair: `facades: [0,1,2,3,4,5,6,7]`. Blocks draw
from that list in order, so consecutive blocks never wear the same card, and the two
sides run out of phase with each other. A scene with a list of n cards shows all n
before any repeats, so the street stops being two buildings repeated fifteen times.

Replace a card, or add one, when the art arrives:

```js
registerFacadeSkin(4, "assets/facadeD.png");   // replaces card 4 in place
registerFacadeSkin(8, "assets/facadeF.png");   // adds card 8; name it in a scene list
```

An index with no skin registered falls back to skin 0 and logs one console warning;
it never silently wraps onto a different skin. Blocks already standing re-skin
themselves the next time they recycle, which is about one street length of travel.

## Current stage-1 scenes

| id | window (m) | name |
| --- | --- | --- |
| old-quarter | 0–110 | الشارع القديم |
| market | 110–225 | السوق |
| works | 225–340 | ورشة وبناء |
| junction | 340–455 | تقاطع وزحمة |
| cafe-kiosk | 455–520 | قهوة وكشك |
| side-street | 520–837 | حارة جانبية |
| flyover | 837–925 | الكوبري |
| station | 925–1015 | شارع المحطة |
| laundry | 1015–1090 | بلكونات وغسيل |
| night | 1090–1145 | آخر الليل |
| locker-door | 1145–1181 | باب اللوكر |

Stage 1 is capped at five minutes of play. The course is currently 1180 m.

The side street window covers the whole turn: the arc in at 520–573, the side street
itself 573–783, and the arc back out 783–837. A scene that straddles a turn is fine;
the path is the mechanics' business and content only fills it.
