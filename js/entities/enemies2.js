// js/entities/enemies2.js
// SPEC4 Part A — three new villains:
//   ShadowWraith ('wraith') — blinking hooded shadow spirit with claw lunge.
//   MuspelBrute  ('brute')  — rig-based Muspelheim fire giant: ground pound,
//                             burning footprints, death explosion.
//   NidhoggWyrm  ('wyrm')   — burrowing serpent: 14 shared-geometry segments,
//                             path-following body, burrow/erupt/exposed cycle.
// All extend EnemyBase. No runtime lights (SPEC4 global rule): glow comes from
// emissive materials (toneMapped false) and the ctx.effects API.

import * as THREE from 'three';
import { EnemyBase, makeTelegraph, enemyMaterial } from './enemyBase.js';
import { createRig, rigAssetsReady } from './rigFactory.js';

// ---------------------------------------------------------------------------
// Shared helpers (module-private copies of the enemies.js patterns).
// ---------------------------------------------------------------------------

const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();

function rand(a, b) {
  return a + Math.random() * (b - a);
}

/** Horizontal (XZ) distance between two positions. */
function horizDist(a, b) {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * Guards rig-based spawns: rigFactory assets must be loaded before a
 * MuspelBrute is created (no silent procedural fallback).
 */
function assertRigAssets(who) {
  if (!rigAssetsReady()) {
    throw new Error(
      who +
        ' spawn requires the villain rig assets (assets/thor/ body, hair, outfit parts and anim/thor_anims.glb). ' +
        'loadRigAssets() has not completed or failed — check the loading screen / console for missing files.'
    );
  }
}

/**
 * Marks a material's base emissive so the enemyBase hit-flash restore logic
 * returns to it instead of black.
 */
function rememberBaseEmissive(mat) {
  if (mat && mat.emissive) {
    mat.userData = mat.userData || {};
    mat.userData.baseEmissive = mat.emissive.clone();
  }
  return mat;
}

/**
 * Registers a mesh (and its material) for the white hit-flash. Materials are
 * cloned per-enemy so flashing never leaks between instances.
 */
function registerFlashMesh(mesh) {
  if (Array.isArray(mesh.material)) {
    mesh.material = mesh.material.map((m) => m.clone());
    mesh.material.forEach(rememberBaseEmissive);
  } else if (mesh.material) {
    mesh.material = mesh.material.clone();
    rememberBaseEmissive(mesh.material);
  }
  return mesh;
}

/**
 * Sets mat.opacity and remembers it as the base opacity so the dying fade in
 * enemyBase multiplies from the right value.
 */
function setBaseOpacity(mat, opacity) {
  mat.transparent = true;
  mat.opacity = opacity;
  mat.userData = mat.userData || {};
  mat.userData.baseOpacity = opacity;
  return mat;
}

/**
 * Registers every rig mesh for the white hit-flash. Rig materials are already
 * cloned per instance by rigFactory; we only remember their base emissive.
 */
function registerRigFlash(enemy, rig) {
  for (const mesh of rig.meshes) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) rememberBaseEmissive(m);
    enemy.hitFlashMeshes.push(mesh);
  }
}

/**
 * Detaches and disposes an enemy's rig. The rig's geometries are SHARED with
 * the rigFactory template, so the rig group must be removed from the enemy
 * group before the generic dispose traversal runs (otherwise the template
 * geometry would be disposed and every future clone would break).
 */
function disposeRig(enemy) {
  if (!enemy.rig) return;
  enemy.rig.dispose();
  if (enemy.rig.group.parent) {
    enemy.rig.group.parent.remove(enemy.rig.group);
  }
  enemy.rig = null;
}

// ===========================================================================
// Shadow Wraith — a blinking hooded spirit of the dark alfheim.
// ===========================================================================

// Shared geometries (module level, created once, reused by every instance).
let _wraithGeo = null;
function wraithGeometries() {
  if (_wraithGeo) return _wraithGeo;

  // Tattered cloak: open cone with a jagged bottom edge (per-vertex offsets).
  const cloak = new THREE.CylinderGeometry(0.16, 0.72, 1.7, 14, 5, true);
  const pos = cloak.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < -0.8) {
      // Bottom ring: ragged hem — random vertical + radial tear.
      pos.setY(i, y + rand(0.0, 0.34));
      pos.setX(i, pos.getX(i) * rand(0.82, 1.18));
      pos.setZ(i, pos.getZ(i) * rand(0.82, 1.18));
    }
  }
  pos.needsUpdate = true;
  cloak.computeVertexNormals();

  // Hood: pointed cone sitting on top of the cloak.
  const hood = new THREE.ConeGeometry(0.34, 0.62, 10);

  // Hood interior darkness (slightly smaller inverted cone, basic black).
  const hoodInner = new THREE.ConeGeometry(0.26, 0.5, 8);

  // Piercing eyes.
  const eye = new THREE.SphereGeometry(0.05, 8, 6);

  // Ribbon strip: narrow plane hanging from the cloak hem, pivot at top.
  const ribbon = new THREE.PlaneGeometry(0.14, 1.15, 1, 4);
  ribbon.translate(0, -0.575, 0); // pivot at the top edge

  // Skeletal claw: elongated tapered box + three finger cones.
  const clawArm = new THREE.BoxGeometry(0.05, 0.05, 0.55);
  clawArm.translate(0, 0, 0.27);
  const clawFinger = new THREE.ConeGeometry(0.022, 0.28, 5);
  clawFinger.rotateX(Math.PI / 2);
  clawFinger.translate(0, 0, 0.14);

  _wraithGeo = { cloak, hood, hoodInner, eye, ribbon, clawArm, clawFinger };
  return _wraithGeo;
}

