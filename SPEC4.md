# SPEC4 — Creative villains + a far more powerful Thor

Binding contract for this upgrade. Three.js r160, ES modules, no build step.
Read SPEC.md (architecture) and SPEC3.md (villain rig factory) for context.

## Global rules (performance — MUST follow)
- NEVER create THREE lights (PointLight/SpotLight/…) at runtime or in enemy
  constructors. A new light forces every material in the scene to recompile
  (>1 s freeze). Use emissive materials (`toneMapped:false`, colour values > 1
  for bloom), sprites, and the existing `ctx.effects` API instead.
- No per-frame allocations in hot paths (reuse module-level `_tmp` vectors).
- Geometry/material templates shared at module level (create once, reuse for
  every instance); per-instance clone only materials you mutate (hit flash).
- Every effect uses the existing `ctx.effects` API: `sparks(pos,color,count,speed)`,
  `embers(pos,count)`, `lightningBolt(from,to,{color,width,duration,branches})`,
  `impactRing(pos,color)`, `shockwave(pos,radius,color,duration)`,
  `damageNumber(pos,amount,opts)`, `flash(color,intensity,duration)`,
  `shake(intensity,duration)`, `dust(pos,count)`, `iceShatter(pos,count)`,
  `rockDebris(pos,count)`, `electricAura(object3D,duration)`.

## Part A — three new villains (worker W9, new file `js/entities/enemies2.js`)

All extend `EnemyBase` (`js/entities/enemyBase.js`): call `super(ctx, {type, maxHp,
radius, height, speed, damage, score})`, build meshes under `this.group`, push
flashable meshes into `this.hitFlashMeshes`, implement `think(dt)` (AI, called
when alive and not stunned) and override `update(dt)` only via `super.update(dt)`
plus extra animation. Damage the player the same way `Draugr` in
`js/entities/enemies.js` does (read it and copy that pattern exactly).
Set `this.invulnerable = true` while untargetable; the manager's takeDamage
wrapper ignores hits while it is true. Original Norse-myth designs (not from any
existing game).

1. **Shadow Wraith** — `type: 'wraith'`, class `ShadowWraith`. maxHp 70, speed 6,
   damage 14, score 180, radius 0.6, height 2.4.
   Look: floating hooded spirit, no legs. Tattered cloak = open cone/cylinder
   with ragged bottom edge (jagged vertex offsets) in near-black with a deep
   purple emissive rim; 6–8 trailing ribbon strips that sway (animate vertices
   or rotate pivots with sin waves). Inside the hood: darkness + two piercing
   glowing eyes (small spheres, emissive 0xb070ff × 4, toneMapped false). Two
   long skeletal claw hands (thin elongated boxes/cones). Hovers 0.5 m above the
   ground and bobs. Semi-transparent shadow smoke: emit dark `sparks` trail.
   AI: drifts toward Thor; every 3.5–5 s it **blinks** — fades out (invulnerable,
   group.visible flicker / opacity), reappears 2–3 m BEHIND Thor (use
   `ctx.player.yaw`), purple `sparks` burst at both points, then a fast claw
   lunge (telegraph 0.35 s: eyes flare brighter). Melee range 1.8.
2. **Muspel Brute** — `type: 'brute'`, class `MuspelBrute`. maxHp 220, speed 3.4,
   damage 28, score 400, radius 1.1, height 3.2.
   Look: hulking fire-giant from Muspelheim, built with `createRig` from
   `js/entities/rigFactory.js` exactly like `FrostGiant` does in enemies.js
   (read and copy its rig setup; scale ~1.6). Charred black skin with glowing
   magma cracks (reuse the boss crack texture path
   `assets/villains/boss_cracks.png` as `skinEmissiveMap`, emissive 0xff4a10),
   horns (cones on the head bone via `rig.attach`), burning shoulders: emit
   `embers` every frame-ish from shoulders.
   AI: slow advance; **ground pound** (telegraph 0.8 s, ring decal or
   `impactRing` warning) dealing damage in radius 4 + `shockwave` orange;
   leaves **burning footprints** (small emissive orange quads on the ground,
   pooled, fade over 3 s, damage Thor 8/s if he stands in one).
   **On death it explodes**: after a 1.0 s swelling glow, radius 5 blast
   (damage 30 to Thor if inside), big orange `shockwave`, `embers`, `shake`.
