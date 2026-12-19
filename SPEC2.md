# THUNDERBORN — Upgrade Spec v2 (realism + Mixamo Thor + mobile)

Read SPEC.md first for the base architecture (ctx object, module APIs). This document adds/changes things.
Three.js stays at r160 (import map unchanged). All new code: ES modules, `.js` relative imports, no npm.

## File ownership (each worker edits ONLY its own files)
| Worker | Owns |
|---|---|
| W1 Thor | NEW js/entities/thorMixamo.js, EDIT js/entities/player.js |
| W5 Mjölnir | NEW js/entities/mjolnir.js, EDIT js/entities/hammer.js |
| W2 Render | NEW js/core/quality.js, EDIT js/main.js, EDIT js/fx/effects.js |
| W3 World | EDIT js/world/world.js |
| W4 Mobile | NEW js/ui/touch.js, EDIT js/core/input.js, EDIT index.html, EDIT js/ui/hud.js |

## Assets on disk (all CC0 from Poly Haven, already downloaded; paths relative to index.html)
- `assets/env/sky_1k.hdr`, `assets/env/sky_2k.hdr` — cloudy overcast sky HDRI (equirectangular, RGBE).
- `assets/tex/<name>/diff.jpg | nor.jpg (OpenGL normal) | rough.jpg`, 1k, for names:
  `aerial_grass_rock` (grassy terrain w/ rocks, good at large scale), `forest_ground_04` (forest floor/dirt),
  `dark_rock` (cliff rock), `dark_rock_02` (dark stone — runestones/altar), `brown_mud_leaves_01` (mud paths/lake shore), `bark_brown_02` (tree bark/wood).
- `assets/models/<name>/<name>.gltf` (+ textures/ and .bin next to it), real-scale photo-scanned meshes:
  `rock_07` (~28k tris), `rock_moss_set_01` (set of several mossy rocks, 63k tris total — each child mesh is one rock),
  `dead_tree_trunk` (100k tris, hero prop), `fern_02` (6k), `tree_stump_01` (41k), `stone_fire_pit` (3.9k).
- `assets/thor/*.fbx` — Mixamo character + animations (provided by the user). REQUIRED — NO FALLBACK to the old procedural Thor.
- `assets/tex/metal_plate_02/{diff,nor,rough,metal}.jpg` (worn forged steel) and `assets/tex/brown_leather/{diff,nor,rough}.jpg` — for Mjölnir.

## js/core/quality.js (W2)
```
export const Q = detectQuality();   // computed once at import
// Q = { tier: 'high'|'medium'|'low', isTouch: bool, isMobile: bool,
//       pixelRatio, shadows: bool, shadowMapSize, antialias: bool,
//       bloom: bool, bloomStrength, bloomHalfRes: bool,
//       grassCount, treeCount, rockModelCount, fernCount, rainCount, maxPointLights,
//       hdrRes: '1k'|'2k', terrainSegments }
```
isTouch = ('ontouchstart' in window) || navigator.maxTouchPoints > 0 with coarse pointer (matchMedia('(pointer: coarse)')).
isMobile = isTouch && min(screen.width, screen.height) < 900.
Tiers: URL `?quality=low|medium|high` overrides. Default: mobile → 'low' (or 'medium' if devicePixelRatio>=3 and navigator.hardwareConcurrency>=8), desktop → 'high'.
| | high | medium | low |
|---|---|---|---|
| pixelRatio | min(dpr,2) | min(dpr,1.5) | min(dpr,1.0) |
| shadows / size | true/2048 | true/1024 | true/512 |
| antialias | true | true | false |
| bloom / strength / halfRes | true/0.9/false | true/0.8/true | true/0.7/true |
| grassCount | 6000 | 3000 | 1200 |
| treeCount | 350 | 220 | 120 |
| rockModelCount | 40 | 24 | 12 |
| fernCount | 120 | 60 | 25 |
| rainCount | 4000 | 2000 | 900 |
| maxPointLights | 6 | 4 | 2 |
| hdrRes | 2k | 1k | 1k |
| terrainSegments | 256 | 192 | 128 |

