# THUNDERBORN: The Wrath of Thor — Technical Design Spec (shared contract)

An original 3D third-person action game in the browser. The hero is **Thor of Norse mythology**
(NOT the comic-book/movie version: no red cape, no winged helmet, no movie armor).
Mythological look: long red hair and braided red beard, iron chainmail shirt, brown leather,
the power belt **Megingjörð** (wide belt with glowing gold buckle), iron gauntlets **Járngreipr**,
a dark-blue fur-trimmed cloak, fur boots, and the short-handled hammer **Mjölnir**.

Story: Ragnarök draws near. The jötnar (giants) and the restless dead invade Midgard and march
on the Runestone Circle of Odin. Thor must hold the circle through 5 waves; in the final wave the
stone giant **Hrungnir, the Stone-Hearted** (a giant Thor killed in the myths, who had a
three-cornered heart of stone and wielded a giant whetstone) arrives. Defeat him to win.

## Tech rules (ALL files)
- Plain ES modules, no build step, no npm. Three.js r160 from CDN via import map in index.html:
  `"three": "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js"`,
  `"three/addons/": "https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"`.
- Every JS file starts with `import * as THREE from 'three';` (if it needs THREE).
  Relative imports MUST include the `.js` extension, e.g. `import { clamp } from '../core/utils.js';`
- NO external assets (no image/model/sound files). All meshes procedural from Three.js primitives,
  all textures drawn on `<canvas>` (CanvasTexture), all sounds synthesized with WebAudio.
- Coordinate system: Y is up. Ground height at (x,z) is `ctx.world.getHeight(x, z)`.
- Facing: a character with yaw `y` faces direction `(Math.sin(y), 0, Math.cos(y))`.
  Models are built facing +Z in local space; set `group.rotation.y = yaw`.
- Units: 1 unit = 1 meter. Thor is 2.2 units tall.
- Performance: target 60 fps. Reuse temp vectors, avoid allocations in update loops where easy,
  dispose geometries/materials of removed objects. Max ~6 dynamic PointLights total in the scene.
- Every class constructor receives the shared `ctx` object (below). Constructors must ONLY use the
  ctx members listed as "available at construction" for that class; others are used lazily in
  update()/methods (they exist by then).
- Every module must be complete, working code. No TODOs, no placeholders, no "..." elisions.

## File layout
```
index.html            DOM, CSS (inline <style>), import map, screens; loads js/main.js
js/main.js            Game class: renderer, ctx, loop, waves, states, scoring, screen buttons
js/core/utils.js      math helpers + noise
js/core/input.js      keyboard/mouse/pointer-lock
js/core/audio.js      WebAudio synthesized SFX + ambient storm music
js/fx/effects.js      particles, lightning bolts, shockwaves, damage numbers, shake, flash, rain
js/world/world.js     terrain, sky, lights, landmarks, vegetation, colliders, storm
js/entities/thorModel.js  procedural Thor model + Mjölnir model + procedural animator
js/entities/player.js     Player controller, abilities, camera
js/entities/hammer.js     Mjölnir throw/return physics
js/entities/enemyBase.js  EnemyBase class + telegraph helper
js/entities/enemies.js    Draugr, FrostWolf, FrostGiant, projectiles, EnemyManager
js/entities/boss.js       Hrungnir boss
js/entities/pickups.js    Mead horn + rune shard pickups
js/ui/hud.js              HUD, minimap, screens
```

## The shared `ctx` object (created in main.js)
```
ctx.scene      THREE.Scene
ctx.camera     THREE.PerspectiveCamera (fov 60, near 0.1, far 1200)
ctx.renderer   THREE.WebGLRenderer
ctx.time       elapsed play seconds (number, updated by main each frame)
ctx.game       Game instance: { state, wave, score, addScore(n), onPlayerDeath(), onBossDefeated(), setTimeScale(s, duration) }
ctx.audio      AudioSys
ctx.input      Input
ctx.effects    Effects
ctx.world      World
ctx.hud        HUD
ctx.hammer     Hammer
ctx.player     Player
ctx.enemies    EnemyManager
ctx.pickups    PickupManager
```
Construction order in main.js (a class may use in its constructor only things created BEFORE it):
scene, camera, renderer, game, time → audio → input → effects → world (+ world.build()) → hud → hammer → player → enemies → pickups.

Per-frame update order while state === 'playing' (dt clamped to max 0.05, multiplied by game time scale):
`player.update(dt)`, `hammer.update(dt)`, `enemies.update(dt)`, `pickups.update(dt)`,
`world.update(dt)`, `effects.update(dt)`, `player.updateCamera(dt)`, `hud.update(dt)`, render, `input.endFrame()`.
While 'paused'/'menu': only world.update, effects.update, hud.update, render (menu: slow orbiting camera around the arena).