export class ShadowWraith extends EnemyBase {
  constructor(ctx) {
    super(ctx, {
      type: 'wraith',
      maxHp: 70,
      radius: 0.6,
      height: 2.4,
      speed: 6,
      damage: 14,
      score: 180,
    });

    // AI states: 'chase' | 'fadeout' | 'fadein' | 'lungeTelegraph' | 'lunge' | 'recover'
    this.state = 'chase';
    this.stateTime = 0;
    this.blinkTimer = rand(3.5, 5.0);
    this.fadeAlpha = 1;          // 1 = fully visible, 0 = gone
    this.eyeFlare = 0;           // 0..1 extra eye brightness during telegraph
    this.lungeHitDone = false;
    this.bobPhase = Math.random() * Math.PI * 2;
    this.smokeTimer = 0;
    this.ribbonPhase = Math.random() * Math.PI * 2;

    this._build();
  }

  _build() {
    const geo = wraithGeometries();

    // --- Cloak (near-black, deep purple emissive rim, tattered hem) ---
    const cloakMat = enemyMaterial(0x0a0812, {
      emissive: 0x2a0a4a,
      emissiveIntensity: 0.9,
      roughness: 1.0,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    setBaseOpacity(cloakMat, 0.94);
    this.cloak = new THREE.Mesh(geo.cloak, cloakMat);
    this.cloak.position.y = 1.05;
    this.cloak.castShadow = true;
    this.group.add(this.cloak);
    registerFlashMesh(this.cloak);
    this.fadeMats = [this.cloak.material];

    // --- Hood + inner darkness ---
    const hoodMat = enemyMaterial(0x080610, {
      emissive: 0x1c0836,
      emissiveIntensity: 0.8,
      roughness: 1.0,
      side: THREE.DoubleSide,
    });
    setBaseOpacity(hoodMat, 0.96);
    const hood = new THREE.Mesh(geo.hood, hoodMat);
    hood.position.y = 2.05;
    hood.castShadow = true;
    this.group.add(hood);
    registerFlashMesh(hood);
    this.fadeMats.push(hood.material);

    const innerMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    setBaseOpacity(innerMat, 0.98);
    const hoodInner = new THREE.Mesh(geo.hoodInner, innerMat);
    hoodInner.position.set(0, 2.0, 0.06);
    this.group.add(hoodInner);
    this.fadeMats.push(innerMat);

    // --- Piercing eyes (emissive 0xb070ff x4, toneMapped false -> bloom) ---
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0x0a0a0a,
      emissive: 0xb070ff,
      emissiveIntensity: 4,
      roughness: 0.4,
      toneMapped: false,
    });
    rememberBaseEmissive(eyeMat);
    this.eyeMat = eyeMat;
    this.eyes = [];
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(geo.eye, eyeMat);
      eye.position.set(side * 0.09, 1.98, 0.24);
      this.group.add(eye);
      this.eyes.push(eye);
      this.fadeMats.push(eyeMat);
    }

    // --- Trailing ribbon strips (pivot rotation with sin waves) ---
    const ribbonMat = enemyMaterial(0x0c0a16, {
      emissive: 0x3a1066,
      emissiveIntensity: 0.7,
      roughness: 1.0,
      side: THREE.DoubleSide,
    });
    setBaseOpacity(ribbonMat, 0.85);
    this.ribbonMat = ribbonMat;
    this.ribbons = [];
    const ribbonCount = 7;
    for (let i = 0; i < ribbonCount; i++) {
      const a = (i / ribbonCount) * Math.PI * 2;
      const pivot = new THREE.Group();
      pivot.position.set(Math.sin(a) * 0.5, 0.62, Math.cos(a) * 0.5);
      const strip = new THREE.Mesh(geo.ribbon, ribbonMat);
      strip.rotation.y = a; // face outward-ish
      pivot.add(strip);
      pivot.userData.phase = (i / ribbonCount) * Math.PI * 2;
      this.group.add(pivot);
      this.ribbons.push(pivot);
    }
    this.fadeMats.push(ribbonMat);