3. **Nidhogg Wyrm** — `type: 'wyrm'`, class `NidhoggWyrm`. maxHp 260, speed 9
   (underground), damage 32, score 500, radius 1.2, height 2.5.
   Look: procedural armoured serpent, 14 segments (shared geometry): each
   segment a slightly flattened sphere/dodecahedron with dorsal spike (cone),
   dark green-black scale colour with sickly green emissive between plates;
   head segment larger with jaw (two halves that open), 4 fangs, glowing
   green eyes. Body follows the head along a recorded path (segment i trails
   the head's past positions) — sinuous, never rigid.
   AI cycle: **burrowed** (invulnerable, segments hidden below ground, a moving
   `dust` + `rockDebris` trail on the surface shows where it is) chases Thor →
   at 3 m stops, **telegraph** 0.9 s (green `impactRing` + rumble `shake`)
   → **erupts** in an arc out of the ground (head rises ~5 m then dives back),
   damaging Thor in radius 2.5 at the eruption point → **exposed** 3.5 s on the
   surface, coiling and snapping (bite range 3) — vulnerable here → burrows
   again. Hit flash on all segments.

Integration (W9 also owns these edits):
- `js/entities/enemies.js` `EnemyManager.spawn`: add `'wraith'`, `'brute'`,
  `'wyrm'` (import classes from `./enemies2.js`). Do not change other types.
- `js/main.js` `WAVES`: add the new types: wave 2 + 2 wraiths; wave 3 + 1 wyrm,
  + 2 wraiths; wave 4 + 2 brutes, + 1 wyrm, + 3 wraiths. Also add the new
  classes to the villain pre-warm list in main.js (`const warm = [...]`).

## Part B — Thor, God of Thunder, far more powerful (worker W10)

Files: `js/entities/player.js`, `js/entities/hammer.js`, `js/ui/hud.js`,
`js/ui/touch.js`, `index.html` (HUD slot + touch button only).

1. Buff constants in player.js: melee damage ×1.7 (attack3 = 70); LIGHTNING
   damage 90, maxTargets 10, cooldown 4, cost 25, and **chain lightning**: every
   struck enemy arcs to up to 2 other enemies within 7 m for 50 % damage
   (`ctx.effects.lightningBolt` between them). SLAM damage 120, radius 12,
   cooldown 6. ULTIMATE boltDamage 120, finalRadius 20, finalDamage 220.
   Thunder gain from hits ×1.5.
2. **Combo finisher**: attack3 also releases a thunder shockwave
   (`shockwave` blue, radius 5, 35 damage + knockback to all enemies in radius).
3. **Hammer throw** (hammer.js): damage ×2, the hammer **pierces** (keeps flying
   through enemies, hits each once per throw) and each hit arcs a small
   lightning bolt to the nearest other enemy within 6 m (25 damage).
4. **NEW ability — Godstorm** (key **F**, touch button "GODSTORM", HUD slot F):
   cost 50 thunder, cooldown 25 s, lasts 12 s. While active:
   - Thor is wreathed in lightning: `electricAura` on Thor's model refreshed
     each 0.4 s, crackling `sparks` at the hammer, Thor's eyes glow (small
     emissive blue-white spheres attached to the head — NO lights).
   - Every 0.45 s a lightning arc leaps from Thor to the nearest enemy within
     12 m: 40 damage, short stun 0.3.
   - Move speed ×1.35, melee damage ×1.6, incoming damage ×0.4.
   - On activation: Thor raises the hammer (use the existing lightning-call
     action/animation), sky bolt strikes Thor, `flash` (≤0.35), `shockwave`
     radius 10 dealing 60 damage, `shake`.
   - HUD: F slot with cooldown sweep like the others; a subtle blue screen
     vignette while active is optional (CSS only).

All numbers live as named constants at the top of the files.
