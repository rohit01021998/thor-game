// js/entities/enemies2.js
// SPEC4 Part A — three new villains:
//   ShadowWraith ('wraith') — blinking hooded shadow spirit with claw lunge.
//   MuspelBrute  ('brute')  — rig-based Muspelheim fire giant: ground pound,
//                             burning footprints, death explosion.
//   NidhoggWyrm  ('wyrm')   — burrowing serpent: ONE continuous tube body
//                             rebuilt in place every frame, dorsal spikes,
//                             burrow/erupt/exposed cycle.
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
  // Narrow at the top (hood line), slightly flared ragged hem at the bottom.
  const cloak = new THREE.CylinderGeometry(0.1, 0.82, 1.7, 14, 5, true);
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

  // Hood: narrow pointed cone sitting on top of the cloak.
  const hood = new THREE.ConeGeometry(0.3, 0.66, 10);

  // Hood interior darkness (slightly smaller inverted cone, basic black).
  const hoodInner = new THREE.ConeGeometry(0.24, 0.52, 8);

  // Face void: black sphere inside the hood opening so the face is darkness.
  const voidSphere = new THREE.SphereGeometry(0.17, 10, 8);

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

  _wraithGeo = { cloak, hood, hoodInner, voidSphere, eye, ribbon, clawArm, clawFinger };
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

    // --- Cloak (near-black, faint purple rim emissive, tattered hem) ---
    const cloakMat = enemyMaterial(0x0b0710, {
      emissive: 0x2a0a40,
      emissiveIntensity: 0.6,
      roughness: 0.9,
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
    const hoodMat = enemyMaterial(0x0a0612, {
      emissive: 0x2a0a40,
      emissiveIntensity: 0.6,
      roughness: 0.9,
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

    // --- Face void: black sphere inside the hood opening (the face is a void) ---
    const voidMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
    setBaseOpacity(voidMat, 1.0);
    const voidSphere = new THREE.Mesh(geo.voidSphere, voidMat);
    voidSphere.position.set(0, 1.98, 0.1);
    voidSphere.scale.set(1, 1.15, 1);
    this.group.add(voidSphere);
    this.fadeMats.push(voidMat);

    // --- Piercing eyes (emissive 0xc080ff x4, toneMapped false -> bloom) ---
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0x0a0a0a,
      emissive: 0xc080ff,
      emissiveIntensity: 4,
      roughness: 0.4,
      toneMapped: false,
    });
    // Colour values > 1 so the eyes bloom hard (SPEC4 global rule).
    eyeMat.emissive.multiplyScalar(4);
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

    // --- Trailing ribbon strips (near-black, alpha fade, pivot sway) ---
    const ribbonMat = enemyMaterial(0x090610, {
      emissive: 0x1c0830,
      emissiveIntensity: 0.5,
      roughness: 0.95,
      side: THREE.DoubleSide,
    });
    setBaseOpacity(ribbonMat, 0.75);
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
// The body is ONE continuous tube mesh rebuilt in place every frame (no
// per-frame allocations): a CatmullRomCurve3 with 16 reusable control points
// is refreshed each frame, then 48 rings x 10 radial verts are written
// directly into the BufferGeometry position/normal attributes.
// ===========================================================================

const TUBE_SEGS = 48;   // rings along the body
const TUBE_RADIAL = 10; // verts per ring
const WYRM_CTRL_PTS = 16; // curve control points (P0 + 15 arch points)
const WYRM_SPIKES = 13;   // dorsal spikes (one per old segment)

// Shared geometries (module level, created once, reused by every instance).
let _wyrmGeo = null;
function wyrmGeometries() {
  if (_wyrmGeo) return _wyrmGeo;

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

  // Dirt mound at the burrow hole while exposed: flattened cone + torus rim.
  const mound = new THREE.ConeGeometry(1.3, 0.45, 12, 1);
  const moundRim = new THREE.TorusGeometry(1.15, 0.22, 6, 14);
  moundRim.rotateX(-Math.PI / 2); // lie flat on the ground (torus is built upright)
  moundRim.rotateX(Math.PI / 2);

  _wyrmGeo = { spike, head, jaw, fang, eye, mound, moundRim };
  return _wyrmGeo;
}

// Shared dirt-mound material (never mutated, never flashed).
let _wyrmMoundMat = null;
function wyrmMoundMaterial() {
  if (!_wyrmMoundMat) {
    _wyrmMoundMat = new THREE.MeshStandardMaterial({
      color: 0x3a2a18,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    });
  }
  return _wyrmMoundMat;
}

// Reused temporaries for the tube rebuild (module level, zero allocation).
const _wyrmUp = new THREE.Vector3(0, 1, 0);
const _wyrmP0 = new THREE.Vector3();
const _wyrmHole = new THREE.Vector3();
const _wyrmBelow = new THREE.Vector3();
const _wyrmC = new THREE.Vector3();
const _wyrmPt = new THREE.Vector3();
const _wyrmTan = new THREE.Vector3();
const _wyrmNor = new THREE.Vector3();
const _wyrmBin = new THREE.Vector3();
const _wyrmRad = new THREE.Vector3();
const _wyrmLook = new THREE.Vector3();
const _wyrmDir = new THREE.Vector3();

/**
 * Builds the per-instance tube BufferGeometry: TUBE_SEGS rings x TUBE_RADIAL
 * verts with indices, position + normal attributes (filled every frame).
 */
function createTubeGeometry() {
  const vertCount = TUBE_SEGS * TUBE_RADIAL;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const indices = new Uint16Array((TUBE_SEGS - 1) * TUBE_RADIAL * 6);
  let idx = 0;
  for (let j = 0; j < TUBE_SEGS - 1; j++) {
    for (let i = 0; i < TUBE_RADIAL; i++) {
      const i2 = (i + 1) % TUBE_RADIAL;
      const a = j * TUBE_RADIAL + i;
      const b = j * TUBE_RADIAL + i2;
      const c = (j + 1) * TUBE_RADIAL + i;
      const d = (j + 1) * TUBE_RADIAL + i2;
      indices[idx++] = a;
      indices[idx++] = c;
      indices[idx++] = b;
      indices[idx++] = b;
      indices[idx++] = c;
      indices[idx++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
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
    this.eruptFromSet = false; // true once an eruption has set eruptFrom

    // Tube body state (rebuilt in place every frame while exposed).
    this._frameCount = 0;
    this._bodyTime = 0;

    this._build();
    // Start fully buried: everything hidden below the surface.
    this._setBuried(true);
  }

  update(dt) {
    // The manager's rise-from-ground spawn sinks this enemy 2 m below the
    // surface for 0.8 s. While rising, keep every part hidden (the wyrm
    // "swims" up through the soil) and skip the base update so the AI does
    // not run mid-rise. The manager clears `rising` when the rise completes.
    if (this.rising) {
      this.headGroup.visible = false;
      this.tubeMesh.visible = false;
      this.moundGroup.visible = false;
      for (const spike of this.spikes) spike.visible = false;
      this.buried = true;
      return;
    }
    super.update(dt);
  }

  _build() {
    const geo = wyrmGeometries();

    // Per-instance materials (hit flash on all segments -> cloned materials).
    this.scaleMat = enemyMaterial(0x0b120e, {
      emissive: 0x2a8a3a,
      emissiveIntensity: 0.14, // sickly green glow between plates
      roughness: 0.55,
      metalness: 0.35,
      flatShading: false,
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

    // --- ONE continuous tube body (rebuilt in place every frame) ---
    // 16 reusable control points; the curve is created once here.
    this._ctrl = [];
    for (let i = 0; i < WYRM_CTRL_PTS; i++) {
      this._ctrl.push(new THREE.Vector3(0, 0, 0));
    }
    this._curve = new THREE.CatmullRomCurve3(this._ctrl, false, 'catmullrom', 0.5);
    this.tubeGeo = createTubeGeometry();
    this.tubeMesh = new THREE.Mesh(this.tubeGeo, this.scaleMat);
    this.tubeMesh.castShadow = true;
    this.tubeMesh.frustumCulled = false; // rebuilt every frame; bounds go stale
    this.group.add(this.tubeMesh);
    this.hitFlashMeshes.push(this.tubeMesh);

    // --- Dorsal spikes (one per old segment; placed along the curve) ---
    this.spikes = [];
    for (let i = 0; i < WYRM_SPIKES; i++) {
      const spikeMesh = new THREE.Mesh(geo.spike, this.plateMat);
      spikeMesh.castShadow = true;
      this.group.add(spikeMesh);
      this.hitFlashMeshes.push(spikeMesh);
      this.spikes.push(spikeMesh);
    }

    // --- Dirt mound at the burrow hole (scene space, world coords) ---
    this.moundGroup = new THREE.Group();
    const moundMat = wyrmMoundMaterial();
    const moundCone = new THREE.Mesh(geo.mound, moundMat);
    moundCone.position.y = 0.1;
    this.moundGroup.add(moundCone);
    const moundRim = new THREE.Mesh(geo.moundRim, moundMat);
    moundRim.position.y = 0.05;
    this.moundGroup.add(moundRim);
    this.moundGroup.visible = false;
    this.ctx.scene.add(this.moundGroup);
  }

  /** Hides/shows the whole wyrm below the surface. */
  _setBuried(buried) {
    this.headGroup.visible = !buried;
    this.tubeMesh.visible = !buried;
    this.moundGroup.visible = !buried;
    for (const spike of this.spikes) spike.visible = !buried;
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
          this.eruptFromSet = true;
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
    this._bodyTime += dt;
    this._frameCount++;

    // --- Rebuild the continuous tube body (world space -> group-local) ---
    // P0 = head world position.
    this.headGroup.getWorldPosition(_wyrmP0);

    // HOLE = eruption point (or current position if never erupted).
    if (this.eruptFromSet) {
      _wyrmHole.copy(this.eruptFrom);
    } else {
      _wyrmHole.copy(this.position);
    }
    const holeGroundY = this.ctx.world
      ? this.ctx.world.getHeight(_wyrmHole.x, _wyrmHole.z)
      : _wyrmHole.y;

    // BELOW = below the hole; the body always arches out of the burrow.
    _wyrmBelow.set(_wyrmHole.x, holeGroundY - 3.0, _wyrmHole.z);

    // C = midpoint of P0/BELOW raised +2.2 m and pushed 1.2 m backwards
    // (away from Thor) — the arch bulges behind the head.
    _wyrmC.addVectors(_wyrmP0, _wyrmBelow).multiplyScalar(0.5);
    _wyrmC.y += 2.2;
    const player = this.ctx.player;
    if (player && player.position) {
      _wyrmDir.set(_wyrmP0.x - player.position.x, 0, _wyrmP0.z - player.position.z);
      const len = _wyrmDir.length();
      if (len > 0.001) _wyrmC.addScaledVector(_wyrmDir, 1.2 / len);
    }

    // Quadratic arch P0 -> BELOW with sinuous lateral offset.
    const time = this._bodyTime;
    for (let k = 1; k < WYRM_CTRL_PTS; k++) {
      const u = k / (WYRM_CTRL_PTS - 1);
      const w0 = (1 - u) * (1 - u);
      const w1 = 2 * (1 - u) * u;
      const w2 = u * u;
      _wyrmPt.set(
        w0 * _wyrmP0.x + w1 * _wyrmC.x + w2 * _wyrmBelow.x,
        w0 * _wyrmP0.y + w1 * _wyrmC.y + w2 * _wyrmBelow.y,
        w0 * _wyrmP0.z + w1 * _wyrmC.z + w2 * _wyrmBelow.z
      );
      // Lateral offset perpendicular to the body (horizontal).
      _wyrmDir.set(_wyrmBelow.x - _wyrmP0.x, 0, _wyrmBelow.z - _wyrmP0.z);
      const dl = _wyrmDir.length();
      if (dl > 0.001) {
        const off = Math.sin(time * 3 + k * 0.8) * 0.35 * Math.sin(Math.PI * u);
        _wyrmPt.x += (-_wyrmDir.z / dl) * off;
        _wyrmPt.z += (_wyrmDir.x / dl) * off;
      }
      this._ctrl[k].copy(_wyrmPt);
    }
    this._ctrl[0].copy(_wyrmP0);

    // World -> group-local (group only rotates around Y and translates).
    const yaw = this.group.rotation.y;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    for (let i = 0; i < WYRM_CTRL_PTS; i++) {
      const p = this._ctrl[i];
      const lx = p.x - this.position.x;
      const lz = p.z - this.position.z;
      p.set(lx * cosY - lz * sinY, p.y - this.position.y, lx * sinY + lz * cosY);
    }

    // Rebuild the tube vertices in place (no allocation).
    const posAttr = this.tubeGeo.attributes.position;
    const norAttr = this.tubeGeo.attributes.normal;
    const posArr = posAttr.array;
    const norArr = norAttr.array;
    for (let j = 0; j < TUBE_SEGS; j++) {
      const t = j / (TUBE_SEGS - 1);
      this._curve.getPointAt(t, _wyrmPt);
      this._curve.getTangentAt(t, _wyrmTan);
      // Stable frame: normal = normalize(cross(tangent, worldUp)), fallback X.
      _wyrmNor.crossVectors(_wyrmTan, _wyrmUp);
      if (_wyrmNor.lengthSq() < 1e-8) _wyrmNor.set(1, 0, 0);
      else _wyrmNor.normalize();
      _wyrmBin.crossVectors(_wyrmNor, _wyrmTan).normalize();
      // Thick near the head, tapering tail.
      const radius = 0.62 * (1 - 0.6 * t);
      const base = j * TUBE_RADIAL * 3;
      for (let i = 0; i < TUBE_RADIAL; i++) {
        const a = (i / TUBE_RADIAL) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        // Bumpy scales: radial direction with a 3-lobe ripple.
        _wyrmRad.set(
          ca * _wyrmNor.x + sa * _wyrmBin.x,
          ca * _wyrmNor.y + sa * _wyrmBin.y,
          ca * _wyrmNor.z + sa * _wyrmBin.z
        );
        const r = radius * (1 + 0.08 * Math.sin(a * 3));
        const o = base + i * 3;
        posArr[o] = _wyrmPt.x + _wyrmRad.x * r;
        posArr[o + 1] = _wyrmPt.y + _wyrmRad.y * r;
        posArr[o + 2] = _wyrmPt.z + _wyrmRad.z * r;
        norArr[o] = _wyrmRad.x;
        norArr[o + 1] = _wyrmRad.y;
        norArr[o + 2] = _wyrmRad.z;
      }
    }
    posAttr.needsUpdate = true;
    norAttr.needsUpdate = true;
    if (this._frameCount % 10 === 0) {
      this.tubeGeo.computeBoundingSphere();
    }

    // --- Dorsal spikes along the curve (group-local) ---
    const n = this.spikes.length;
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / (n + 1);
      this._curve.getPointAt(t, _wyrmPt);
      this._curve.getTangentAt(t, _wyrmTan);
      _wyrmNor.crossVectors(_wyrmTan, _wyrmUp);
      if (_wyrmNor.lengthSq() < 1e-8) _wyrmNor.set(1, 0, 0);
      else _wyrmNor.normalize();
      _wyrmBin.crossVectors(_wyrmNor, _wyrmTan).normalize();
      // Pick the frame-up direction (the one with positive world Y).
      if (_wyrmBin.y < 0) _wyrmBin.negate();
      const radius = 0.62 * (1 - 0.6 * t);
      const spike = this.spikes[i];
      spike.position.copy(_wyrmPt).addScaledVector(_wyrmBin, radius * 0.9);
      // Orient along the tangent: lookAt the next point on the curve.
      // (lookAt takes a WORLD-space target; the spike lives in group-local
      // space, so convert the local target back to world first.)
      const t2 = Math.min(1, t + 0.05);
      this._curve.getPointAt(t2, _wyrmLook);
      const ldx = _wyrmLook.x - spike.position.x;
      const ldz = _wyrmLook.z - spike.position.z;
      if (ldx * ldx + ldz * ldz + (_wyrmLook.y - spike.position.y) * (_wyrmLook.y - spike.position.y) < 1e-6) {
        _wyrmLook.copy(spike.position).add(_wyrmTan);
      }
      const wlx = _wyrmLook.x * cosY + _wyrmLook.z * sinY + this.position.x;
      const wlz = -_wyrmLook.x * sinY + _wyrmLook.z * cosY + this.position.z;
      const wly = _wyrmLook.y + this.position.y;
      spike.lookAt(wlx, wly, wlz);
      spike.rotateX(Math.PI / 2); // cone +Y -> curve tangent (+Z)
      spike.scale.setScalar(Math.max(0.35, radius / 0.62));
    }

    // --- Dirt mound at the hole (world space) ---
    this.moundGroup.position.set(_wyrmHole.x, holeGroundY + 0.02, _wyrmHole.z);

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
    // The dirt mound lives in the scene (not under this.group): remove it
    // explicitly before the base traversal.
    if (this.moundGroup && this.moundGroup.parent) {
      this.moundGroup.parent.remove(this.moundGroup);
    }
    // The tube geometry is per-instance (rebuilt every frame): dispose it.
    if (this.tubeGeo) {
      this.tubeGeo.dispose();
      this.tubeGeo = null;
    }
    // All remaining geometries are module-level shared: null them out so the
    // base dispose traversal skips them (materials are per-instance and
    // disposed by the base traversal).
    this.group.traverse((obj) => {
      if (obj.geometry) obj.geometry = null;
    });
    super.dispose();
  }
}