    // --- Two long skeletal claw hands ---
    const clawMat = enemyMaterial(0x14101e, {
      emissive: 0x241040,
      emissiveIntensity: 0.6,
      roughness: 0.7,
    });
    setBaseOpacity(clawMat, 0.95);
    this.fadeMats.push(clawMat);
    this.claws = [];
    for (const side of [-1, 1]) {
      const hand = new THREE.Group();
      const arm = new THREE.Mesh(geo.clawArm, clawMat);
      hand.add(arm);
      registerFlashMesh(arm);
      for (let f = 0; f < 3; f++) {
        const finger = new THREE.Mesh(geo.clawFinger, clawMat);
        finger.position.set((f - 1) * 0.045, 0, 0.55);
        finger.rotation.y = (f - 1) * 0.22;
        hand.add(finger);
        registerFlashMesh(finger);
      }
      hand.position.set(side * 0.42, 1.15, 0.1);
      hand.rotation.set(0.25, side * 0.35, 0);
      this.group.add(hand);
      this.claws.push(hand);
    }
  }

  /** Applies the current fade alpha to every wraith material. */
  _applyFade() {
    const a = this.fadeAlpha;
    for (const mat of this.fadeMats) {
      const base = mat.userData && mat.userData.baseOpacity != null ? mat.userData.baseOpacity : 1;
      mat.opacity = base * a;
      mat.transparent = true;
    }
  }

  think(dt) {
    const player = this.ctx.player;
    if (!player || !player.position) return;
    // NOTE: stateTime is incremented by EnemyBase.update — do not double-count.

    switch (this.state) {
      case 'chase': {
        this.blinkTimer -= dt;
        this.moveTowards(player.position, this.speed, dt);
        // Hover: base gravity would snap us down; re-lift every frame.
        const groundY = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
        this.position.y = groundY + 0.5 + Math.sin(this.bobPhase) * 0.12;
        this.velocity.y = 0;
        // Blink when close enough to be threatening, or when the timer expires.
        const dist = this.distanceToPlayer();
        if (this.blinkTimer <= 0 && dist > 2.2) {
          this.state = 'fadeout';
          this.stateTime = 0;
          this.invulnerable = true;
        }
        // Melee swipe when right on top of Thor.
        if (dist <= 1.8 && this.attackCooldown <= 0) {
          this.state = 'lungeTelegraph';
          this.stateTime = 0;
          this.lungeHitDone = false;
        }
        break;
      }
      case 'fadeout': {
        // 0.3 s fade-out, then teleport behind Thor.
        this.fadeAlpha = Math.max(0, 1 - this.stateTime / 0.3);
        this._applyFade();
        if (this.stateTime >= 0.3) {
          const fx = Math.sin(player.yaw);
          const fz = Math.cos(player.yaw);
          const back = rand(2.0, 3.0);
          _tmpA.set(player.position.x - fx * back, this.position.y, player.position.z - fz * back);
          // Purple burst at the departure point.
          if (this.ctx.effects) {
            _tmpB.copy(this.position);
            _tmpB.y += 1.2;
            this.ctx.effects.sparks(_tmpB, 0xb070ff, 14, 5);
          }
          this.position.copy(_tmpA);
          const groundY = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
          this.position.y = groundY + 0.5;
          if (this.ctx.world && this.ctx.world.resolveCollision) {
            this.ctx.world.resolveCollision(this.position, this.radius);
          }
          // Purple burst at the arrival point + face Thor.
          if (this.ctx.effects) {
            _tmpB.copy(this.position);
            _tmpB.y += 1.2;
            this.ctx.effects.sparks(_tmpB, 0xb070ff, 14, 5);
          }
          this.faceTowards(player.position, 1, 30);
          this.state = 'fadein';
          this.stateTime = 0;
        }
        break;
      }
      case 'fadein': {
        // 0.35 s fade-in, then a fast claw lunge at Thor.
        this.fadeAlpha = Math.min(1, this.stateTime / 0.35);
        this._applyFade();
        this.moveTowards(player.position, this.speed * 0.6, dt);
        if (this.stateTime >= 0.35) {
          this.fadeAlpha = 1;
          this._applyFade();
          this.invulnerable = false;
          this.state = 'lungeTelegraph';
          this.stateTime = 0;
          this.lungeHitDone = false;
        }
        break;
      }
      case 'lungeTelegraph': {
        // 0.35 s telegraph: eyes flare brighter, face Thor.
        this.eyeFlare = Math.min(1, this.stateTime / 0.35);
        this.faceTowards(player.position, dt, 12);
        if (this.stateTime >= 0.35) {
          this.state = 'lunge';
          this.stateTime = 0;
          this.eyeFlare = 0;
          if (this.ctx.audio) this.ctx.audio.play('swing', { position: this.position });
        }
        break;
      }
      case 'lunge': {
        // Fast forward dash for 0.3 s; hit check mid-dash.
        const lungeSpeed = 14;
        _tmpA.set(
          Math.sin(this.group.rotation.y),
          0,
          Math.cos(this.group.rotation.y)
        );
        this.position.addScaledVector(_tmpA, lungeSpeed * dt);
        if (!this.lungeHitDone && this.stateTime >= 0.12) {
          this.lungeHitDone = true;
          if (horizDist(this.position, player.position) <= 1.8) {
            player.takeDamage(this.damage, this.position);
          }
        }
        if (this.stateTime >= 0.3) {
          this.state = 'recover';
          this.stateTime = 0;
        }
        break;
      }
      case 'recover': {
        if (this.stateTime >= 0.6) {
          this.state = 'chase';
          this.stateTime = 0;
          this.blinkTimer = rand(3.5, 5.0);
          this.attackCooldown = 1.0;
        }
        break;
      }
      default:
        this.state = 'chase';
        this.stateTime = 0;
    }
  }

  animate(dt) {
    // Hover bob (position.y is re-lifted in think; keep velocity clean).
    this.bobPhase += dt * 2.4;

    // Ribbon sway: pivot rotation with sin waves.
    this.ribbonPhase += dt;
    for (let i = 0; i < this.ribbons.length; i++) {
      const pivot = this.ribbons[i];
      const ph = pivot.userData.phase;
      pivot.rotation.x = Math.sin(this.ribbonPhase * 2.2 + ph) * 0.35;
      pivot.rotation.z = Math.cos(this.ribbonPhase * 1.7 + ph) * 0.25;
    }

    // Claw sway + lunge extension.
    const lungeK = this.state === 'lunge' ? 1 : 0;
    for (let i = 0; i < this.claws.length; i++) {
      const side = i === 0 ? -1 : 1;
      const claw = this.claws[i];
      claw.position.z = 0.1 + lungeK * 0.45;
      claw.rotation.x = 0.25 + Math.sin(this.ribbonPhase * 3 + i) * 0.15 - lungeK * 0.3;
      claw.position.y = 1.15 + Math.sin(this.bobPhase + side) * 0.05;
    }

    // Eye flare during telegraph (emissive intensity 4 -> 12).
    this.eyeMat.emissiveIntensity = 4 + this.eyeFlare * 8;

    // Semi-transparent shadow smoke: dark sparks trail while moving.
    this.smokeTimer -= dt;
    if (this.smokeTimer <= 0 && this.ctx.effects) {
      this.smokeTimer = 0.12;
      _tmpA.copy(this.position);
      _tmpA.y += 0.8;
      this.ctx.effects.sparks(_tmpA, 0x1a1026, 2, 1.2);
    }
  }

  onDeath() {
    if (this.ctx.audio) this.ctx.audio.play('enemyDie', { position: this.position });
    if (this.ctx.effects) {
      _tmpA.copy(this.position);
      _tmpA.y += 1.2;
      this.ctx.effects.sparks(_tmpA, 0xb070ff, 20, 6);
      this.ctx.effects.sparks(_tmpA, 0x2a1a3a, 14, 3);
    }
  }

  dispose() {
    // All geometries are module-level shared: detach nothing, just skip
    // disposing them by clearing the traversal targets' geometry refs.
    this.group.traverse((obj) => {
      if (obj.geometry) obj.geometry = null; // base dispose skips null geometry
    });
    super.dispose();
  }
}

// ===========================================================================
// Muspel Brute — hulking fire giant of Muspelheim (rig-based).
// ===========================================================================

// Shared footprint geometry (unit quad lying in XZ; scaled per footprint).
let _footprintGeo = null;
function footprintGeometry() {
  if (!_footprintGeo) {
    _footprintGeo = new THREE.PlaneGeometry(1, 1);
    _footprintGeo.rotateX(-Math.PI / 2);
  }
  return _footprintGeo;
}