---------------------------------------------------------------------------------------------------
## js/core/utils.js
```
export const clamp = (v, a, b) => ...
export const lerp = (a, b, t) => ...
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt))
export const rand = (a, b) => a + Math.random() * (b - a)
export const randInt = (a, b) => integer in [a, b]
export const choice = (arr) => random element
export function angleDiff(a, b)      // shortest signed difference b - a wrapped to [-PI, PI]
export function dampAngle(a, b, lambda, dt)   // angle damping along shortest path
export function smoothstep(e0, e1, x)
export function easeOutCubic(t), easeInCubic(t), easeInOutQuad(t), easeOutBack(t)
export function createNoise2D(seed = 1)   // returns (x, y) => value in [-1, 1], 2D simplex noise, seeded PRNG permutation
export function fbm2D(noiseFn, x, y, octaves = 4, lacunarity = 2, gain = 0.5) // in about [-1,1]
export function mulberry32(seed)   // returns seeded random() function
export function makeCanvasTexture(width, height, drawFn)  // creates canvas, calls drawFn(ctx2d, w, h), returns THREE.CanvasTexture with colorSpace = THREE.SRGBColorSpace, wrapS/T RepeatWrapping, anisotropy 4
export function horizontalDistance(a, b) // Vector3s, ignores y
```

## js/core/input.js
```
export class Input {
  constructor(domElement)
  // keyboard by KeyboardEvent.code ('KeyW','ShiftLeft','Space','Escape',...)
  isDown(code) -> bool
  wasPressed(code) -> bool     // true only on the frame the key went down
  mouse = { dx, dy, wheel, left, right, leftPressed, rightPressed }  // dx/dy accumulate movementX/Y per frame; wheel accumulates deltaY per frame
  locked (bool)                // pointer lock active on domElement
  requestLock()                // domElement.requestPointerLock()
  onLockChange = null          // callback(locked) set by main
  endFrame()                   // reset dx, dy, wheel, *Pressed sets
}
```
Prevent default for Space, Tab, arrow keys, and contextmenu on the canvas. Clear all keys on window blur.

## js/core/audio.js
```
export class AudioSys {
  constructor(ctx)
  init()                 // create AudioContext lazily (call on first user click); safe to call many times
  play(name, opts = {})  // opts: { volume = 1, pitch = 1, position (Vector3, optional: attenuate by distance to ctx.camera, simple stereo pan) }
  startAmbience()        // looping: low wind (filtered noise with slow LFO), rain hiss, deep drone chord (two detuned saws through lowpass), occasional distant rumble
  stopAmbience()
  setStorm(level)        // 0..1 increases rain/wind volume
  setMasterVolume(v)
  playMusicSting(kind)   // 'waveStart' (horn: low brass-like saw stack with slow attack), 'boss' (ominous low chords + drums), 'victory' (major chord arpeggio)
}
```
Required SFX names (all synthesized: oscillators, noise buffers, filters, envelopes):
`swing` (whoosh: bandpassed noise sweep), `hit` (meaty thud + crack), `heavyHit`, `thunder` (long rolling low noise with crackle start),
`lightning` (sharp crackle/zap, high noise bursts), `throw` (whoosh + electrical hum), `hammerSpin` (short hum),
`catch` (metallic clank + zap), `hurt` (grunt-like low formant blip), `enemyHurt`, `enemyDie`, `jump`, `land`,
`slam` (huge boom + debris), `pickup` (sparkly arpeggio), `heal` (soft chime), `dodge` (quick whoosh),
`footstep` (soft thud, randomized), `wolfHowl` (sine glide), `giantRoar` (low growl), `bossRoar` (very low layered growl), `iceShatter` (glassy noise), `rockImpact`, `ultimate` (rising charge into huge blast), `uiClick`.
Never throw if AudioContext is missing; just no-op.

## js/fx/effects.js
```
export class Effects {
  constructor(ctx)            // available: ctx.scene, ctx.camera, ctx.renderer
  update(dt)
  sparks(pos, color = 0x9fd8ff, count = 20, speed = 8)       // additive points/small quads with gravity, fade out
  lightningBolt(from, to, opts = {})   // opts: color=0xbfe6ff, width=0.15, duration=0.35, branches=3, light=true (temporary PointLight at 'to', pooled, max 3), jagged midpoint-displacement path, re-jitters a few times during life, core white + outer glow (two line/ribbon meshes, AdditiveBlending)
  shockwave(pos, radius = 8, color = 0x88ccff, duration = 0.6)  // expanding flat ring on ground + faint expanding dome
  damageNumber(pos, amount, opts = {})  // opts: crit=false, color='#ffffff', heal=false. DOM div in #damage-layer, projected to screen each frame, floats up, fades, crit bigger & gold
  flash(color = '#cfe8ff', intensity = 0.6, duration = 0.25)   // uses DOM #flash overlay opacity
  shake(intensity = 0.3, duration = 0.3)   // stacks; decays
  getShakeOffset()   // -> THREE.Vector3 (reused) to add to camera position
  dust(pos, count = 12)       // brownish puffs
  iceShatter(pos, count = 25) // light-blue shards that tumble and fall
  rockDebris(pos, count = 20) // grey chunks
  embers(pos, count = 10)     // orange rising sparks
  electricAura(object3D, duration = 0.5)  // small crackling arcs around an object (short random bolts near it)
  setRain(intensity)          // 0..1. Rain = LineSegments of ~4000 streaks in a 60x40x60 box that follows the camera; opacity/visible count by intensity
  groundDecal(pos, radius, color, duration)  // scorch mark that fades
  clear()                     // remove all transient effects
}
```
All particle systems pooled where reasonable (use a few large THREE.Points/InstancedMesh pools rather than one mesh per particle).