## Rendering (W2 — main.js)
- Renderer from Q (antialias, pixelRatio, shadows on/off + PCFSoftShadowMap). Add `powerPreference: 'high-performance'`.
- Post-processing: EffectComposer (`three/addons/postprocessing/EffectComposer.js`), RenderPass, UnrealBloomPass
  (threshold 0.82, strength Q.bloomStrength, radius 0.55; at half resolution when Q.bloomHalfRes), OutputPass (does tone mapping + sRGB).
  Keep renderer.toneMapping = ACESFilmicToneMapping, exposure 1.0. Resize composer + bloom on window resize. Render via composer.render().
  If the composer fails to construct, fall back to renderer.render.
- Expose `ctx.Q = Q` and `ctx.composer`. Add `ctx.bloomPass` so effects can pulse bloom strength (e.g. +0.6 during lightning flash/ultimate, decays).
- Loading sequence (async, show progress text in #loading-screen's text element, e.g. `#loading-text` if present else the screen's first <p>):
  1. `await ctx.world.loadAssets((msg)=>...)` — new async method (W3) BEFORE `world.build()`.
  2. `await loadThorAssets((msg)=>...)` from './entities/thorMixamo.js' (W1) BEFORE `new Player(ctx)`. It THROWS an Error listing missing files if any required Thor file is missing:
     catch it and show the message on the loading screen in red (e.g. 'Thor model files missing in assets/thor/: idle.fbx, ... — see README'), and stop (do not start the game).
  2b. `await loadMjolnirAssets()` from './entities/mjolnir.js' (W5) before creating the hammer (never throws; textures optional but expected present).
  3. Then create hud, hammer, player, enemies, pickups as before.
- Touch devices (Q.isTouch): never call input.requestLock(); never auto-pause on pointer-lock loss; create `ctx.touch = new TouchControls(ctx)` (import { TouchControls } from './ui/touch.js', W4) after input & hud exist;
  call `ctx.touch.setVisible(state === 'playing')` on every state change and `ctx.touch.update(dt)` each frame (before player.update). On start button (touch): try `document.documentElement.requestFullscreen()` then `screen.orientation.lock('landscape')` (both wrapped in try/catch, ignore failures).
- Pause on touch: HUD shows a pause button (#pause-btn, W4) that calls `ctx.game.pause()`; make sure Game has `pause()` and `resume()` methods.
- Also handle `visibilitychange` (hidden → pause).

## Effects power upgrade (W2 — effects.js)
Bloom only picks up pixels brighter than ~0.82, so "energy" must be HDR-bright:
- All additive energy materials (lightning core/glow, sparks, shockwave, electric aura, embers): `toneMapped: false`,
  and colors pushed above 1.0 (e.g. lightning core = white * 6, glow = color * 3; sparks * 3; shockwave ring * 2.5).
- Lightning bolts: thicker glow ribbon, add a short-lived bright ground impact disk (additive, toneMapped false) and a
  burst of sparks + scorch decal at the strike point; flash the bloom (`ctx.bloomPass.strength` bump) on each strike.
- Add `effects.impactRing(pos, color)` small fast ring for melee hits; keep all existing method signatures unchanged.
- Rain count from Q.rainCount; temporary PointLights capped by Q.maxPointLights.

## World realism (W3 — world.js)
- `async loadAssets(onProgress)`: load (in parallel, Promise.allSettled — any failure must just disable that feature):
  textures via THREE.TextureLoader (diff → SRGBColorSpace; nor/rough → NoColorSpace; RepeatWrapping; anisotropy = renderer max (cap 8)),
  GLTFLoader (`three/addons/loaders/GLTFLoader.js`) for the 6 models, RGBELoader (`three/addons/loaders/RGBELoader.js`) for `assets/env/sky_${Q.hdrRes}.hdr`.
- **Sky/lighting**: HDR → PMREMGenerator → `scene.environment` (realistic PBR reflections/ambient). `scene.background` = the equirect HDR texture
  (mapping EquirectangularReflectionMapping) with `scene.backgroundIntensity` ~0.35 and `scene.backgroundBlurriness` 0.0 for a dark stormy look;
  storm level lowers backgroundIntensity (0.35 → 0.15) and boosts fog. Keep the old shader sky as a fallback if the HDR fails. Fog color sampled to match the horizon (blue-grey #4a5566-ish, darker with storm).
  Keep directional moon light + shadows; reduce hemisphere light since environment provides ambient. Lightning flash: briefly raise backgroundIntensity and the directional light.
- **Terrain**: MeshStandardMaterial with a custom `onBeforeCompile` triplanar/UV splat shader: layers = grass (`aerial_grass_rock`, tiling ~1 per 12 m) and
  `forest_ground_04` (tiling 1 per 4 m) mixed by noise; `brown_mud_leaves_01` on paths/lake shore (use vertex color channel or a computed mask attribute);
  `dark_rock` on steep slopes (normal.y < 0.78) and mountains; snow = rock texture tinted white/blue-white with lower roughness above height 18.
  Use diffuse + normal + roughness for each layer (normals blended). Add macro variation (large-scale noise darkening) to kill tiling. Terrain segments from Q.terrainSegments.
  The existing getHeight() stays the single source of truth.
- **Rocks**: replace/augment instanced dodecahedron rocks with the photo-scanned `rock_07` and the meshes inside `rock_moss_set_01`
  (use InstancedMesh per unique geometry, random scale 0.6–2.5, random yaw, sunk slightly into the ground, Q.rockModelCount total). Keep colliders for big ones.
- **Ferns**: instanced `fern_02` around tree bases and the arena edge (Q.fernCount). `tree_stump_01` ×6 scattered. `dead_tree_trunk` replaces/augments the procedural gnarled dead tree (scale up ×3–5).
- **Braziers**: use `stone_fire_pit` model (scaled ×1.3) under the existing fire effect instead of the iron brazier (keep fire + lights, count lights within Q.maxPointLights).
- **Runestones & altar**: apply `dark_rock_02` PBR textures (keep the emissive rune glow; make rune emissive HDR-bright: emissiveIntensity 3–4 so it blooms).
- **Pine trees**: keep procedural instanced pines (photo-scanned trees are too heavy) but apply `bark_brown_02` to trunks; give the foliage cones a darker,
  more natural needle green with slight per-instance hue variance and roughness 0.9; Q.treeCount. Longhouse wood uses bark texture tinted.
- Grass count Q.grassCount; Bifröst emissive HDR so it glows.
- Valknut + altar rune disk: emissive HDR-bright.

## Thor character — CC0 Quaternius assets (W1 — thorMixamo.js + player.js)
(The file keeps the name thorMixamo.js and the same exports so main.js/player.js need no other changes.)
NO fallback to the procedural Thor. If any required file fails, loadThorAssets throws an Error naming the files.
Assets (all CC0, Quaternius; same 65-bone Unreal-style skeleton: root, pelvis, spine_01..03, neck_01, Head, clavicle_l/r, upperarm_l/r, lowerarm_l/r, hand_l/r, thigh_l/r, calf_l/r, foot_l/r, ball_l/r, fingers...):
- Body: `assets/thor/body/Superhero_Male_FullBody.gltf` — meshes: 'Sphere.005_Retopology.004' (skin, material 'MI_Superhero_Male'), 'Face' (material 'MI_Hair_1' = eyebrows/lashes), 'Face.001' (eyes, 'MI_Eyes').
- Hair (skinned, rigged to Head): `assets/thor/hair/Hair_Long.gltf`, `assets/thor/hair/Hair_Beard.gltf`, `assets/thor/hair/Eyebrows_Regular.gltf`.
- Outfit parts (skinned, made for a slimmer body but same skeleton): `assets/thor/outfit/Male_Ranger_Body.gltf, Male_Ranger_Legs.gltf, Male_Ranger_Feet_Boots.gltf, Male_Ranger_Arms_Bracer.gltf, Male_Ranger_Body_Belts.gltf, Male_Ranger_Acc_Pauldron.gltf`.
- Animations: `assets/thor/anim/thor_anims.glb` — EXT_meshopt_compression: loader MUST call `gltfLoader.setMeshoptDecoder(MeshoptDecoder)` with
  `import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';`. Contains only clips (no meshes). Clip names:
  Idle_Loop, Sword_Idle, Walk_Loop, Jog_Fwd_Loop, Sprint_Loop, Jump_Start, Jump_Loop, Jump_Land, Roll, Hit_Chest, Hit_Head, Hit_Knockback, Death01,
  Spell_Simple_Enter, Spell_Simple_Idle_Loop, Spell_Simple_Shoot, Spell_Simple_Exit, Sword_Attack, Punch_Jab, Punch_Cross,
  Sword_Regular_A, Sword_Regular_B, Sword_Regular_C, Sword_Regular_Combo, Sword_Heavy_Combo, OverhandThrow, Sword_Dash, Melee_Hook,
  NinjaJump_Start, NinjaJump_Idle_Loop, NinjaJump_Land, Zombie_Idle_Loop, Zombie_Scratch, Zombie_Walk_Fwd_Loop.
  Animation tracks target bones by name (e.g. 'pelvis.position', 'spine_01.quaternion').

Assembly (do exactly this):
1. Load body; root = gltf.scene. Find the skin SkinnedMesh and its skeleton; baseBones = map name → bone.
2. For every part file: for each SkinnedMesh in it: `bones = mesh.skeleton.bones.map(b => baseBones[b.name] || b)`;
   `mesh.bind(new THREE.Skeleton(bones, mesh.skeleton.boneInverses), mesh.bindMatrix)`; reparent mesh next to the body skin mesh (same parent).
   This makes the outfit follow the Superhero skeleton.
3. **Hide skin under clothing** (critical — skin must never poke through cloth): put the skeleton in rest pose (call skeleton.pose() on the body skeleton
   and on the bound outfit meshes use the same bones), then compute world-space skinned vertex positions for the body skin mesh and all OUTFIT meshes
   (not hair) using `mesh.getVertexPosition(i, v)` (r160 SkinnedMesh API: applies bone transforms) + mesh.localToWorld.
   Build a uniform spatial hash (cell 0.05 world units after final scaling, or scale-relative) of outfit vertices. For each body triangle: if ALL 3 vertices
   are within `COVER_DIST` (= 0.06 × modelHeight/2.2 ... i.e. ~6 cm at Thor scale) of some outfit vertex, or the triangle centroid is, drop the triangle
   (rebuild the index buffer without it). Exception: never drop triangles whose vertices are skinned mostly (weight > 0.5) to 'Head', 'neck_01', 'hand_l', 'hand_r' or finger bones.
   Then increase coverage robustness: for boots region (bones foot_*, ball_*, calf_*) use COVER_DIST × 1.6.
4. Materials: convert everything to MeshStandardMaterial if not already; skin roughness from its map; envMapIntensity 1.0.
   Hair materials (hair, beard, eyebrows: names containing 'Hair' or from hair files): color = 0xb5502a (coppery red), roughness 0.55.
   Outfit material 'MI_Ranger': keep maps (ORM → roughness/metalness via aoMap/roughnessMap/metalnessMap channels: three uses G=roughness, B=metalness from the same texture — set roughnessMap = metalnessMap = ORM, aoMap = ORM).
   All meshes castShadow, receiveShadow, frustumCulled=false.
5. Scale: compute bbox in rest pose; scale root so height = 2.2; feet at y=0. Model faces +Z (verify: Quaternius/Unreal exports in glTF face +Z; if the face is toward -Z, rotate root by PI — check by comparing the 'Head' bone forward vs pelvis, or simply the toes (ball_l) z relative to the heel (foot_l): toes must have larger z).
6. Mjölnir socket: Object3D child of 'hand_r' with tunable `HAMMER_GRIP = { pos: [0, 0.09, 0.02], rot: [0, 0, Math.PI/2] }` (bone-local; positions are in world meters — convert by dividing by bone world scale), socket.scale.setScalar(1/boneWorldScale) so Mjölnir keeps world scale 1.
7. Glowing Megingjörð buckle: small gold emissive box on 'pelvis' at the front of the belt (find the front by +Z after scaling), material returned as materials.buckleGlow.
8. Cloak: dark blue (0x1b2440) double-sided segmented plane (10×14 segs, 0.75 wide, 1.25 long) attached to 'spine_03' behind the shoulders, vertex sway + lift by speed; do not intersect the body badly (offset back 0.14).

Animator — same update(dt, s) contract (s = { speed, grounded, vy, action, actionT, hammerHeld, flying, time }):
- Locomotion (action 'none', grounded): blend Sword_Idle (speed<0.05) → Walk_Loop (0.45) → Jog_Fwd_Loop (1.0) → Sprint_Loop (1.4) with weights; timeScale per clip so feet don't slide
  (Walk_Loop natural ~1.4 m/s, Jog ~3.8 m/s, Sprint ~6.5 m/s; actual player speed = s.speed * 7 m/s; timeScale = actual / natural, clamped 0.6..1.8).
- Airborne (!grounded, action none): Jump_Start for vy>4 then Jump_Loop; brief Jump_Land (0.25 s, additive weight blend) on landing.
- Actions scrubbed by actionT inside windows (time = lerp(w0,w1,actionT)*duration), tunable table at top of file:
  attack1 → Sword_Regular_A [0.0,0.85]; attack2 → Sword_Regular_B [0.0,0.85]; attack3 → Sword_Regular_C [0.0,0.9];
  throw → OverhandThrow [0.1,0.8]; lightning → Spell_Simple_Shoot [0.0,1.0]; slam → Sword_Heavy_Combo [0.55,1.0];
  ultimate → Spell_Simple_Idle_Loop (loop, not scrubbed, plays while action is ultimate); dodge → Roll [0.0,1.0]; hurt → Hit_Chest [0,1];
  dead → Death01 [0,1] (hold the last frame); catch → Melee_Hook [0.3,0.7] at weight 0.6 blended over locomotion.
- Cross-fade 0.12 s (damped weights) between locomotion/air/action layers. Remove root motion: delete X/Z of 'root' and 'pelvis' position tracks
  (keep pelvis Y) for all clips so the character stays in place.

## Mobile controls (W4 — touch.js, input.js, index.html, hud.js)
- input.js additions (keep everything existing working):
  `isTouch` (from Q), `moveAxis = {x:0, y:0}` (analog, set by touch), `pressVirtual(code)` / `releaseVirtual(code)` → behaves exactly like a key going down/up
  (so isDown/wasPressed work); `addLook(dx, dy)` adds to mouse.dx/dy; `virtualMouse(button, down)` → sets mouse.left/right and leftPressed/rightPressed like real clicks.
  `endFrame()` unchanged semantics.
- `export class TouchControls { constructor(ctx); setVisible(v); update(dt) }` builds a DOM overlay `#touch-ui` (created by JS, styles in index.html):
  - Left half: floating virtual joystick (appears where the thumb touches, base 120 px, knob 56 px, max radius 55 px) → input.moveAxis (y up = forward). Releasing resets to 0.
  - Right half (outside buttons): drag to look → input.addLook(dx * 1.6, dy * 1.6) (multi-touch safe: track touch identifiers; joystick and look can be used at the same time).
  - Buttons (bottom-right cluster, 64–76 px round, semi-transparent dark iron with gold rim, rune/glyph icons, label small): ATTACK (big, 92 px; → virtualMouse('left')), THROW/RECALL (→ virtualMouse('right')),
    JUMP (Space), DODGE (KeyC), LIGHTNING (KeyE), SLAM (KeyQ), WRATH (KeyR), and a small SPRINT toggle near the joystick (holds ShiftLeft while active).
    Ability buttons show the same cooldown overlay + 'unavailable' state as the desktop ability bar (read ctx.player.getAbilityStates()).
  - All touch handlers: `{ passive: false }` + preventDefault to stop scrolling/zoom; use pointer or touch events with identifier tracking.
- index.html: `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">`,
  `<meta name="mobile-web-app-capable" content="yes">`, `<meta name="apple-mobile-web-app-capable" content="yes">`, theme-color;
  CSS: `html, body { touch-action: none; overscroll-behavior: none; -webkit-user-select:none; user-select:none; }`; safe-area insets (env(safe-area-inset-*)).
  Add `#pause-btn` (top-right, visible only on touch devices while playing: body class `touch`) and `#rotate-hint` overlay ("Rotate your device to landscape") shown on touch devices in portrait via a media query `(orientation: portrait)` while playing.
  Add `#loading-text` element inside the loading screen for progress messages.
  Responsive HUD with media queries for small/short screens (max-height: 500px): shrink vitals bars, minimap to 110 px, hide the desktop ability bar on touch (body.touch) since touch buttons replace it, smaller wave banner/fonts; menu panel scrollable with smaller title.
  Controls table on menu: show touch instructions when body.touch.
- hud.js: add `body.touch` class when Q.isTouch (import { Q } from '../core/quality.js'); wire #pause-btn click → ctx.game.pause(); minimap canvas size from its CSS size (handle 110 px).

## Mjölnir — high-detail (W5 — js/entities/mjolnir.js + hammer.js)
The hammer is the hero prop: it must look like real forged, ancient metal — not a toy, no visible seams, gaps, z-fighting or floating parts.
```
export async function loadMjolnirAssets()   // loads metal_plate_02 + brown_leather PBR maps (TextureLoader); never throws
export function createMjolnir()             // same contract as the old one: THREE.Group, origin at the grip center, handle along +Y,
                                            // total length ~0.62, head on top; userData.runeMaterial (emissive material to drive glow)
```
Design (mythologically: a short-handled hammer, massive head):
- **Head**: 0.36 (X) × 0.20 (Y) × 0.20 (Z). Built from `RoundedBoxGeometry` ('three/addons/geometries/RoundedBoxGeometry.js', radius 0.012, segments 3)
  as the core, with slightly flared striking faces on both ends (separate thin rounded boxes 0.025 thick, 0.215×0.215, protruding past the core),
  and a raised central band (0.12 wide) around the middle of the head. All parts must overlap/touch — no gaps.
  Material: MeshStandardMaterial with metal_plate_02 diff (tinted dark steel 0x8a8f96), normal (normalScale 0.6), roughness map, metalness map (metalness 1.0 base), envMapIntensity 1.2.
  Correct UVs: generate box-projected UVs so the texture is not stretched (repeat ~1.5 on the head).
- **Engraved knotwork + runes**: a 1024×512 canvas texture drawn with Norse interlace knotwork borders around each side face of the head and Elder Futhark runes
  ('ᚦᛟᚱ' / 'ᛗᛃᛟᛚᚾᛁᚱ' style) in the center band. Use it as (a) an extra normal-ish detail via a bump map (bumpMap, bumpScale 0.004) so the engraving is recessed,
  and (b) emissiveMap on a dedicated rune material (emissive 0x66ccff, emissiveIntensity 0 at rest → up to 6 when charged / thunder full / lightning) with toneMapped kept true but intensity high enough to bloom.
  The rune glow must sit exactly on the head surfaces (use the same geometry faces with polygonOffset, or put the emissiveMap on the head material itself — preferred: single head material with emissiveMap so nothing z-fights). userData.runeMaterial = that material.
- **Handle**: short (0.32 long, radius 0.024 tapering to 0.021), wrapped in brown_leather (diff/nor/rough) with a helical leather-strap wrap: model the wrap as a
  TubeGeometry along a helix (6 turns, tube radius 0.006) in slightly darker leather, overlapping the handle surface (radius 0.026). A forged iron collar (0.05 tall) joins handle to head,
  a pommel (iron, faceted, CylinderGeometry 8 sides + small sphere cap) at the bottom, and a leather wrist loop (TorusGeometry, flattened) hanging from the pommel.
- All meshes castShadow. Geometry merged where it shares a material (BufferGeometryUtils.mergeGeometries) to keep draw calls low (≤ 6 meshes).
- In hammer.js: `import { createMjolnir } from './mjolnir.js';` (instead of thorModel.js). Upgrade in-flight visuals:
  - Electric aura while flying/returning: 3–4 short jagged crackle arcs around the head re-generated every 0.05 s (LineSegments/ribbons, additive, color 0x9fdcff * 4, toneMapped false) so it blooms.
  - Trail: replace sprite chain with a smooth fading ribbon (triangle strip of the last ~20 head positions, width 0.25 → 0, additive, color 0x88ccff * 2.5, toneMapped false).
  - A small PointLight (0x88ccff, intensity 6, distance 8) riding with the hammer while in flight (count it within Q.maxPointLights; reuse one light).
  - Rune glow (userData.runeMaterial.emissiveIntensity) = 6 while flying, else 0.5 + 5.5 * (thunder/maxThunder) with a subtle flicker.