export class MuspelBrute extends EnemyBase {
  constructor(ctx) {
    super(ctx, {
      type: 'brute',
      maxHp: 220,
      radius: 1.1,
      height: 3.2,
      speed: 3.4,
      damage: 28,
      score: 400,
    });

    assertRigAssets('MuspelBrute');

    // AI: 'chase' -> 'poundTelegraph' -> 'pound' -> 'recover' -> 'chase'
    this.poundCooldown = rand(2.5, 4.5);
    this.poundTelegraph = null;
    this.poundHitDone = false;
    this.attackPhase = null;

    // Burning footprints pool.
    this.footprints = [];
    this.footprintTimer = 0;
    this.footprintDamageTick = 0;

    // Death explosion state.
    this.exploded = false;
    this.dyingDuration = 1.8; // survive long enough for the 1.0 s swell + blast

    // Animation / FX state.
    this.currentAnim = null;
    this.hurtAnimTimer = 0;
    this.emberTimer = 0;
    this.walkPhase = Math.random() * Math.PI * 2;

    this._buildRig();
    this._buildHorns();
    this._buildFootprintPool();
  }

  /** Brutes are heavy: only 50% knockback. */
  takeDamage(amount, opts = {}) {
    if (opts && opts.knockback) {
      opts = { ...opts, knockback: opts.knockback.clone().multiplyScalar(0.5) };
    }
    const dealt = super.takeDamage(amount, opts);
    if (dealt > 0 && this.alive) {
      this._playHurtFlinch();
    }
    return dealt;
  }

  _playHurtFlinch() {
    if (!this.rig || !this.alive || this.attackPhase) return;
    this.rig.play('Hit_Knockback', { fade: 0.08 });
    this.hurtAnimTimer = 0.45;
  }

  _buildRig() {
    this.rig = createRig({
      key: 'brute',
      height: 3.2,
      parts: [
        'outfit/Male_Peasant_Legs.gltf',
        'outfit/Male_Peasant_Feet.gltf',
        // No tunic: bare charred torso.
      ],
      skinMap: null,
      skinColor: 0x1a1210, // charred black
      skinRoughness: 0.9,
      // Glowing magma cracks (shared boss crack texture).
      skinEmissiveMap: 'assets/villains/boss_cracks.png',
      skinEmissive: 0xff4a10,
      skinEmissiveIntensity: 1.6,
      clothMap: null,
      clothColor: 0x241512, // scorched leather
      hairColor: 0x1a0f0a,
      eyeGlow: { color: 0xff5a1a, intensity: 10, size: 0.045 },
      hideEyes: true,
      // Hulking: wider spine/clavicles, thicker arms (non-length axes).
      boneScale: {
        spine_03: [1.2, 1.2, 1],
        clavicle_l: [1.25, 1.25, 1],
        clavicle_r: [1.25, 1.25, 1],
        upperarm_l: [1.25, 1, 1.25],
        upperarm_r: [1.25, 1, 1.25],
        lowerarm_l: [1.2, 1, 1.2],
        lowerarm_r: [1.2, 1, 1.2],
      },
      // Slight forward stoop of a magma-bellied brute.
      boneRot: {
        spine_02: [0.12, 0, 0],
        neck_01: [0.1, 0, 0],
      },
    });

    this.group.add(this.rig.group);
    registerRigFlash(this, this.rig);

    this.rig.play('Walk_Loop', { fade: 0.0001, timeScale: 0.7 });
    this.currentAnim = 'Walk_Loop';
  }

  _buildHorns() {
    // Curved fire-black horns on the head bone (model-space attach).
    const hornMat = enemyMaterial(0x120a08, { roughness: 0.6, metalness: 0.2 });
    const hornGeo = new THREE.ConeGeometry(0.09, 0.5, 6);
    const horns = new THREE.Group();
    for (const side of [-1, 1]) {
      const horn = new THREE.Mesh(hornGeo, hornMat);
      horn.position.set(side * 0.18, 0.22, -0.02);
      horn.rotation.set(-0.5, 0, side * 0.55);
      horn.castShadow = true;
      horns.add(horn);
      registerFlashMesh(horn);
    }
    this.rig.attach('Head', horns, [0, 0.3, 0], [0, 0, 0]);
    this.hornMat = hornMat;
  }

  _buildFootprintPool() {
    // Pool of emissive orange quads on the ground; each fades over 3 s.
    const geo = footprintGeometry();
    for (let i = 0; i < 12; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff6a20,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      const quad = new THREE.Mesh(geo, mat);
      quad.scale.set(0.9, 1, 0.9);
      quad.visible = false;
      quad.renderOrder = 3;
      this.ctx.scene.add(quad);
      this.footprints.push({ mesh: quad, mat, life: 0, active: false });
    }
  }

  _spawnFootprint() {
    // Reuse the oldest footprint.
    let slot = this.footprints[0];
    for (const f of this.footprints) {
      if (!f.active) { slot = f; break; }
      if (f.life > slot.life) slot = f;
    }
    slot.active = true;
    slot.life = 3.0;
    slot.mesh.visible = true;
    const groundY = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
    slot.mesh.position.set(this.position.x, groundY + 0.05, this.position.z);
    slot.mesh.rotation.y = Math.random() * Math.PI;
    slot.mat.opacity = 0.85;
  }