## js/world/world.js
```
export class World {
  constructor(ctx)        // available: ctx.scene, ctx.renderer, ctx.camera, ctx.effects, ctx.audio
  build()                 // creates everything below
  getHeight(x, z)         // deterministic terrain height, cheap (same function used to build the mesh)
  getNormal(x, z)         // approx terrain normal via finite differences (Vector3, reused)
  resolveCollision(pos, radius)  // mutates pos (Vector3): push out of circle colliders; clamp horizontal distance from origin to <= this.playRadius
  colliders               // array of { x, z, r }
  playRadius = 95
  arenaRadius = 32        // flattened central plateau around origin
  spawnPoints             // array of 12 Vector3 on ring radius ~70 (y = ground height), avoid colliders
  altarPosition           // Vector3(0, h, 0)
  update(dt)              // animate water, clouds, grass wind uniform, brazier flicker, sky, random storm lightning; keep shadow light centered on ctx.player.position if ctx.player exists
  setStorm(level)         // 0..1: darker sky, denser fog, more frequent distant lightning, calls ctx.effects.setRain and ctx.audio.setStorm
  stormFlash()            // trigger a distant sky lightning: bolt from sky to a far point, brief sky/hemisphere brighten, delayed thunder sound
}
```
World content (make it rich):
- **Terrain**: PlaneGeometry 500x500, 256x256 segments, rotated flat. Height = fbm noise (gentle hills ±4),
  smoothly flattened to ~0.3 inside arenaRadius (smoothstep between r 28..40), rising mountains beyond r 110
  (height += pow((r-110)/40, 2) * 25 with extra noise), a lake basin centered (55, -45) radius 18 dipping to -3.
  Vertex colors: grass greens (varied by noise), dark dirt paths, rock grey on steep slopes (normal.y < 0.8),
  snow white above height 18. MeshStandardMaterial({vertexColors, roughness 0.95}), receiveShadow.
- **Water**: lake plane at y = -1.0 with custom ShaderMaterial or MeshStandardMaterial + animated normal-ish
  vertex waves, dark blue-teal, transparent 0.85, reflective-looking highlights.