  think(dt) {
    const player = this.ctx.player;
    if (!player || !player.position) return;

    // Footprint trail while walking on the surface.
    this.footprintTimer -= dt;
    if (this.footprintTimer <= 0 && this.state !== 'poundTelegraph' && this.state !== 'pound') {
      this.footprintTimer = 0.55;
      this._spawnFootprint();
    }

    // Burning-footprint damage: 8 dmg per 0.5 s while Thor stands in one.
    this.footprintDamageTick -= dt;
    if (this.footprintDamageTick <= 0) {
      this.footprintDamageTick = 0.5;
      for (const f of this.footprints) {
        if (!f.active) continue;
        const dx = player.position.x - f.mesh.position.x;
        const dz = player.position.z - f.mesh.position.z;
        if (dx * dx + dz * dz < 0.55 * 0.55) {
          player.takeDamage(4, f.mesh.position); // 8 dmg/s in 0.5 s ticks
          break;
        }
      }
    }

    switch (this.state) {
      case 'chase': {
        this.poundCooldown -= dt;
        this.moveTowards(player.position, this.speed, dt);
        const dist = this.distanceToPlayer();
        if (dist <= 3.6 && this.poundCooldown <= 0 && this.attackCooldown <= 0) {
          this.state = 'poundTelegraph';
          this.stateTime = 0;
          this.poundHitDone = false;
          this.poundTelegraph = makeTelegraph(
            this.ctx, this.position, 4, 0.8, 0xff6a20
          );
          if (this.rig) {
            this.rig.play('Sword_Heavy_Combo', { fade: 0.12, once: true });
            this.attackPhase = 'pound';
          }
        }
        break;
      }
      case 'poundTelegraph': {
        // 0.8 s windup: stand still, face Thor.
        this.faceTowards(player.position, dt, 4);
        if (this.stateTime >= 0.8) {
          this.state = 'pound';
          this.stateTime = 0;
          if (this.poundTelegraph) {
            this.poundTelegraph = null; // telegraph auto-expires; impact lands now
          }
          if (this.ctx.audio) this.ctx.audio.play('rockImpact', { position: this.position });
        }
        break;
      }
      case 'pound': {
        // Ground pound lands: radius 4 damage + orange shockwave + shake.
        if (!this.poundHitDone && this.stateTime >= 0.15) {
          this.poundHitDone = true;
          if (this.ctx.effects) {
            _tmpA.copy(this.position);
            _tmpA.y += 0.2;
            this.ctx.effects.shockwave(_tmpA, 4, 0xff7a20, 0.5);
            this.ctx.effects.impactRing(_tmpA, 0xff5a10);
            this.ctx.effects.rockDebris(_tmpA, 14);
            this.ctx.effects.dust(_tmpA, 10);
            this.ctx.effects.shake(0.45, 0.4);
          }
          if (horizDist(this.position, player.position) <= 4) {
            player.takeDamage(this.damage, this.position);
          }
        }
        if (this.stateTime >= 0.5) {
          this.state = 'recover';
          this.stateTime = 0;
        }
        break;
      }
      case 'recover': {
        if (this.stateTime >= 0.8) {
          this.state = 'chase';
          this.stateTime = 0;
          this.attackPhase = null;
          this.poundCooldown = rand(3.0, 5.0);
        }
        break;
      }
      default:
        this.state = 'chase';
        this.stateTime = 0;
    }
  }

  animate(dt) {
    // Drive the rig mixer.
    if (this.rig) {
      if (this.hurtAnimTimer > 0) {
        this.hurtAnimTimer -= dt;
        if (this.hurtAnimTimer <= 0 && !this.attackPhase) {
          this.rig.play('Walk_Loop', { fade: 0.2, timeScale: 0.7 });
        }
      }
      this.rig.update(dt);
    }

    // Burning shoulders: embers from the clavicle bones every ~0.1 s.
    this.emberTimer -= dt;
    if (this.emberTimer <= 0 && this.ctx.effects && this.rig) {
      this.emberTimer = 0.1;
      for (const boneName of ['clavicle_l', 'clavicle_r']) {
        const bone = this.rig.bones[boneName];
        if (!bone) continue;
        bone.getWorldPosition(_tmpA);
        _tmpA.y += 0.15;
        this.ctx.effects.embers(_tmpA, 1);
      }
    }

    // Footprint fade + flicker.
    for (const f of this.footprints) {
      if (!f.active) continue;
      f.life -= dt;
      if (f.life <= 0) {
        f.active = false;
        f.mesh.visible = false;
        f.mat.opacity = 0;
      } else {
        const k = f.life / 3.0;
        f.mat.opacity = 0.85 * k * (0.8 + 0.2 * Math.sin(f.life * 20));
      }
    }
  }

  /**
   * Death: 1.0 s swelling glow, then a radius-5 blast (30 dmg to Thor inside),
   * big orange shockwave, embers and shake. The base dying sink/fade runs in
   * parallel (dyingDuration extended to 1.8 s).
   */
  onDeath() {
    if (this.ctx.audio) this.ctx.audio.play('enemyDie', { position: this.position });
    this.exploded = false;
    this.deathSwell = 0;
    // Stop locomotion; play the death clip.
    if (this.rig) {
      this.rig.play('Death01', { fade: 0.15, clampWhenFinished: true });
      this.attackPhase = null;
    }
    // Clear any live telegraph.
    if (this.poundTelegraph) {
      this.poundTelegraph = null;
    }
  }

  update(dt) {
    super.update(dt);

    // Death explosion timeline (runs during the dying phase).
    if (!this.alive && !this.exploded) {
      this.deathSwell += dt;
      // Swelling glow: magma cracks flare white-hot.
      if (this.rig && this.rig.materials.skin) {
        const k = Math.min(1, this.deathSwell / 1.0);
        this.rig.materials.skin.emissiveIntensity = 1.6 + k * k * 10;
      }
      if (this.deathSwell >= 1.0) {
        this.exploded = true;
        this._explode();
      }
    }
  }

  _explode() {
    const fx = this.ctx.effects;
    if (fx) {
      _tmpA.copy(this.position);
      _tmpA.y += 1.2;
      fx.shockwave(_tmpA, 5, 0xff7a20, 0.7);
      fx.impactRing(_tmpA, 0xff5a10);
      fx.embers(_tmpA, 30);
      fx.sparks(_tmpA, 0xff8a30, 24, 9);
      fx.rockDebris(_tmpA, 16);
      fx.dust(_tmpA, 14);
      fx.flash('#ff7a30', 0.3, 0.3);
      fx.shake(0.6, 0.5);
    }
    if (this.ctx.audio) this.ctx.audio.play('rockImpact', { position: this.position, volume: 1.0 });
    const player = this.ctx.player;
    if (player && player.position && horizDist(this.position, player.position) <= 5) {
      player.takeDamage(30, this.position);
    }
  }

  /**
   * The rig's geometries are shared with the rigFactory template: detach the
   * rig group before the base dispose traversal so template geometry is never
   * disposed, then dispose the per-instance cloned materials. Footprint pool
   * quads live in the scene (not under this.group) — remove them explicitly.
   */
  dispose() {
    for (const f of this.footprints) {
      if (f.mesh.parent) f.mesh.parent.remove(f.mesh);
      f.mat.dispose();
    }
    this.footprints.length = 0;
    disposeRig(this);
    // Footprint geometry is module-shared: protect it from the base traversal.
    this.group.traverse((obj) => {
      if (obj.geometry === _footprintGeo) obj.geometry = null;
    });
    super.dispose();
  }
}

// ===========================================================================
// Nidhogg Wyrm — armoured serpent of the depths: burrow / erupt / exposed.
// ===========================================================================

const WYRM_SEGMENTS = 14;
const WYRM_SEG_SPACING = 0.85;

// Shared geometries (module level, created once, reused by every instance).
let _wyrmGeo = null;
function wyrmGeometries() {
  if (_wyrmGeo) return _wyrmGeo;

  // Body segment: slightly flattened dodecahedron (armoured plate look).
  const segment = new THREE.DodecahedronGeometry(0.55, 0);
  segment.scale(1.0, 0.78, 1.15);

  // Dorsal spike.
  const spike = new THREE.ConeGeometry(0.12, 0.5, 5);

  // Head: larger flattened dodecahedron.
  const head = new THREE.DodecahedronGeometry(0.85, 0);
  head.scale(0.95, 0.8, 1.3);

  // Jaw halves: half-cones that hinge open.
  const jaw = new THREE.ConeGeometry(0.42, 0.9, 6, 1, false, 0, Math.PI);
  jaw.rotateX(Math.PI / 2); // point forward (+Z)

  // Fang.
  const fang = new THREE.ConeGeometry(0.05, 0.22, 4);
  fang.rotateX(Math.PI); // point down

  // Eye.
  const eye = new THREE.SphereGeometry(0.09, 8, 6);

  _wyrmGeo = { segment, spike, head, jaw, fang, eye };
  return _wyrmGeo;
}

export class NidhoggWyrm extends EnemyBase {
  constructor(ctx) {
    super(ctx, {
      type: 'wyrm',
      maxHp: 260,
      radius: 1.2,
      height: 2.5,
      speed: 9, // underground chase speed
      damage: 32,
      score: 500,
    });

    // AI states: 'burrowed' -> 'eruptTelegraph' -> 'erupting' -> 'exposed' -> 'burrowed'
    this.state = 'burrowed';
    this.stateTime = 0;
    this.eruptTelegraph = null;
    this.eruptHitDone = false;
    this.biteCooldown = 0;
    this.biteHitDone = false;
    this.dustTimer = 0;
    this.rumbleTimer = 0;

    // Eruption arc parameters.
    this.eruptFrom = new THREE.Vector3();
    this.eruptTo = new THREE.Vector3();
    this.eruptDuration = 1.1;
    this.eruptHeight = 5.0;

    // Path history for the trailing body (segment i follows past head spots).
    this.path = [];
    this.pathSpacing = 0.35;
    this.pathAccum = 0;

    this._build();
    // Start fully buried: everything hidden below the surface.
    this._setBuried(true);
  }

  update(dt) {
    // The manager's rise-from-ground spawn sinks this enemy 2 m below the
    // surface for 0.8 s. While rising, keep every segment hidden (the wyrm
    // "swims" up through the soil) and skip the base update so the AI does
    // not run mid-rise. The manager clears `rising` when the rise completes.
    if (this.rising) {
      this.headGroup.visible = false;
      for (const seg of this.segments) seg.visible = false;
      this.buried = true;
      return;
    }
    super.update(dt);
  }

  _build() {
    const geo = wyrmGeometries();

    // Per-instance materials (hit flash on all segments -> cloned materials).
    this.scaleMat = enemyMaterial(0x14201a, {
      emissive: 0x0f3a1a,
      emissiveIntensity: 0.55, // sickly green glow between plates
      roughness: 0.75,
      metalness: 0.15,
      flatShading: true,
    });
    rememberBaseEmissive(this.scaleMat);

    this.plateMat = enemyMaterial(0x0c1410, {
      roughness: 0.6,
      metalness: 0.25,
      flatShading: true,
    });
    rememberBaseEmissive(this.plateMat);

    this.fangMat = enemyMaterial(0xd8dcc8, { roughness: 0.4 });
    rememberBaseEmissive(this.fangMat);

    this.eyeMat = new THREE.MeshStandardMaterial({
      color: 0x0a0a0a,
      emissive: 0x40ff60,
      emissiveIntensity: 5,
      roughness: 0.3,
      toneMapped: false,
    });
    rememberBaseEmissive(this.eyeMat);

    // --- Head group (jaw halves + fangs + eyes + head plate) ---
    this.headGroup = new THREE.Group();

    const headMesh = new THREE.Mesh(geo.head, this.scaleMat);
    headMesh.castShadow = true;
    this.headGroup.add(headMesh);
    this.hitFlashMeshes.push(headMesh);

    // Upper jaw (fixed) + lower jaw (hinges open).
    this.upperJaw = new THREE.Group();
    const upperJawMesh = new THREE.Mesh(geo.jaw, this.plateMat);
    upperJawMesh.position.set(0, 0.12, 0.75);
    upperJawMesh.scale.set(1, 0.55, 1);
    this.upperJaw.add(upperJawMesh);
    this.hitFlashMeshes.push(upperJawMesh);
    this.headGroup.add(this.upperJaw);

    this.lowerJaw = new THREE.Group();
    const lowerJawMesh = new THREE.Mesh(geo.jaw, this.plateMat);
    lowerJawMesh.position.set(0, -0.1, 0.75);
    lowerJawMesh.scale.set(1, 0.5, 1);
    lowerJawMesh.rotation.z = Math.PI; // flip so it forms the bottom half
    this.lowerJaw.add(lowerJawMesh);
    this.hitFlashMeshes.push(lowerJawMesh);
    this.headGroup.add(this.lowerJaw);

    // 4 fangs (2 upper, 2 lower).
    for (const side of [-1, 1]) {
      const fangU = new THREE.Mesh(geo.fang, this.fangMat);
      fangU.position.set(side * 0.24, 0.02, 1.15);
      this.headGroup.add(fangU);
      this.hitFlashMeshes.push(fangU);
      const fangL = new THREE.Mesh(geo.fang, this.fangMat);
      fangL.position.set(side * 0.2, -0.16, 1.1);
      this.lowerJaw.add(fangL);
      this.hitFlashMeshes.push(fangL);
    }

    // Glowing green eyes.
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(geo.eye, this.eyeMat);
      eye.position.set(side * 0.34, 0.28, 0.55);
      this.headGroup.add(eye);
    }