- **Sky**: large sphere (radius 900, BackSide) with ShaderMaterial vertical gradient (storm: deep indigo top
  #0b1020 → slate horizon #3a4660), procedural stars faint, uniform `flash` to brighten on lightning.
  Scene fog: FogExp2 color matching horizon, density 0.008 (more with storm).
- **Clouds**: ~40 large billboard sprites with a canvas-drawn soft cloud texture, dark grey, slowly drifting/rotating at height 90-140.
- **Lights**: HemisphereLight (sky #8899bb, ground #2a2a1a, 0.6), DirectionalLight "moon" (#cfd8ff, 1.4) with
  shadows (2048 map, ortho camera ±50, follows player), AmbientLight small.
- **Runestone Circle of Odin** at the arena center: 12 standing stones (rough BoxGeometry, vertex-jittered, ~4m tall)
  in a ring of radius 22, each with emissive blue glowing runes (canvas texture of Elder Futhark runes ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃ drawn on a stone texture, emissiveMap).
  A central altar: stacked stone slabs with a glowing rune disk on top and a slowly rotating floating
  Valknut-like triangle symbol (three interlocked triangle frames, emissive gold). Colliders for each stone and the altar.
- **Braziers**: 4 iron braziers on the circle (at 45°, 135°, ...) radius 26 with animated fire (additive cone sprites flicker)
  and a PointLight each (orange, flicker intensity) — these are 4 of the max 6 point lights.
- **Bifröst**: a huge translucent rainbow arc (TubeGeometry along a big curve from the sky down to near the
  circle edge at (0, 0, -30)), ShaderMaterial with flowing rainbow bands, additive, slowly animating. Landmark only.
- **Vegetation**: InstancedMesh pine trees (~350: trunk cylinder + 3 stacked cones, dark greens with variance) scattered
  in r 40..105 avoiding the lake and paths; InstancedMesh rocks (~180 dodecahedrons, flattened/scaled, grey);
  InstancedMesh grass tufts (~6000 small crossed planes or thin cones) in r 5..60 with a wind sway in a custom
  onBeforeCompile vertex shader or simple ShaderMaterial (uniform time). Trees and big rocks add colliders.
- **Ruins**: a broken Viking longhouse frame (wooden posts and crossbeams, partial roof planks, carved dragon head on a beam end) at (-45, ?, 30);
  a few fallen pillars; a giant dead tree (gnarled trunk from twisted cylinders/tubes) far at (-70, ?, -60) as Yggdrasil's root silhouette.
- Shadow casting: trees, stones, characters cast; terrain receives.

## js/entities/thorModel.js
```
export function createThorModel()   // returns { group, parts, materials }
//   group: THREE.Group, feet at y=0, facing +Z, total height ~2.2
//   parts: { root, hips, torso, chest, neck, head, jaw, beard, hair, cloak, shoulderL, shoulderR,
//            upperArmL, upperArmR, forearmL, forearmR, handL, handR, thighL, thighR, shinL, shinR, footL, footR,
//            belt, buckle, handSocketR }   (all Object3D; joints are pivot Groups so rotating them bends limbs naturally)
//   parts.handSocketR: empty Object3D in the right hand where the hammer is attached; hammer handle should align with local Y.
//   materials: { skin, hair, chainmail, leather, iron, cloth, cloak, fur, gold, buckleGlow (emissive), eyes (emissive) }
export function createMjolnir()     // returns THREE.Group; origin at the grip, handle along +Y (handle ~0.45 long), head ~0.45 x 0.28 x 0.28 at the top,
//   iron-grey metal with engraved Norse knotwork/runes (canvas texture + emissiveMap glowing pale blue), leather-wrapped handle,
//   a small pommel and a leather wrist loop. Has userData.runeMaterial so code can raise emissiveIntensity when charged.
export class ThorAnimator {
  constructor(parts)
  update(dt, s)   // s = { speed (0 idle .. 1 run .. 1.4 sprint), grounded, vy, action, actionT (0..1), hammerHeld, flying, time }
}
```
Model detail: muscular proportions with capsules/cylinders/spheres (CapsuleGeometry), red-orange hair (several
long strands/locks hanging behind), thick braided beard (a stack of tapering segments), eyes with faint blue glow,
nose, brow ridge; chainmail tunic (canvas ring-pattern texture, metalness 0.7) to mid-thigh with leather skirt flaps;
Megingjörð belt: wide leather band with a big gold knotwork buckle that glows (emissive) ; iron gauntlets (Járngreipr) dark iron with rivets;
fur trim on shoulders; arm rings (gold); dark-blue cloak = a segmented PlaneGeometry (8x12 segs) hanging from shoulders,
whose vertices sway in update() based on speed/time (cloak flutter); leather trousers, cross-gartered fur boots.
Animator actions (action string, actionT runs 0→1):
`'none'` locomotion only (idle breathing + arm sway, walk/run cycle with leg swing, knee bend, arm counter-swing, torso lean by speed, bob),
`'attack1'` horizontal right-to-left swing, `'attack2'` backhand left-to-right swing, `'attack3'` overhead two-handed smash (jump-ish),
`'throw'` wind-up and overhand throw, `'catch'` arm extends then absorbs, `'slam'` leap pose then downward smash,
`'lightning'` raise hammer to the sky (arm straight up, head up), `'ultimate'` rise with both arms out then hammer up,
`'dodge'` forward roll (rotate root around X a full turn), `'hurt'` flinch back, `'dead'` fall to knees then onto back,
`'jump'`/airborne pose when !grounded (legs tucked). Blend smoothly between poses (damp joint rotations).

## js/entities/player.js
```
export class Player {
  constructor(ctx)     // available: scene, camera, renderer, audio, input, effects, world, hud, hammer
  position             // Vector3 (=== this.group.position)
  velocity             // Vector3
  yaw                  // facing
  radius = 0.6; height = 2.2
  hp, maxHp = 100, stamina, maxStamina = 100, thunder, maxThunder = 100
  alive = true
  handSocket           // parts.handSocketR from the model (hammer attaches here)
  get hammerHeld()     // ctx.hammer.state === 'held'
  comboHits, comboTimer   // hit-chain counter shown by HUD; resets 3 s after last hit
  reset()              // full hp/stamina, thunder 0, alive, position (0, h, 8), facing -Z toward altar... (yaw = Math.PI), hammer re-attached
  update(dt)
  updateCamera(dt)
  takeDamage(amount, fromPos)   // ignored while invulnerable (dodge i-frames, ultimate, post-hit 0.5s); knockback away from fromPos; hurt anim; audio 'hurt'; effects.flash('#ff3030',0.35); shake; HUD; on hp<=0 -> alive=false, 'dead' anim, ctx.game.onPlayerDeath() after 2s
  heal(n); addThunder(n)
  registerHit(damage)  // called by anyone when Thor damages an enemy: addThunder(damage * 0.25), comboHits++, comboTimer = 3
  onHammerCaught()     // play 'catch' anim + audio + sparks
  getAbilityStates()   // [{ key:'E', name:'Lightning Call', cost:30, cdFrac (0..1 remaining), ready }, {key:'Q', name:'Thunder Slam', cost:25,...}, {key:'R', name:"Wrath of Asgard", cost:100,...}, {key:'C', name:'Dodge Roll', cost: 25 (stamina),...}]
}
```
Controls & mechanics:
- Mouse (pointer lock) orbits camera: yaw sensitivity 0.0025, pitch clamped [-0.35, 1.1]. Wheel zooms distance 4..12 (default 7).
  Camera: positioned behind/above player at orbit angles, looks at player.position + (0, 1.8, 0); shoulder offset 0.6 to the right;
  keep camera above terrain (height + 0.5); smooth follow (damp); add ctx.effects.getShakeOffset(). FOV widens slightly when sprinting.
- WASD movement relative to camera yaw; walk speed 7, sprint (ShiftLeft, costs 18 stamina/s) 11. Thor turns smoothly toward move direction
  (dampAngle). While attacking, Thor faces the camera forward direction. Gravity -28; Space jump (vy 11); land detection with terrain;
  'land' sound + dust when falling fast. Stamina regenerates 22/s after 0.8 s without use. Footstep sounds by gait phase.
- Use ctx.world.resolveCollision(position, radius) every frame; also push out of alive enemies (simple circle separation).
- **LMB**: 3-hit melee combo (attack1 → attack2 → attack3 if clicked within the combo window). Hit frames at actionT ≈ 0.45:
  damage 18 / 22 / 40, cone in front (range 3.2, 3.2, 4.0; angle 100°), knockback 6/6/14; attack3 also does a small shockwave
  (radius 4) + lightning sparks + shake. Durations 0.42/0.42/0.7 s. If hammer is not held: punches, damage 8, range 2.2.
  Each enemy hit: e.takeDamage(dmg, {knockback, stun: 0.25, source:'melee'}), this.registerHit(dmg), effects.sparks at the hit point,
  audio 'hit', brief hitstop: ctx.game.setTimeScale(0.05, 0.05).
- **RMB**: if hammer held → throw toward the camera aim point (raycast from camera center forward 60 units; aim at first
  enemy close to the ray (within 2.5 units) or the far point) with 'throw' anim (release at actionT 0.5).
  If hammer flying → ctx.hammer.recall().
- **E — Lightning Call** (30 thunder, cooldown 6 s, requires hammer held): 'lightning' anim; after 0.35 s strike up to 6 nearest enemies
  within 28 units: ctx.effects.lightningBolt(sky point above enemy +40y, enemy chest) each, 45 damage, stun 1.0, audio 'lightning' + 'thunder',
  flash, shake, also a bolt from the sky into Mjölnir. If no enemies, still strike 3 random points nearby (feels good).
- **Q — Thunder Slam** (25 thunder, cooldown 8 s): leap up (vy 13) and forward, then slam down fast; on landing: shockwave radius 9,
  damage 55 scaled by falloff (1 → 0.5 at edge), knockback 18 outward, stun 1.2, rockDebris, dust, shake 0.8, 'slam' audio, groundDecal.
- **R — Wrath of Asgard** (requires full 100 thunder): 5 s ultimate. Thor rises to 6 m and hovers (invulnerable), storm intensifies
  (world.setStorm(1) temporarily), every 0.25 s a lightning bolt hits a random enemy within 35 (60 dmg) or random ground point;
  electricAura on Thor; ends with a giant shockwave (radius 14, 80 dmg). Drains thunder over the duration. Then descend.
- **C or AltLeft — Dodge Roll**: 25 stamina, cooldown 0.6 s, 0.45 s roll in move direction (or facing) at speed 16, i-frames.
- Thunder slowly decays 1/s when > 0 out of combat (no hit for 6 s). Buckle glow + hammer rune glow intensity follow thunder/maxThunder.
- When thunder is full, small random sparks around Thor.

## js/entities/hammer.js
```
export class Hammer {
  constructor(ctx)     // available: scene, camera, audio, input, effects, world, hud. NOT player/enemies (use lazily).
  mesh                 // THREE.Group from createMjolnir() (import from './thorModel.js')
  state                // 'held' | 'flying' | 'returning'
  attachTo(object3D)   // parent mesh to the socket with zero local transform, state='held'
  throw(origin, direction)   // detach to scene at origin (world), velocity = direction * 42, state 'flying', audio 'throw'
  recall()             // if flying -> 'returning'
  update(dt)
  reset()              // re-attach to ctx.player.handSocket
}
```
Flying: spins fast around its local X axis, flies straight; after 32 units traveled or 1.1 s, or hitting terrain
(y < getHeight + 0.3), auto-return (if it hit terrain: stop 0.25 s with dust + sparks, then return).
Returning: homes in on ctx.player's hand world position (handSocket.getWorldPosition) with speed ramping 20 → 55 and
slight curved path; when within 1.0 → ctx.hammer.attachTo(ctx.player.handSocket) and ctx.player.onHammerCaught().
Hits during flying and returning: enemies within 1.6 of the hammer (ctx.enemies.getInRadius(pos, 1.6)), each enemy at most once per
flight leg (Set reset when state changes); damage 35 (flying) / 28 (returning), knockback along velocity 10, stun 0.6, source 'hammer';
ctx.player.registerHit(dmg); sparks; audio 'hit'. Trail: a fading ribbon or chain of additive sprites following the head; constant small
electric sparks (ctx.effects.sparks with low count) while in the air; looping 'hammerSpin' sound every 0.15 s.

## js/entities/enemyBase.js
```
export class EnemyBase {
  constructor(ctx, opts)  // opts: { type, maxHp, radius, height, speed, damage, score, isBoss=false }
  ctx; type; group (THREE.Group, added to ctx.scene by constructor); position (=== group.position); velocity (Vector3)
  hp; maxHp; radius; height; speed; damage; score; isBoss
  alive = true          // false as soon as hp <= 0 (dying)
  dead = false          // true when fully removed (manager drops it)
  stunTimer = 0; attackCooldown = 0; state = 'chase'; stateTime = 0
  hitFlashMeshes        // array of meshes whose material.emissive flashes white on hit (subclass pushes into it)
  healthBar             // small billboard (two Sprites or planes: dark back + colored fill) above head at height+0.5, hidden for boss (HUD shows boss bar), shown only after first damage
  takeDamage(amount, { knockback = null, stun = 0, source = '' } = {})  // returns damage dealt; if !alive return 0.
        // applies hp, hit flash 0.12 s, velocity += knockback (bosses take 15% knockback), stunTimer = max(stunTimer, stun * (isBoss?0.2:1)),
        // ctx.effects.damageNumber(chest pos, amount, {crit: amount >= 45}), ctx.audio.play('enemyHurt', {position}),
        // if hp <= 0: alive=false, this.onDeath(), ctx.enemies.handleKill(this)
  update(dt)            // common: timers, flash decay, knockback velocity friction (damp to 0), gravity/ground snap to ctx.world.getHeight,
                        // ctx.world.resolveCollision(position, radius), health bar billboard, dying animation (sink 1.5 units and fade over 1.5 s then dispose & dead=true).
                        // If alive && stunTimer<=0 → this.think(dt) (subclass AI). Subclasses override think(dt) and optionally animate(dt).
  think(dt) {}          // override
  animate(dt) {}        // override: procedural limb animation; called every frame while alive
  onDeath() {}          // override for special effects (default: ctx.audio.play('enemyDie'))
  faceTowards(targetPos, dt, turnSpeed = 8)   // damps group.rotation.y toward target
  distanceToPlayer()    // horizontal
  moveTowards(targetPos, speed, dt)           // sets horizontal movement this frame (adds to position), faces target
  dispose()             // remove from scene, dispose geometries/materials
}
export function makeTelegraph(ctx, pos, radius, duration, color = 0xff3322)  // flat ring+fill circle on the ground that pulses and fills over duration, auto removes; returns object { mesh, done }
export function enemyMaterial(color, opts)   // helper: MeshStandardMaterial with emissive black (for hit flash) and given props; each enemy gets its own material instances
```

## js/entities/enemies.js
```
import { EnemyBase, makeTelegraph, enemyMaterial } from './enemyBase.js';
import { Hrungnir } from './boss.js';
export class Draugr extends EnemyBase      // type 'draugr'
export class FrostWolf extends EnemyBase   // type 'wolf'
export class FrostGiant extends EnemyBase  // type 'giant'
export class EnemyManager {
  constructor(ctx)            // available: everything except pickups
  list                        // array of all enemies (alive and dying)
  projectiles                 // ice boulders, frost bolts, whetstone shards
  spawn(type, position)       // 'draugr' | 'wolf' | 'giant' | 'boss' → creates, rising-from-ground spawn effect (dust/ice), returns enemy
  update(dt)                  // update enemies & projectiles; remove dead
  getInRadius(pos, r)         // alive enemies whose horizontal distance - e.radius <= r
  getNearest(pos, maxDist)    // nearest alive enemy or null
  aliveCount()
  spawnProjectile(opts)       // { kind:'iceBoulder'|'frostBolt'|'whetstone', from, to (target point), speed, damage, arcHeight, radius } — lobbed (parabola) or straight;
                              // hits player when within radius+player.radius → ctx.player.takeDamage(damage, pos); explodes on ground: iceShatter/rockDebris, small AoE (2.5) damage
  handleKill(enemy)           // ctx.game.addScore(enemy.score); 35% chance mead, 30% chance rune via ctx.pickups.spawn (boss: guaranteed several); if enemy.isBoss → ctx.game.onBossDefeated()
  clearAll()
  boss                        // reference to current boss or null
}
```
Enemy designs (procedural, detailed, each with idle/walk/attack procedural animation):
- **Draugr** (undead Viking warrior): hp 60, speed 3.6, damage 12, radius 0.55, height 2.0, score 100. Gaunt pale blue-grey-green skin,
  sunken skull face with glowing icy-blue eyes (emissive small spheres), tattered dark cloth tunic, rusty broken helmet with nasal guard,
  round wooden shield with faded painted pattern on left arm, notched rusty sword in right. Shambling walk with head tilt.
  AI: chase; within 2.2 → windup 0.5 s (raise sword, eyes brighten) → swing (hit if player within 2.6 & in front 120°) → recover 0.7 s.
- **Frost Wolf**: hp 35, speed 8.5, damage 9, radius 0.6, height 1.1, score 80. White-blue fur (layered boxes/cones), icy mane spikes,
  glowing pale eyes, frosty breath particles. Four-legged gallop animation, tail. AI: circle-strafe around player at 6–8 units for 1–2.5 s,
  then lunge (crouch 0.35 s telegraph, leap at 16 units/s toward player, bite on contact), then retreat. Howl sound on spawn.
- **Frost Giant (Jötunn)**: hp 260, speed 2.4, damage 26, radius 1.4, height 5.0, score 400. Huge icy-blue skin, ice crystal shards
  growing from shoulders and back (cones, emissive cyan), long frosted white beard, loincloth of furs, ice-crusted club (tree trunk with ice).
  Heavy stomping walk with shake when near. AI: if player within 4.5 → overhead club smash: telegraph circle radius 3.5 in front for 0.9 s,
  then impact: damage in circle, shockwave, iceShatter, shake. If player 10–30 away and cooldown ready (every 6 s) → rip ice boulder
  and throw (projectile iceBoulder lobbed, 0.8 s windup). Takes only 50% knockback.
Wave spawn: enemies spawn at given position with a 0.8 s rise-from-ground (start 2 units below and rise), invulnerable while rising.

## js/entities/boss.js
```
import { EnemyBase, makeTelegraph, enemyMaterial } from './enemyBase.js';
export class Hrungnir extends EnemyBase   // type 'boss', isBoss true, name 'Hrungnir, the Stone-Hearted'
```
hp 2600, speed 2.8, damage 30, radius 2.6, height 9, score 5000. Gigantic stone giant: body of large jittered rock chunks
(dodecahedrons/boxes with flatShading, grey-brown with moss tint), head of stone with glowing ember-orange eyes and a cracked jaw,
the **three-cornered stone heart** visible in a cracked chest cavity (a glowing triangular prism, emissive orange-red, pulsing — it
pulses faster as hp drops), carrying a giant **whetstone** (long grey hone stone) as weapon and a stone shield on the other arm.
Floating small rocks orbiting him. Each step: shake + dust + 'rockImpact'. On spawn: dramatic rise from ground, 'bossRoar', ctx.hud.setBoss(this).
Phases by hp: P1 (>66%), P2 (66–33%), P3 (<33%, enraged: faster attacks, red-hot heart, embers).
Attacks (choose by distance and cooldowns, always telegraphed):
1. **Whetstone Smash**: windup 1.1 s (P3: 0.7), telegraph circle radius 5 in front, then smash: 40 dmg, shockwave, rockDebris, big shake.
2. **Ground Spikes**: telegraph 6–10 circles (radius 2) around the player in rings, after 1.2 s stone spikes (cones) erupt from each (30 dmg each, if player inside), then sink.
3. **Whetstone Hurl**: at range > 12: windup 1.0 s, throws a whetstone projectile (spawnProjectile kind 'whetstone', lobbed, 35 dmg, explodes AoE 3.5).
4. **Stone Stomp Wave**: P2+: jump and land → three expanding shockwave rings (outward over 1.5 s); player hit if within ring band (radius ± 0.8) and grounded (jumping avoids it!) 25 dmg each.
5. **Summon**: at 66% and 33% hp once each: roar, spawn 4 draugr + 2 wolves via ctx.enemies.spawn around him.
On death: collapse into rock chunks (pieces fly outward with gravity), heart cracks with a big flash, rockDebris, giant shockwave,
'bossRoar' then 'slam', and ctx.hud.setBoss(null) (handled after kill). Score added via manager.

## js/entities/pickups.js
```
export class PickupManager {
  constructor(ctx)
  spawn(type, position)  // 'mead' (drinking horn: curved tapering horn of cones with gold rim, honey-colored liquid top, warm glow) → heals 25
                         // 'rune' (glowing blue rune shard: octahedron + inner rune sprite, cyan glow) → +20 thunder
  update(dt)             // pops up from enemy position with small arc, then bob + spin, glow pulse; magnet toward player within 4.5; collect within 1.3:
                         // apply effect (ctx.player.heal / addThunder), ctx.audio.play('pickup' or 'heal'), ctx.effects.sparks, ctx.effects.damageNumber(pos, amount, {heal:true, color})
                         // despawn after 25 s (blink during last 4 s)
  clear()
}
```

## js/ui/hud.js
```
export class HUD {
  constructor(ctx)      // available: scene, camera, renderer, audio, input, effects, world, game
  update(dt)            // reads ctx.player (hp, stamina, thunder, hammerHeld, comboHits, getAbilityStates()), ctx.game (wave, score), ctx.enemies.aliveCount(); smooth bar animation (with delayed "damage" ghost bar for hp); minimap
  message(text, duration = 2.5, big = false)   // center banner with fade in/out; queue messages
  showScreen(name)      // 'loading' | 'menu' | 'pause' | 'gameover' | 'victory' | null. Shows exactly that screen (or none). #hud visible only when name is null or 'pause'.
  setBoss(enemy|null)   // show/hide #boss-bar with enemy.name, update fill from enemy.hp/maxHp in update()
  setFinalScore(score, stats) // fill #final-score/#victory-score and stats text (kills, time)
}
```
Minimap (#minimap canvas 200x200, circular, rotates so player's camera forward is up): shows radius 60 around player; runestone circle,
enemies as red dots (giants bigger, boss large pulsing), pickups as gold/cyan dots, hammer as a white dot when thrown, player as a blue arrow.

## index.html — DOM ids/classes (exact)
- `<canvas id="game">` fills window (renderer uses it).
- `#hud` wrapper (top-level HUD overlay, pointer-events none):
  - bottom-left vitals: `#portrait` (small circular canvas-free CSS badge with ᚦ rune), `#hp-bar` > `#hp-ghost` + `#hp-fill`, `#hp-text`;
    `#stamina-bar` > `#stamina-fill`; `#thunder-bar` > `#thunder-fill`, `#thunder-text` (glows/pulses when full: class `full` on `#thunder-bar`).
  - bottom-center `#abilities` with 4 `.ability` divs with `data-key="E" | "Q" | "R" | "C"`, each containing `.ab-icon` (unicode glyph: ⚡ / ᛉ / ᚦ / ➰ ),
    `.ab-key`, `.ab-name`, `.ab-cd` (dark overlay whose height% = cdFrac), and class `unavailable` when not affordable/ready.
  - `#hammer-status` text under abilities.
  - top-center `#wave-info` > `#wave-text`, `#enemies-text`; top-right `#score-text`; right-middle `#combo` (> `#combo-count`, `#combo-label`).
  - `#boss-bar` (top-center below wave, hidden by default) > `#boss-name`, `#boss-track` > `#boss-ghost` + `#boss-fill`.
  - `#minimap` canvas (top-left, 200x200, round border with rune ring decoration).
  - `#crosshair` (small rune-style reticle in center).
  - `#message` center banner.
- `#damage-layer` (full-screen, pointer-events none) for damage numbers (class `dmg`, `dmg crit`, `dmg heal`).
- `#flash` full-screen overlay div (opacity animated by Effects).
- `#vignette` full-screen dark-edge overlay (red-tinted when hp low: class `low-hp`).
- Screens (full-screen centered panels, class `screen`, hidden by class `hidden`):
  `#loading-screen` (rune spinner + "Forging Midgard..."),
  `#menu-screen` (title "THUNDERBORN", subtitle "The Wrath of Thor", short story paragraph, `#start-btn` "Begin the Battle",
    controls table (WASD move, Shift sprint, Space jump, Mouse look, LMB hammer combo, RMB throw/recall Mjölnir, E Lightning Call, Q Thunder Slam, R Wrath of Asgard, C dodge, Esc pause)),
  `#pause-screen` (`#resume-btn`, `#restart-btn`), `#gameover-screen` ("Thor has fallen... Valhalla awaits", `#final-score`, `#final-stats`, `#retry-btn`),
  `#victory-screen` ("Hrungnir is slain! Midgard stands.", `#victory-score`, `#victory-stats`, `#play-again-btn`).
Styling: Norse look — dark slate/iron panels with gold (#d4a945) borders, knotwork-ish double borders, fonts via Google Fonts link
"Cinzel" (titles) and "Cinzel Decorative" (title) with serif fallback; HP bar red gradient, stamina green-gold, thunder electric blue with animated
shimmer; buttons with gold hover glow; responsive. Title has an animated lightning glow text-shadow.

## js/main.js — Game
- Renderer: antialias, `outputColorSpace = SRGBColorSpace`, `toneMapping = ACESFilmicToneMapping`, exposure 1.1, shadows PCFSoft, pixelRatio min(devicePixelRatio, 2). Resize handling.
- States: 'loading' → (after world built) 'menu' → 'playing' ⇄ 'paused' → 'gameover' | 'victory'.
- Start button: audio.init(), audio.startAmbience(), input.requestLock(), startGame(). Clicking canvas while playing and not locked → requestLock.
  Pointer lock lost while playing → pause. Esc toggles pause. Resume → requestLock.
- Waves (wave n starts with hud.message(`Wave n — <title>`, 3, true), audio.playMusicSting('waveStart'), world.setStorm(0.2 + n*0.15)):
  1 "The Dead Awaken": 6 draugr
  2 "Wolves of Winter": 5 draugr, 5 wolves
  3 "Jötnar March": 6 draugr, 4 wolves, 2 giants
  4 "The Frost Host": 8 draugr, 6 wolves, 3 giants
  5 "Hrungnir, the Stone-Hearted": boss + 4 draugr (music sting 'boss', world.setStorm(1))
  Enemies of a wave spawn in batches (max 10 alive at once; spawn the next as others die), at random world.spawnPoints with spread.
  Wave clears when all spawned and none alive → hud.message('Wave cleared!'), heal player 30, 5 s intermission (countdown in #enemies-text), next wave.
- addScore(n) multiplies by combo multiplier (1 + min(player.comboHits, 50)/50). Tracks kills, time.
- setTimeScale(s, duration): hitstop/slow-mo; boss death → slow-mo 0.25 for 2.5 s then victory screen after 4 s.
- onPlayerDeath → state 'gameover', exit pointer lock, show screen with stats.
- Restart: enemies.clearAll(), pickups.clear(), effects.clear(), player.reset(), hammer.reset(), score 0, wave 0, hud.setBoss(null), start wave 1 after 2 s.
- Menu: camera slowly orbits the runestone circle at radius 30 height 12 looking at the altar; world still animates.
- Expose `window.__game = game` for debugging. Catch errors in the loop and log them (don't kill the loop).