    this.group.add(this.headGroup);

    // --- Body segments (shared geometry, per-instance flash materials) ---
    this.segments = [];
    for (let i = 1; i < WYRM_SEGMENTS; i++) {
      const seg = new THREE.Group();
      const scaleTaper = 1 - (i / WYRM_SEGMENTS) * 0.55; // taper toward the tail
      const body = new THREE.Mesh(geo.segment, this.scaleMat);
      body.scale.setScalar(scaleTaper);
      body.castShadow = true;
      seg.add(body);
      this.hitFlashMeshes.push(body);

      const spikeMesh = new THREE.Mesh(geo.spike, this.plateMat);
      spikeMesh.position.y = 0.42 * scaleTaper;
      spikeMesh.scale.setScalar(scaleTaper);
      seg.add(spikeMesh);
      this.hitFlashMeshes.push(spikeMesh);

      this.group.add(seg);
      this.segments.push(seg);
    }
  }

  /** Hides/shows the whole wyrm below the surface. */
  _setBuried(buried) {
    this.headGroup.visible = !buried;
    for (const seg of this.segments) seg.visible = !buried;
    this.buried = buried;
  }

  think(dt) {
    const player = this.ctx.player;
    if (!player || !player.position) return;
    // NOTE: stateTime is incremented by EnemyBase.update — do not double-count.
    if (this.biteCooldown > 0) this.biteCooldown -= dt;

    switch (this.state) {
      case 'burrowed': {
        // Chase Thor underground at speed 9; surface dust trail shows the path.
        this.moveTowards(player.position, this.speed, dt);
        this.dustTimer -= dt;
        if (this.dustTimer <= 0 && this.ctx.effects) {
          this.dustTimer = 0.15;
          _tmpA.copy(this.position);
          _tmpA.y += 0.1;
          this.ctx.effects.dust(_tmpA, 3);
          this.ctx.effects.rockDebris(_tmpA, 1);
        }
        // Stop at 3 m and telegraph the eruption.
        if (this.distanceToPlayer() <= 3.0) {
          this.state = 'eruptTelegraph';
          this.stateTime = 0;
          this.eruptHitDone = false;
          this.eruptTelegraph = makeTelegraph(this.ctx, this.position, 2.5, 0.9, 0x40ff60);
          if (this.ctx.audio) this.ctx.audio.play('rockImpact', { position: this.position, volume: 0.6 });
        }
        break;
      }
      case 'eruptTelegraph': {
        // 0.9 s: green ring + rumble shake; stay buried.
        this.rumbleTimer -= dt;
        if (this.rumbleTimer <= 0 && this.ctx.effects) {
          this.rumbleTimer = 0.25;
          this.ctx.effects.shake(0.15, 0.25);
        }
        if (this.stateTime >= 0.9) {
          // Begin the eruption arc: from the telegraph point toward Thor.
          this.eruptFrom.copy(this.position);
          _tmpA.set(
            player.position.x - this.position.x,
            0,
            player.position.z - this.position.z
          );
          const len = _tmpA.length();
          if (len > 0.001) _tmpA.multiplyScalar(1 / len); else _tmpA.set(0, 0, 1);
          this.eruptTo.copy(this.eruptFrom).addScaledVector(_tmpA, Math.min(len, 2.2));
          this.state = 'erupting';
          this.stateTime = 0;
          this._setBuried(false);
          // Reset the path so the body streams out of the hole.
          this.path.length = 0;
          this.pathAccum = 0;
          if (this.ctx.effects) {
            _tmpA.copy(this.eruptFrom);
            _tmpA.y += 0.3;
            this.ctx.effects.rockDebris(_tmpA, 18);
            this.ctx.effects.dust(_tmpA, 14);
            this.ctx.effects.impactRing(_tmpA, 0x40ff60);
            this.ctx.effects.shake(0.4, 0.4);
          }
          if (this.ctx.audio) this.ctx.audio.play('rockImpact', { position: this.position, volume: 1.0 });
        }
        break;
      }
      case 'erupting': {
        // Arc: head rises ~5 m then dives back down over eruptDuration.
        const t = Math.min(1, this.stateTime / this.eruptDuration);
        this.position.x = this.eruptFrom.x + (this.eruptTo.x - this.eruptFrom.x) * t;
        this.position.z = this.eruptFrom.z + (this.eruptTo.z - this.eruptFrom.z) * t;
        // Parabolic arc: 4 * h * t * (1 - t).
        const groundY = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
        this.position.y = groundY + 4 * this.eruptHeight * t * (1 - t);
        this.velocity.y = 0; // the arc drives y directly
        this.faceTowards(player.position, dt, 6);

        // Damage Thor in radius 2.5 at the eruption point (once, mid-arc).
        if (!this.eruptHitDone && t >= 0.45) {
          this.eruptHitDone = true;
          if (horizDist(this.eruptTo, player.position) <= 2.5) {
            player.takeDamage(this.damage, this.eruptTo);
          }
          if (this.ctx.effects) {
            _tmpA.copy(this.eruptTo);
            _tmpA.y += 0.5;
            this.ctx.effects.shockwave(_tmpA, 2.5, 0x40ff60, 0.45);
            this.ctx.effects.sparks(_tmpA, 0x40ff60, 16, 7);
          }
        }

        if (t >= 1) {
          // Landed: exposed on the surface, vulnerable.
          const gy = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
          this.position.y = gy;
          this.state = 'exposed';
          this.stateTime = 0;
          this.biteCooldown = 0.6;
          this.biteHitDone = false;
        }
        break;
      }
      case 'exposed': {
        // 3.5 s coiling and snapping (bite range 3), then burrow again.
        const dist = this.distanceToPlayer();
        if (dist > 2.6) {
          // Slither toward Thor on the surface.
          this.moveTowards(player.position, 4.5, dt);
        } else {
          this.faceTowards(player.position, dt, 10);
        }
        // Bite: single snap check per cooldown.
        if (dist <= 3.0 && this.biteCooldown <= 0 && !this.biteHitDone) {
          this.biteHitDone = true;
          this.biteCooldown = 1.4;
          if (this.ctx.audio) this.ctx.audio.play('swing', { position: this.position });
          if (dist <= 3.0) {
            player.takeDamage(this.damage, this.position);
          }
          if (this.ctx.effects) {
            _tmpA.copy(this.headGroup.position);
            _tmpA.y += 0.5;
            this.ctx.effects.sparks(_tmpA, 0x40ff60, 10, 6);
          }
        }
        if (this.stateTime >= 3.5) {
          this.state = 'burrowed';
          this.stateTime = 0;
          this._setBuried(true);
          if (this.ctx.effects) {
            _tmpA.copy(this.position);
            _tmpA.y += 0.2;
            this.ctx.effects.dust(_tmpA, 12);
            this.ctx.effects.rockDebris(_tmpA, 8);
          }
        }
        break;
      }
      default:
        this.state = 'burrowed';
        this.stateTime = 0;
    }
  }

  animate(dt) {
    if (this.buried) {
      // Underground: keep the surface dust trail moving with the head.
      return;
    }

    // Head world position (group-local; group sits at this.position).
    this.headGroup.position.set(0, this.height * 0.55, 0.6);

    // Record the head's world position into the path history.
    _tmpA.set(
      this.position.x + this.headGroup.position.x,
      this.position.y,
      this.position.z + this.headGroup.position.z
    );
    if (this.path.length === 0) {
      this.path.push(new THREE.Vector3().copy(_tmpA));
      this._lastPathX = _tmpA.x;
      this._lastPathZ = _tmpA.z;
    } else {
      const dx = _tmpA.x - this._lastPathX;
      const dz = _tmpA.z - this._lastPathZ;
      this.pathAccum += Math.sqrt(dx * dx + dz * dz);
      this._lastPathX = _tmpA.x;
      this._lastPathZ = _tmpA.z;
      while (this.pathAccum >= this.pathSpacing) {
        this.pathAccum -= this.pathSpacing;
        this.path.unshift(new THREE.Vector3().copy(_tmpA));
      }
      const maxLen = WYRM_SEGMENTS * Math.ceil(WYRM_SEG_SPACING / this.pathSpacing) + 4;
      if (this.path.length > maxLen) this.path.length = maxLen;
    }

    // Trail the body along the path (segments live in group-local space).
    const idxPerSeg = Math.max(1, Math.round(WYRM_SEG_SPACING / this.pathSpacing));
    const yaw = this.group.rotation.y;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i];
      const p = this.path[(i + 1) * idxPerSeg];
      if (p) {
        // World -> group-local (group only rotates around Y and translates).
        const lx = p.x - this.position.x;
        const lz = p.z - this.position.z;
        _tmpB.set(lx * cosY - lz * sinY, p.y - this.position.y, lx * sinY + lz * cosY);
        seg.position.lerp(_tmpB, 0.55);
      } else {
        // Not enough travelled path yet (it barely moves while erupting /
        // exposed): arc the body back and DOWN into its burrow so the wyrm
        // reads as a serpent bursting out of the earth, never a bunched ball.
        const k = i + 1;
        _tmpB.set(
          Math.sin(this.stateTime * 3 + i * 0.7) * 0.35 * Math.min(1, k / 3),
          this.headGroup.position.y - k * 0.34,
          this.headGroup.position.z - 0.35 - k * WYRM_SEG_SPACING * 0.62
        );
        seg.position.lerp(_tmpB, 0.35);
      }
      // Face the previous point (head or previous segment).
      const prev = i === 0 ? this.headGroup.position : this.segments[i - 1].position;
      const dx = prev.x - seg.position.x;
      const dz = prev.z - seg.position.z;
      if (dx * dx + dz * dz > 0.0001) {
        seg.rotation.y = Math.atan2(dx, dz);
      }
      // Sinuous coil: gentle vertical undulation.
      seg.position.y += Math.sin(this.stateTime * 4 + i * 0.8) * 0.015;
    }

    // Jaw snap animation while exposed (opens when about to bite).
    if (this.state === 'exposed') {
      const snap = this.biteCooldown > 1.0 ? 0.7 : 0.15 + 0.1 * Math.sin(this.stateTime * 6);
      this.lowerJaw.rotation.x = snap;
    } else if (this.state === 'erupting') {
      this.lowerJaw.rotation.x = 0.8; // jaws wide open during the eruption
    } else {
      this.lowerJaw.rotation.x *= 0.9;
    }

    // Eye glow pulse.
    this.eyeMat.emissiveIntensity = 4 + Math.sin(this.stateTime * 5) * 1.5;
  }

  onDeath() {
    if (this.ctx.audio) this.ctx.audio.play('enemyDie', { position: this.position });
    if (this.ctx.effects) {
      _tmpA.copy(this.position);
      _tmpA.y += 1.0;
      this.ctx.effects.sparks(_tmpA, 0x40ff60, 20, 7);
      this.ctx.effects.rockDebris(_tmpA, 12);
      this.ctx.effects.dust(_tmpA, 10);
    }
    // Sinking into the ground reads as burrowing back down.
    this.dyingDuration = 1.2;
  }

  dispose() {
    // All geometries are module-level shared: null them out so the base
    // dispose traversal skips them (materials are per-instance and disposed).
    this.group.traverse((obj) => {
      if (obj.geometry) obj.geometry = null;
    });
    super.dispose();
  }
}