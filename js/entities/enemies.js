// js/entities/enemies.js
// Draugr, Hel-wolf (FrostWolf), FrostGiant enemies + projectiles + EnemyManager.
// Contract: SPEC.md sections "js/entities/enemies.js" / "js/entities/enemyBase.js",
// upgraded by SPEC3 section "Enemies (W7)": Draugr & FrostGiant bodies are real
// rigged characters from rigFactory.js (createRig), weapons/props stay procedural
// and are attached via rig.attach(). EnemyManager API, AI timings, damage numbers,
// projectile code and the spawn rise effect are unchanged.

import * as THREE from 'three';
import {
  EnemyBase,
  makeTelegraph,
  enemyMaterial,
  updateTelegraphs,
  clearTelegraphs,
} from './enemyBase.js';
import { Hrungnir } from './boss.js';
import { createRig, rigAssetsReady } from './rigFactory.js';
import { ShadowWraith, MuspelBrute, NidhoggWyrm } from './enemies2.js';

// ---------------------------------------------------------------------------
// Shared constants & reused temporaries (avoid per-frame allocations).
// ---------------------------------------------------------------------------

const GRAVITY = 28;

const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpC = new THREE.Vector3();
const _tmpQ = new THREE.Quaternion();
const _tmpE = new THREE.Euler();

/** Horizontal (XZ) distance between two positions. */
function horizDist(a, b) {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dz * dz);
}

/** Shortest signed angular difference (b - a wrapped to [-PI, PI]). */
function angleDelta(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Returns the yaw needed to face from `from` toward `to` (facing convention:
 * yaw y faces (sin(y), 0, cos(y))).
 */
function yawToward(from, to) {
  return Math.atan2(to.x - from.x, to.z - from.z);
}

/**
 * True if `target` lies within `range` meters and within `halfAngle` radians
 * of the direction `fromYaw` faces.
 */
function inFrontCone(from, fromYaw, target, range, halfAngle) {
  const dx = target.x - from.x;
  const dz = target.z - from.z;
  const dist = Math.sqrt(dx * dx + dz * dz);
  if (dist > range) return false;
  const yaw = Math.atan2(dx, dz);
  return Math.abs(angleDelta(fromYaw, yaw)) <= halfAngle;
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
 * Builds a small emissive eye pair (two glowing spheres) and returns them.
 * The material is shared between the two eyes of one enemy only.
 */
function makeEyes(parent, x, y, z, radius, color, intensity = 2.2) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x0a0a0a,
    emissive: color,
    emissiveIntensity: intensity,
    roughness: 0.4,
    metalness: 0.0,
  });
  rememberBaseEmissive(mat);
  const geo = new THREE.SphereGeometry(radius, 10, 8);
  const left = new THREE.Mesh(geo, mat);
  left.position.set(-x, y, z);
  const right = new THREE.Mesh(geo, mat);
  right.position.set(x, y, z);
  parent.add(left, right);
  return { left, right, material: mat };
}

function rand(a, b) {
  return a + Math.random() * (b - a);
}

/**
 * Guards rig-based spawns: rigFactory assets must be loaded before any
 * Draugr / FrostGiant is created (no silent procedural fallback).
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

/**
 * Drives the "eyes igniting" spawn effect on a rig's eyeGlow material
 * (MeshBasicMaterial, toneMapped false). k: 0 (dark) -> 1 (full brightness).
 */
function applyEyeIgnition(rig, k) {
  const mat = rig.materials.eyeGlow;
  if (!mat) return;
  if (!mat.userData) mat.userData = {};
  if (!mat.userData.baseColor) mat.userData.baseColor = mat.color.clone();
  mat.color.copy(mat.userData.baseColor).multiplyScalar(k * k);
}

/**
 * Shared rig-driven hurt reaction: brief flinch clip, then back to locomotion.
 */
function playHurtFlinch(enemy, clipName) {
  if (!enemy.rig || !enemy.alive) return;
  if (enemy.attackPhase) return; // never interrupt an attack animation
  enemy.rig.play(clipName, { fade: 0.08 });
  enemy.hurtAnimTimer = 0.45;
}

// ===========================================================================
// Draugr — undead Viking warrior of the dead (rig-based, SPEC3 W7).
// ===========================================================================

export class Draugr extends EnemyBase {
  constructor(ctx) {
    super(ctx, {
      type: 'draugr',
      maxHp: 60,
      radius: 0.55,
      height: 2.0,
      speed: 3.6,
      damage: 12,
      score: 100,
    });

    assertRigAssets('Draugr');

    // AI state machine: 'chase' -> 'windup' -> 'swing' -> 'recover' -> 'chase'
    this.walkPhase = Math.random() * Math.PI * 2;
    this.attackPhase = null; // mirrors state while attacking
    this.attackPhaseTime = 0;
    this.swingHitDone = false;

    // Animation / FX state.
    this.currentAnim = null;
    this.hurtAnimTimer = 0;
    this.eyeIgniteTimer = 0.6; // eyes ignite as the draugr rises
    this.twitchTimer = rand(0.8, 2.5);
    this.twitch = { x: 0, y: 0, z: 0, time: 0, duration: 0.001 };
    this.stutterTimer = rand(1.5, 3.5);
    this.stutterTime = 0;
    this.mistTimer = rand(0.2, 0.6);
    this.groanTimer = rand(5, 12);
    this.attackClipIndex = Math.random() < 0.5 ? 0 : 1;

    this._buildRig();
    this._buildProps();
  }

  _buildRig() {
    // Gaunt, hunched, slightly different per instance (jerky undead variety).
    const hunch = 0.18 + rand(-0.04, 0.06);
    const tilt = 0.15 + rand(-0.06, 0.1);
    this.rig = createRig({
      key: 'draugr',
      height: 2.0,
      parts: [
        'hair/Hair_Long.gltf',
        'hair/Hair_Beard.gltf',
        'outfit/Male_Peasant_Body.gltf',
        'outfit/Male_Peasant_Legs.gltf',
        'outfit/Male_Peasant_Feet.gltf',
      ],
      skinMap: 'assets/villains/draugr_skin.jpg',
      skinColor: 0xffffff,
      skinRoughness: 0.9,
      clothMap: 'assets/villains/draugr_cloth.jpg',
      clothColor: 0xffffff,
      hairColor: 0x9a9a8e, // dead grey
      eyeGlow: { color: 0x7fd4ff, intensity: 8, size: 0.024 },
      hideEyes: true,
      // Gaunt: narrow the torso/limbs on their non-length axes.
      boneScale: {
        spine_01: [0.88, 0.88, 0.95],
        spine_02: [0.88, 0.88, 0.95],
        spine_03: [0.88, 0.88, 0.95],
        upperarm_l: [0.85, 1, 0.85],
        upperarm_r: [0.85, 1, 0.85],
        lowerarm_l: [0.85, 1, 0.85],
        lowerarm_r: [0.85, 1, 0.85],
      },
      // Hunched forward with a lolling head tilt (varies per instance).
      boneRot: {
        spine_02: [hunch, 0, 0],
        neck_01: [0.12, 0, tilt],
      },
    });

    this.group.add(this.rig.group);
    registerRigFlash(this, this.rig);

    this.rig.play('Zombie_Idle_Loop', { fade: 0.0001 });
    this.currentAnim = 'Zombie_Idle_Loop';
  }

  _buildProps() {
    const rustMat = enemyMaterial(0x6e4a33, { roughness: 0.7, metalness: 0.55 }); // rusty iron
    const woodMat = enemyMaterial(0x5a4632, { roughness: 0.95 });

    // --- Notched rusty sword in the right hand (blade along +Y from grip) ---
    const sword = new THREE.Group();
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.16, 6), woodMat);
    sword.add(grip);
    const crossguard = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.03), rustMat);
    crossguard.position.y = 0.09;
    sword.add(crossguard);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.72, 0.015), rustMat);
    blade.position.y = 0.47;
    blade.castShadow = true;
    sword.add(blade);
    registerFlashMesh(blade);
    // Notch: small dark wedge cut into the blade silhouette.
    const notch = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.05, 0.02),
      enemyMaterial(0x111111, { roughness: 1 })
    );
    notch.position.set(0.028, 0.6, 0);
    sword.add(notch);
    registerFlashMesh(sword);
    this.sword = sword;
    this.rig.attach('hand_r', sword, [0, 0.06, 0.02], [Math.PI * 0.15, 0, 0]);

    // --- Round broken shield on the left forearm ---
    const shield = new THREE.Group();
    const shieldBoard = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.045, 16), woodMat);
    shieldBoard.rotation.x = Math.PI / 2;
    shieldBoard.castShadow = true;
    shield.add(shieldBoard);
    registerFlashMesh(shieldBoard);
    // Faded painted quadrants (thin discs slightly in front).
    const paintMat = enemyMaterial(0x7a3b2e, { roughness: 1.0 });
    setBaseOpacity(paintMat, 0.55); // faded
    for (let i = 0; i < 4; i++) {
      const quad = new THREE.Mesh(
        new THREE.CircleGeometry(0.3, 8, (i * Math.PI) / 2, Math.PI / 2),
        paintMat
      );
      quad.position.z = 0.026;
      shield.add(quad);
    }
    const boss = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), rustMat);
    boss.position.z = 0.04;
    shield.add(boss);
    // Broken chunk: chip one rim segment away by scaling a wedge dark.
    const chip = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.1, 0.06),
      enemyMaterial(0x14120e, { roughness: 1 })
    );
    chip.position.set(0.28, 0.18, 0.01);
    chip.rotation.z = 0.6;
    shield.add(chip);
    this.shield = shield;
    this.rig.attach('lowerarm_l', shield, [0, -0.05, 0.16], [0, Math.PI / 2, 0]);
  }

  /** Hurt/stagger reaction: brief Hit_Chest flinch (does not interrupt attacks). */
  takeDamage(amount, opts = {}) {
    const dealt = super.takeDamage(amount, opts);
    if (dealt > 0 && this.alive) {
      playHurtFlinch(this, 'Hit_Chest');
    }
    return dealt;
  }

  think(dt) {
    const player = this.ctx.player;
    if (!player || !player.alive) {
      this.state = 'chase';
      return;
    }
    const dist = this.distanceToPlayer();
    const yaw = this.group.rotation.y;

    switch (this.state) {
      case 'chase': {
        this.attackPhase = null;
        if (dist > 2.0) {
          this.moveTowards(player.position, this.speed, dt);
        } else if (this.attackCooldown <= 0) {
          this.state = 'windup';
          this.stateTime = 0;
          this.attackPhase = 'windup';
          this.attackPhaseTime = 0;
          this.faceTowards(player.position, dt, 12);
          // Windup + swing animation: alternate Zombie_Scratch / Sword_Attack.
          const clip = this.attackClipIndex === 0 ? 'Zombie_Scratch' : 'Sword_Attack';
          this.attackClipIndex = 1 - this.attackClipIndex;
          this.rig.playOnce(clip, { fade: 0.12, timeScale: 1.15 });
          this.currentAnim = clip;
        }
        break;
      }
      case 'windup': {
        // 0.5 s windup: raise sword, eyes brighten.
        this.attackPhaseTime += dt;
        this.faceTowards(player.position, dt, 10);
        if (this.attackPhaseTime >= 0.5) {
          this.state = 'swing';
          this.stateTime = 0;
          this.attackPhase = 'swing';
          this.attackPhaseTime = 0;
          this.swingHitDone = false;
          if (this.ctx.audio) this.ctx.audio.play('swing', { position: this.position });
        }
        break;
      }
      case 'swing': {
        // Hit check on the first frames of the swing.
        this.attackPhaseTime += dt;
        if (!this.swingHitDone && this.attackPhaseTime >= 0.1) {
          this.swingHitDone = true;
          if (
            horizDist(this.position, player.position) <= 2.6 &&
            inFrontCone(this.position, yaw, player.position, 2.6, (120 * Math.PI) / 360)
          ) {
            _tmpA.copy(player.position).sub(this.position);
            _tmpA.y = 0;
            if (_tmpA.lengthSq() > 0.0001) _tmpA.normalize().multiplyScalar(6);
            player.takeDamage(this.damage, { knockback: _tmpA });
          }
        }
        if (this.attackPhaseTime >= 0.22) {
          this.state = 'recover';
          this.stateTime = 0;
          this.attackPhase = 'recover';
          this.attackPhaseTime = 0;
        }
        break;
      }
      case 'recover': {
        this.attackPhaseTime += dt;
        if (this.attackPhaseTime >= 0.7) {
          this.state = 'chase';
          this.stateTime = 0;
          this.attackPhase = null;
          this.attackCooldown = 1.1;
        }
        break;
      }
      default:
        this.state = 'chase';
    }
  }

  animate(dt) {
    const t = this.ctx.time || 0;
    const rig = this.rig;
    const moving = this.state === 'chase' && this.distanceToPlayer() > 2.0;

    // --- Animation state selection (cross-faded by rig.play) ---
    if (this.hurtAnimTimer > 0) {
      this.hurtAnimTimer -= dt;
      if (this.hurtAnimTimer <= 0 && !this.attackPhase) {
        this.rig.play(moving ? 'Zombie_Walk_Fwd_Loop' : 'Zombie_Idle_Loop', { fade: 0.2 });
        this.currentAnim = moving ? 'Zombie_Walk_Fwd_Loop' : 'Zombie_Idle_Loop';
      }
    } else if (!this.attackPhase) {
      const want = moving ? 'Zombie_Walk_Fwd_Loop' : 'Zombie_Idle_Loop';
      if (this.currentAnim !== want) {
        // Zombie walk natural ~1.1-1.5 m/s vs our 3.6 m/s shambling speed.
        this.rig.play(want, { fade: 0.25, timeScale: want === 'Zombie_Walk_Fwd_Loop' ? 1.8 : 1 });
        this.currentAnim = want;
      }
    }

    // --- Jerky zombie motion: occasional time-scale stutters ---
    if (this.stutterTime > 0) {
      this.stutterTime -= dt;
      if (this.stutterTime <= 0) rig.setTimeScale(1);
    } else {
      this.stutterTimer -= dt;
      if (this.stutterTimer <= 0) {
        this.stutterTimer = rand(1.6, 4.0);
        this.stutterTime = rand(0.08, 0.18);
        rig.setTimeScale(0.25);
      }
    }

    // --- Random head twitches via bone rotation (post-mixer) ---
    rig.update(dt);
    if (this.twitch.time > 0) {
      this.twitch.time -= dt;
      const k = Math.max(0, this.twitch.time / this.twitch.duration);
      const neck = rig.bones.neck_01;
      if (neck) {
        _tmpE.set(this.twitch.x * k, this.twitch.y * k, this.twitch.z * k);
        _tmpQ.setFromEuler(_tmpE);
        neck.quaternion.multiply(_tmpQ);
      }
    } else {
      this.twitchTimer -= dt;
      if (this.twitchTimer <= 0) {
        this.twitchTimer = rand(0.7, 2.8);
        this.twitch.duration = rand(0.1, 0.25);
        this.twitch.time = this.twitch.duration;
        this.twitch.x = rand(-0.12, 0.12);
        this.twitch.y = rand(-0.3, 0.3);
        this.twitch.z = rand(-0.18, 0.18);
      }
    }

    // --- Eye glow: ignite on spawn, pulse brighter during windup/swing ---
    const eyeMat = rig.materials.eyeGlow;
    if (eyeMat) {
      if (this.eyeIgniteTimer > 0) {
        this.eyeIgniteTimer -= dt;
        applyEyeIgnition(rig, Math.max(0, 1 - this.eyeIgniteTimer / 0.6));
      } else if (this.attackPhase === 'windup' || this.attackPhase === 'swing') {
        const flare = 1.0 + 0.55 * Math.abs(Math.sin(t * 14));
        eyeMat.color.copy(eyeMat.userData.baseColor).multiplyScalar(flare);
      } else {
        const pulse = 1.0 + 0.18 * Math.sin(t * 3.1);
        eyeMat.color.copy(eyeMat.userData.baseColor).multiplyScalar(pulse);
      }
    }

    // --- Faint cold mist at the feet ---
    this.mistTimer -= dt;
    if (this.mistTimer <= 0 && this.ctx.effects) {
      this.mistTimer = rand(0.35, 0.9);
      _tmpC.set(
        this.position.x + rand(-0.3, 0.3),
        this.position.y + 0.08,
        this.position.z + rand(-0.3, 0.3)
      );
      this.ctx.effects.sparks(_tmpC, 0x7fa8c0, 2, 0.5);
    }

    // --- Occasional low groan ---
    this.groanTimer -= dt;
    if (this.groanTimer <= 0) {
      this.groanTimer = rand(6, 14);
      if (this.ctx.audio) {
        this.ctx.audio.play('enemyHurt', { position: this.position, pitch: 0.5, volume: 0.4 });
      }
    }
  }

  onDeath() {
    if (this.ctx.audio) this.ctx.audio.play('enemyDie', { position: this.position });
    if (this.ctx.effects) {
      this.ctx.effects.sparks(this.position, 0x9fd8ff, 14, 5);
      this.ctx.effects.dust(this.position, 8);
    }
    // Death01 clamps on its last frame; the base sink/fade takes over.
    if (this.rig) {
      this.rig.play('Death01', { loop: false, fade: 0.15, clampWhenFinished: true });
      this.currentAnim = 'Death01';
    }
  }

  /**
   * EnemyBase skips animate() while dying; drive the mixer manually so the
   * Death01 clip keeps playing during the sink/fade.
   */
  update(dt) {
    super.update(dt);
    if (!this.alive && this.rig) {
      this.rig.update(dt);
    }
  }

  /**
   * The rig's geometries are shared with the rigFactory template: detach the
   * rig group before the base dispose traversal so template geometry is never
   * disposed, then dispose the per-instance cloned materials.
   */
  dispose() {
    disposeRig(this);
    super.dispose();
  }
}

// ===========================================================================
// FrostWolf — Hel-wolf: smoky black pack hunter with burning red eyes.
// (Procedural geometry kept per SPEC3, restyled; type stays 'wolf'.)
// ===========================================================================

export class FrostWolf extends EnemyBase {
  constructor(ctx) {
    super(ctx, {
      type: 'wolf',
      maxHp: 35,
      radius: 0.6,
      height: 1.1,
      speed: 8.5,
      damage: 9,
      score: 80,
    });

    // AI: 'circle' (strafe around player) -> 'crouch' (telegraph) ->
    //     'lunge' -> 'retreat' -> 'circle'
    this.aiPhase = 'circle';
    this.phaseTimer = 0;
    this.circleDir = Math.random() < 0.5 ? 1 : -1;
    this.circleRadius = 7;
    this.gallopPhase = Math.random() * Math.PI * 2;
    this.breathTimer = rand(0.5, 2.0);
    this.emberTimer = 0;
    this.lungeVelocity = new THREE.Vector3();

    this._buildModel();

    // Howl on spawn.
    if (this.ctx.audio) {
      this.ctx.audio.play('wolfHowl', { position: this.position, volume: 0.7, pitch: 0.8 });
    }
  }

  _buildModel() {
    const g = this.group;

    // Hel-wolf restyle: near-black smoky body, rough as soot.
    const furMat = enemyMaterial(0x0d0d10, { roughness: 1.0 });
    const furDarkMat = enemyMaterial(0x08080a, { roughness: 1.0 });
    const maneMat = enemyMaterial(0x141216, {
      roughness: 0.6,
      metalness: 0.1,
      emissive: 0x3a0e06,
      emissiveIntensity: 0.8, // faint hell-glow through the mane
    });
    rememberBaseEmissive(maneMat);

    // --- Body root (raised so legs reach the ground) ---
    this.body = new THREE.Group();
    this.body.position.y = 0.72;
    g.add(this.body);

    // Torso: layered boxes for a shaggy look.
    const torsoMain = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.5, 1.15), furMat);
    torsoMain.castShadow = true;
    this.body.add(torsoMain);
    this.hitFlashMeshes.push(torsoMain);

    const torsoTop = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.22, 0.9), furDarkMat);
    torsoTop.position.y = 0.3;
    this.body.add(torsoTop);

    // Chest ruff.
    const ruff = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.5, 0.34), furMat);
    ruff.position.set(0, -0.02, 0.5);
    this.body.add(ruff);

    // --- Smoky mane spikes along the spine & shoulders ---
    const spikeGeo = new THREE.ConeGeometry(0.06, 0.28, 5);
    for (let i = 0; i < 6; i++) {
      const spike = new THREE.Mesh(spikeGeo, maneMat);
      spike.position.set(0, 0.42, 0.45 - i * 0.18);
      spike.rotation.x = -0.35;
      spike.scale.setScalar(1 - i * 0.08);
      this.body.add(spike);
    }
    for (const side of [-1, 1]) {
      const shoulderSpike = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.34, 5), maneMat);
      shoulderSpike.position.set(side * 0.22, 0.38, 0.42);
      shoulderSpike.rotation.z = side * -0.5;
      this.body.add(shoulderSpike);
    }

    // --- Head ---
    this.head = new THREE.Group();
    this.head.position.set(0, 0.22, 0.72);
    this.body.add(this.head);

    const skull = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.28, 0.34), furMat);
    skull.castShadow = true;
    this.head.add(skull);
    this.hitFlashMeshes.push(skull);

    // Snout.
    const snout = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, 0.24), furDarkMat);
    snout.position.set(0, -0.05, 0.26);
    this.head.add(snout);
    const nose = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.05), enemyMaterial(0x1a1a1e, { roughness: 0.6 }));
    nose.position.set(0, -0.02, 0.4);
    this.head.add(nose);

    // Jaw (opens for bite / breath).
    this.jaw = new THREE.Group();
    this.jaw.position.set(0, -0.1, 0.12);
    this.head.add(this.jaw);
    const jawMesh = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.07, 0.26), furDarkMat);
    jawMesh.position.set(0, -0.02, 0.14);
    this.jaw.add(jawMesh);
    // Red glowing mouth interior (visible when the jaw opens / during lunge).
    const mouthMat = new THREE.MeshStandardMaterial({
      color: 0x1a0400,
      emissive: 0xff2a10,
      emissiveIntensity: 0.0,
      roughness: 0.6,
    });
    rememberBaseEmissive(mouthMat);
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.03, 0.22), mouthMat);
    mouth.position.set(0, 0.015, 0.13);
    this.jaw.add(mouth);
    this.mouthMat = mouthMat;
    // Fangs.
    const fangMat = enemyMaterial(0xd8d2c8, { roughness: 0.3 });
    for (const side of [-1, 1]) {
      const fang = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.06, 4), fangMat);
      fang.position.set(side * 0.05, 0.02, 0.24);
      fang.rotation.x = Math.PI;
      this.jaw.add(fang);
    }

    // Ears.
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.16, 4), furDarkMat);
      ear.position.set(side * 0.1, 0.2, -0.05);
      ear.rotation.z = side * -0.25;
      this.head.add(ear);
    }

    // Burning red eyes (HDR-bright so bloom picks them up).
    this.eyes = makeEyes(this.head, 0.08, 0.04, 0.17, 0.026, 0xff2a10, 8.0);

    // --- Legs (four, pivot groups at shoulders/hips) ---
    this.legs = [];
    const upperGeo = new THREE.CapsuleGeometry(0.06, 0.26, 3, 8);
    const lowerGeo = new THREE.CapsuleGeometry(0.045, 0.26, 3, 8);
    const pawGeo = new THREE.BoxGeometry(0.11, 0.07, 0.16);
    const legDefs = [
      { x: -0.2, z: 0.42, front: true },
      { x: 0.2, z: 0.42, front: true },
      { x: -0.2, z: -0.42, front: false },
      { x: 0.2, z: -0.42, front: false },
    ];
    for (const def of legDefs) {
      const upper = new THREE.Group();
      upper.position.set(def.x, -0.2, def.z);
      this.body.add(upper);
      const upperMesh = new THREE.Mesh(upperGeo, furMat);
      upperMesh.position.y = -0.16;
      upperMesh.castShadow = true;
      upper.add(upperMesh);
      const lower = new THREE.Group();
      lower.position.y = -0.32;
      upper.add(lower);
      const lowerMesh = new THREE.Mesh(lowerGeo, furDarkMat);
      lowerMesh.position.y = -0.15;
      lower.add(lowerMesh);
      const paw = new THREE.Mesh(pawGeo, furDarkMat);
      paw.position.set(0, -0.31, 0.03);
      lower.add(paw);
      this.legs.push({ upper, lower, front: def.front });
    }

    // --- Tail ---
    this.tail = new THREE.Group();
    this.tail.position.set(0, 0.12, -0.58);
    this.body.add(this.tail);
    const tailMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.4, 3, 8), furMat);
    tailMesh.position.set(0, -0.05, -0.2);
    tailMesh.rotation.x = 1.1;
    this.tail.add(tailMesh);
    const tailTip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.2, 5), maneMat);
    tailTip.position.set(0, -0.16, -0.42);
    tailTip.rotation.x = 1.9;
    this.tail.add(tailTip);
  }

  _rand(a, b) {
    return a + Math.random() * (b - a);
  }

  think(dt) {
    const player = this.ctx.player;
    if (!player || !player.alive) return;

    this.phaseTimer += dt;
    const dist = this.distanceToPlayer();

    switch (this.aiPhase) {
      case 'circle': {
        // Circle-strafe around the player at 6-8 units for 1-2.5 s.
        const targetRadius = 7;
        // Tangential movement + radial correction toward targetRadius.
        _tmpA.copy(player.position).sub(this.position);
        _tmpA.y = 0;
        const d = Math.max(0.001, _tmpA.length());
        // Tangent direction (perpendicular), sign by circleDir.
        const tx = (-_tmpA.z / d) * this.circleDir;
        const tz = (_tmpA.x / d) * this.circleDir;
        // Radial correction.
        const radial = (d - targetRadius) * 1.6;
        _tmpB.set(tx + (_tmpA.x / d) * radial, 0, tz + (_tmpA.z / d) * radial);
        if (_tmpB.lengthSq() > 0.0001) {
          _tmpB.normalize();
          this.position.x += _tmpB.x * this.speed * dt;
          this.position.z += _tmpB.z * this.speed * dt;
        }
        this.faceTowards(player.position, dt, 10);

        if (this.phaseTimer >= this.phaseDuration) {
          if (dist < 9 && this.attackCooldown <= 0) {
            this._enterPhase('crouch');
          } else {
            this._enterPhase('circle');
          }
        }
        break;
      }
      case 'crouch': {
        // 0.35 s crouch telegraph before the lunge.
        this.faceTowards(player.position, dt, 14);
        if (this.phaseTimer >= 0.35) {
          this._enterPhase('lunge');
          // Leap at 16 units/s toward the player.
          _tmpA.copy(player.position).sub(this.position);
          _tmpA.y = 0;
          _tmpA.normalize();
          this.lungeVelocity.set(_tmpA.x * 16, 7.5, _tmpA.z * 16);
          this.velocity.y = 7.5;
          if (this.ctx.audio) this.ctx.audio.play('dodge', { position: this.position, volume: 0.5 });
        }
        break;
      }
      case 'lunge': {
        // Move along lunge velocity; bite on contact.
        this.position.x += this.lungeVelocity.x * dt;
        this.position.z += this.lungeVelocity.z * dt;
        this.faceTowards(player.position, dt, 16);
        if (dist < this.radius + (player.radius || 0.6) + 0.5) {
          _tmpA.copy(player.position).sub(this.position);
          _tmpA.y = 0;
          if (_tmpA.lengthSq() > 0.0001) _tmpA.normalize().multiplyScalar(7);
          player.takeDamage(this.damage, { knockback: _tmpA });
          this._enterPhase('retreat');
          break;
        }
        if (this.phaseTimer >= 0.6) {
          this._enterPhase('retreat');
        }
        break;
      }
      case 'retreat': {
        // Back away briefly, then resume circling.
        _tmpA.copy(this.position).sub(player.position);
        _tmpA.y = 0;
        if (_tmpA.lengthSq() > 0.0001) {
          _tmpA.normalize();
          this.position.x += _tmpA.x * this.speed * 0.7 * dt;
          this.position.z += _tmpA.z * this.speed * 0.7 * dt;
        }
        this.faceTowards(player.position, dt, 6);
        if (this.phaseTimer >= 0.8) {
          this._enterPhase('circle');
          this.attackCooldown = 1.4;
        }
        break;
      }
      default:
        this._enterPhase('circle');
    }
  }

  _enterPhase(phase) {
    this.aiPhase = phase;
    this.phaseTimer = 0;
    if (phase === 'circle') {
      this.phaseDuration = this._rand(1.0, 2.5);
      this.circleDir = Math.random() < 0.5 ? 1 : -1;
    }
  }

  animate(dt) {
    const t = this.ctx.time || 0;
    const moving = this.aiPhase === 'circle' || this.aiPhase === 'retreat';
    const airborne = this.position.y > (this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0) + 0.05;

    // Four-legged gallop.
    this.gallopPhase += dt * (moving ? 13 : 3);
    const gp = this.gallopPhase;

    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i];
      const offset = leg.front ? 0 : Math.PI * 0.9;
      const swing = moving ? 0.75 : 0.05;
      leg.upper.rotation.x = Math.sin(gp + offset + (i % 2) * 0.35) * swing;
      leg.lower.rotation.x = Math.max(0, Math.sin(gp + offset + 0.9)) * swing * 1.3;
    }

    if (airborne || this.aiPhase === 'lunge') {
      // Stretched leap pose.
      for (const leg of this.legs) {
        leg.upper.rotation.x = leg.front ? -0.8 : 0.9;
        leg.lower.rotation.x = leg.front ? 0.4 : 0.2;
      }
      this.body.rotation.x = -0.25;
    } else if (this.aiPhase === 'crouch') {
      // Crouched telegraph: body low, head back, jaw open, mouth glowing.
      const k = Math.min(1, this.phaseTimer / 0.35);
      this.body.position.y = 0.72 - k * 0.22;
      this.body.rotation.x = 0.18 * k;
      this.jaw.rotation.x = k * 0.5;
      this.eyes.material.emissiveIntensity = 8.0 + k * 4.0;
      this.mouthMat.emissiveIntensity = k * 5.0;
      this.tail.rotation.x = 0.4 * k;
      return;
    } else {
      this.body.position.y = 0.72;
      this.body.rotation.x = 0;
      this.jaw.rotation.x = Math.max(0, Math.sin(t * 1.7)) * 0.12;
      this.eyes.material.emissiveIntensity = 8.0 + Math.sin(t * 4.2) * 1.2;
      this.mouthMat.emissiveIntensity = 0;
      this.tail.rotation.x = 0;
    }

    // Red mouth glow during the lunge.
    if (this.aiPhase === 'lunge') {
      this.mouthMat.emissiveIntensity = 6.0;
    }

    // Gallop body bob & pitch.
    if (!airborne && this.aiPhase !== 'lunge') {
      this.body.position.y += Math.abs(Math.sin(gp)) * (moving ? 0.06 : 0.015);
      this.body.rotation.x = moving ? Math.sin(gp) * 0.05 : 0;
    }

    // Tail sway.
    this.tail.rotation.y = Math.sin(t * 3.4) * 0.35;

    // Ember trail while running (Hel-fire shedding off the paws).
    if (moving && !airborne && this.ctx.effects) {
      this.emberTimer -= dt;
      if (this.emberTimer <= 0) {
        this.emberTimer = 0.09;
        _tmpC.set(
          this.position.x - Math.sin(this.group.rotation.y) * 0.5 + rand(-0.2, 0.2),
          this.position.y + 0.08,
          this.position.z - Math.cos(this.group.rotation.y) * 0.5 + rand(-0.2, 0.2)
        );
        this.ctx.effects.embers(_tmpC, 2);
      }
    }

    // Hellish breath particles every couple of seconds.
    this.breathTimer -= dt;
    if (this.breathTimer <= 0 && this.ctx.effects) {
      this.breathTimer = this._rand(1.2, 2.8);
      this.head.getWorldPosition(_tmpC);
      _tmpC.y += 0.05;
      this.ctx.effects.sparks(_tmpC, 0xff5a2a, 3, 1.0);
    }
  }

  onDeath() {
    if (this.ctx.audio) this.ctx.audio.play('enemyDie', { position: this.position });
    if (this.ctx.effects) {
      this.ctx.effects.embers(this.position, 14);
      this.ctx.effects.sparks(this.position, 0xff4a20, 10, 4);
    }
  }
}

// ===========================================================================
// FrostGiant (Jötunn) — mountain-striding ice giant (rig-based, SPEC3 W7).
// ===========================================================================

export class FrostGiant extends EnemyBase {
  constructor(ctx) {
    super(ctx, {
      type: 'giant',
      maxHp: 260,
      radius: 1.4,
      height: 5.0,
      speed: 2.4,
      damage: 26,
      score: 400,
    });

    assertRigAssets('FrostGiant');

    // AI: 'chase' -> 'smashWindup' -> 'smash' -> 'chase'
    //     or 'throwWindup' -> 'throw' -> 'chase'
    this.walkPhase = Math.random() * Math.PI * 2;
    this.throwCooldown = rand(2.0, 4.0); // first boulder after a short delay
    this.attackPhase = null;
    this.attackPhaseTime = 0;
    this.smashTelegraph = null;
    this.smashImpactDone = false;
    this.stepShakeTimer = 0;

    // Animation / FX state.
    this.currentAnim = null;
    this.hurtAnimTimer = 0;
    this.eyeIgniteTimer = 0.6;
    this.breathTimer = rand(0.8, 2.0);

    this._buildRig();
    this._buildIceCrystals();
    this._buildClub();
  }

  /** Giants take only 50% knockback. */
  takeDamage(amount, opts = {}) {
    if (opts && opts.knockback) {
      opts = { ...opts, knockback: opts.knockback.clone().multiplyScalar(0.5) };
    }
    const dealt = super.takeDamage(amount, opts);
    if (dealt > 0 && this.alive) {
      playHurtFlinch(this, 'Hit_Knockback');
    }
    return dealt;
  }

  _buildRig() {
    this.rig = createRig({
      key: 'giant',
      height: 5.0,
      parts: [
        'hair/Hair_Long.gltf',
        'hair/Hair_Beard.gltf',
        'outfit/Male_Peasant_Legs.gltf',
        'outfit/Male_Peasant_Feet.gltf',
        // No Peasant tunic: bare icy torso.
      ],
      skinMap: 'assets/villains/giant_skin.jpg',
      skinColor: 0xffffff,
      skinRoughness: 0.75,
      clothMap: 'assets/villains/giant_cloth.jpg',
      clothColor: 0xffffff,
      hairColor: 0xe8f4ff, // frosted white
      eyeGlow: { color: 0x9ff0ff, intensity: 10, size: 0.05 },
      hideEyes: true,
      // Hulking: wider spine/clavicles, thicker arms (non-length axes).
      boneScale: {
        spine_03: [1.15, 1.15, 1],
        clavicle_l: [1.15, 1.15, 1],
        clavicle_r: [1.15, 1.15, 1],
        upperarm_l: [1.15, 1, 1.15],
        upperarm_r: [1.15, 1, 1.15],
        lowerarm_l: [1.15, 1, 1.15],
        lowerarm_r: [1.15, 1, 1.15],
      },
      // Slight forward stoop of a mountain-striding jötunn.
      boneRot: {
        spine_02: [0.1, 0, 0],
        neck_01: [0.08, 0, 0],
      },
    });

    this.group.add(this.rig.group);
    registerRigFlash(this, this.rig);

    this.rig.play('Walk_Loop', { fade: 0.0001, timeScale: 0.6 });
    this.currentAnim = 'Walk_Loop';
  }

  /** Emissive cyan ice crystal clusters (toneMapped false so they bloom). */
  _makeIceCluster(scale = 1) {
    const cluster = new THREE.Group();
    const iceMat = new THREE.MeshStandardMaterial({
      color: 0x9fd8f0,
      emissive: 0x35c8ff,
      emissiveIntensity: 2.5,
      roughness: 0.2,
      metalness: 0.1,
      toneMapped: false,
      flatShading: true,
    });
    rememberBaseEmissive(iceMat);
    const shardGeo = new THREE.ConeGeometry(0.14, 0.9, 5);
    const defs = [
      [0, 0.45, 0, 0, 0, 1.0],
      [0.16, 0.3, 0.08, 0.35, -0.2, 0.65],
      [-0.14, 0.26, -0.06, -0.3, 0.25, 0.55],
      [0.04, 0.2, 0.18, 0.5, 0.4, 0.45],
    ];
    for (const [x, y, z, rx, rz, s] of defs) {
      const shard = new THREE.Mesh(shardGeo, iceMat);
      shard.position.set(x, y, z);
      shard.rotation.set(rx, 0, rz);
      shard.scale.setScalar(s);
      shard.castShadow = true;
      cluster.add(shard);
    }
    cluster.scale.setScalar(scale);
    registerFlashMesh(cluster);
    return cluster;
  }

  _buildIceCrystals() {
    const rig = this.rig;
    // Clusters on the clavicles (shoulders), upper back and forearms.
    rig.attach('clavicle_l', this._makeIceCluster(1.1), [0, 0.28, -0.1], [0, 0, 0.5]);
    rig.attach('clavicle_r', this._makeIceCluster(1.1), [0, 0.28, -0.1], [0, 0, -0.5]);
    rig.attach('spine_03', this._makeIceCluster(1.4), [0, 0.1, -0.42], [1.9, 0, 0]);
    rig.attach('lowerarm_l', this._makeIceCluster(0.7), [0, 0.1, -0.12], [1.2, 0, 0.3]);
    rig.attach('lowerarm_r', this._makeIceCluster(0.7), [0, 0.1, -0.12], [1.2, 0, -0.3]);
  }

  _buildClub() {
    const woodMat = enemyMaterial(0x4a3a28, { roughness: 0.95 });
    const iceMat = new THREE.MeshStandardMaterial({
      color: 0x9fd8f0,
      emissive: 0x35c8ff,
      emissiveIntensity: 1.6,
      roughness: 0.25,
      metalness: 0.15,
      toneMapped: false,
      flatShading: true,
    });
    rememberBaseEmissive(iceMat);

    // Ice-crusted club (tree trunk with ice), held blade-down in the right hand.
    const club = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.34, 2.6, 8), woodMat);
    trunk.position.y = 1.1;
    trunk.castShadow = true;
    club.add(trunk);
    registerFlashMesh(trunk);
    // Broken root stubs near the grip end.
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.4;
      const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.5, 5), woodMat);
      stub.position.set(Math.sin(a) * 0.3, 0.15, Math.cos(a) * 0.3);
      stub.rotation.set(Math.cos(a) * 0.8, 0, Math.sin(a) * 0.8);
      club.add(stub);
    }
    // Ice crust on the club head.
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const crust = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.45, 5), iceMat);
      crust.position.set(Math.sin(a) * 0.26, 2.25 - (i % 2) * 0.3, Math.cos(a) * 0.26);
      crust.rotation.set(Math.cos(a) * 0.9, 0, Math.sin(a) * 0.9);
      club.add(crust);
    }
    const clubCap = new THREE.Mesh(new THREE.DodecahedronGeometry(0.34, 0), iceMat);
    clubCap.position.y = 2.55;
    club.add(clubCap);
    registerFlashMesh(clubCap);

    this.club = club;
    // Grip in the hand, head pointing up-back at rest.
    this.rig.attach('hand_r', club, [0, 0.05, 0.03], [-0.5, 0, 0]);
  }

  think(dt) {
    const player = this.ctx.player;
    if (!player || !player.alive) return;

    this.throwCooldown -= dt;
    const dist = this.distanceToPlayer();

    switch (this.state) {
      case 'chase': {
        this.attackPhase = null;
        if (dist <= 4.5) {
          // Overhead club smash.
          this.state = 'smashWindup';
          this.stateTime = 0;
          this.attackPhase = 'smashWindup';
          this.attackPhaseTime = 0;
          this.smashImpactDone = false;
          this.faceTowards(player.position, dt, 4);
          // Telegraph: circle radius 3.5 in front of the giant.
          _tmpA.set(
            this.position.x + Math.sin(this.group.rotation.y) * 3.0,
            this.position.y,
            this.position.z + Math.cos(this.group.rotation.y) * 3.0
          );
          this.smashTelegraph = makeTelegraph(this.ctx, _tmpA, 3.5, 0.9, 0xff3322);
          if (this.ctx.audio) this.ctx.audio.play('giantRoar', { position: this.position, volume: 0.6 });
          // Windup + impact animation window.
          this.rig.playOnce('Sword_Heavy_Combo', { fade: 0.15, timeScale: 1.0 });
          this.currentAnim = 'Sword_Heavy_Combo';
        } else if (dist >= 10 && dist <= 30 && this.throwCooldown <= 0) {
          // Rip an ice boulder and throw it.
          this.state = 'throwWindup';
          this.stateTime = 0;
          this.attackPhase = 'throwWindup';
          this.attackPhaseTime = 0;
          this.faceTowards(player.position, dt, 4);
          this.rig.playOnce('OverhandThrow', { fade: 0.15, timeScale: 1.0 });
          this.currentAnim = 'OverhandThrow';
        } else if (dist > 3.6) {
          this.moveTowards(player.position, this.speed, dt);
        }
        break;
      }
      case 'smashWindup': {
        this.attackPhaseTime += dt;
        this.faceTowards(player.position, dt, 3);
        if (this.attackPhaseTime >= 0.9) {
          this.state = 'smash';
          this.stateTime = 0;
          this.attackPhase = 'smash';
          this.attackPhaseTime = 0;
          if (this.ctx.audio) this.ctx.audio.play('slam', { position: this.position });
        }
        break;
      }
      case 'smash': {
        this.attackPhaseTime += dt;
        if (!this.smashImpactDone && this.attackPhaseTime >= 0.12) {
          this.smashImpactDone = true;
          // Impact point: 3 units in front.
          const yaw = this.group.rotation.y;
          _tmpA.set(
            this.position.x + Math.sin(yaw) * 3.0,
            this.position.y,
            this.position.z + Math.cos(yaw) * 3.0
          );
          _tmpA.y = this.ctx.world ? this.ctx.world.getHeight(_tmpA.x, _tmpA.z) : _tmpA.y;

          // Damage in the telegraph circle.
          if (
            player.alive &&
            horizDist(_tmpA, player.position) <= 3.5 + (player.radius || 0.6)
          ) {
            _tmpB.copy(player.position).sub(_tmpA);
            _tmpB.y = 0;
            if (_tmpB.lengthSq() > 0.0001) _tmpB.normalize().multiplyScalar(14);
            player.takeDamage(this.damage, { knockback: _tmpB });
          }
          // Feedback.
          if (this.ctx.effects) {
            this.ctx.effects.shockwave(_tmpA, 5, 0x9fd8ff, 0.5);
            this.ctx.effects.iceShatter(_tmpA, 18);
            this.ctx.effects.dust(_tmpA, 14);
            this.ctx.effects.shake(0.45, 0.35);
            this.ctx.effects.groundDecal(_tmpA, 3.2, 0x223344, 4);
          }
          if (this.smashTelegraph) {
            this.smashTelegraph.done = true; // stop filling; it fades via manager cleanup
          }
        }
        if (this.attackPhaseTime >= 0.5) {
          this.state = 'chase';
          this.stateTime = 0;
          this.attackPhase = null;
          this.attackCooldown = 1.6;
        }
        break;
      }
      case 'throwWindup': {
        this.attackPhaseTime += dt;
        this.faceTowards(player.position, dt, 5);
        if (this.attackPhaseTime >= 0.8) {
          this.state = 'throw';
          this.stateTime = 0;
          this.attackPhase = 'throw';
          this.attackPhaseTime = 0;
          this.throwCooldown = 6.0;
          // Lob an ice boulder at the player's position.
          _tmpB.set(
            this.position.x + Math.sin(this.group.rotation.y) * 1.2,
            this.position.y + 4.2,
            this.position.z + Math.cos(this.group.rotation.y) * 1.2
          );
          _tmpA.copy(player.position);
          _tmpA.y += 1.0;
          if (this.ctx.enemies && this.ctx.enemies.spawnProjectile) {
            this.ctx.enemies.spawnProjectile({
              kind: 'iceBoulder',
              from: _tmpB.clone(),
              to: _tmpA,
              speed: 16,
              damage: 20,
              arcHeight: 5,
              radius: 0.7,
            });
          }
          if (this.ctx.audio) this.ctx.audio.play('throw', { position: this.position, pitch: 0.7 });
        }
        break;
      }
      case 'throw': {
        this.attackPhaseTime += dt;
        if (this.attackPhaseTime >= 0.4) {
          this.state = 'chase';
          this.stateTime = 0;
          this.attackPhase = null;
        }
        break;
      }
      default:
        this.state = 'chase';
    }
  }

  animate(dt) {
    const t = this.ctx.time || 0;
    const rig = this.rig;
    const moving = this.state === 'chase' && this.distanceToPlayer() > 3.6;

    // --- Animation state selection ---
    if (this.hurtAnimTimer > 0) {
      this.hurtAnimTimer -= dt;
      if (this.hurtAnimTimer <= 0 && !this.attackPhase) {
        this.rig.play('Walk_Loop', { fade: 0.25, timeScale: 0.6 });
        this.currentAnim = 'Walk_Loop';
      }
    } else if (!this.attackPhase) {
      if (this.currentAnim !== 'Walk_Loop') {
        this.rig.play('Walk_Loop', { fade: 0.3, timeScale: 0.6 });
        this.currentAnim = 'Walk_Loop';
      }
    }

    // --- Heavy stomping walk phase (drives footfall feedback) ---
    this.walkPhase += dt * (moving ? 3.4 : 0.9);
    const wp = this.walkPhase;

    // Stomp feedback: shake + dust on each footfall when close to the player.
    this.stepShakeTimer -= dt;
    if (moving) {
      const prev = Math.sin(wp - dt * 3.4);
      const curr = Math.sin(wp);
      if ((prev > 0 && curr <= 0) || (prev < 0 && curr >= 0)) {
        if (this.distanceToPlayer() < 18 && this.ctx.effects && this.stepShakeTimer <= 0) {
          this.stepShakeTimer = 0.25;
          this.ctx.effects.shake(0.12, 0.18);
          this.ctx.effects.dust(this.position, 6);
          if (this.ctx.audio) this.ctx.audio.play('footstep', { position: this.position, pitch: 0.5, volume: 0.8 });
        }
      }
    }

    // --- Mixer + shaping ---
    rig.update(dt);

    // --- Eye glow: ignite on spawn, then slow icy pulse ---
    const eyeMat = rig.materials.eyeGlow;
    if (eyeMat) {
      if (this.eyeIgniteTimer > 0) {
        this.eyeIgniteTimer -= dt;
        applyEyeIgnition(rig, Math.max(0, 1 - this.eyeIgniteTimer / 0.6));
      } else {
        const pulse = 1.0 + 0.2 * Math.sin(t * 2.3);
        eyeMat.color.copy(eyeMat.userData.baseColor).multiplyScalar(pulse);
      }
    }

    // --- Frost breath particles from the mouth area in idle ---
    this.breathTimer -= dt;
    if (this.breathTimer <= 0 && this.ctx.effects) {
      this.breathTimer = rand(1.4, 3.2);
      const head = rig.bones.Head;
      if (head) {
        head.getWorldPosition(_tmpC);
        _tmpC.y -= 0.25; // mouth area
        _tmpC.x += Math.sin(this.group.rotation.y) * 0.45;
        _tmpC.z += Math.cos(this.group.rotation.y) * 0.45;
        this.ctx.effects.sparks(_tmpC, 0xbfe6ff, 5, 1.2);
      }
    }
  }

  onDeath() {
    if (this.ctx.audio) this.ctx.audio.play('enemyDie', { position: this.position, pitch: 0.6 });
    if (this.ctx.effects) {
      this.ctx.effects.iceShatter(this.position, 25);
      this.ctx.effects.rockDebris(this.position, 12);
      this.ctx.effects.shake(0.3, 0.3);
    }
    // Death01 clamps on its last frame; the base sink/fade takes over.
    if (this.rig) {
      this.rig.play('Death01', { loop: false, fade: 0.15, clampWhenFinished: true });
      this.currentAnim = 'Death01';
    }
  }

  /**
   * EnemyBase skips animate() while dying; drive the mixer manually so the
   * Death01 clip keeps playing during the sink/fade.
   */
  update(dt) {
    super.update(dt);
    if (!this.alive && this.rig) {
      this.rig.update(dt);
    }
  }

  /**
   * The rig's geometries are shared with the rigFactory template: detach the
   * rig group before the base dispose traversal so template geometry is never
   * disposed, then dispose the per-instance cloned materials.
   */
  dispose() {
    disposeRig(this);
    super.dispose();
  }
}

// ===========================================================================
// Projectile — ice boulders, frost bolts, whetstone shards.
// ===========================================================================

class Projectile {
  /**
   * @param {Object} ctx - shared ctx
   * @param {Object} opts - { kind, from, to, speed, damage, arcHeight, radius }
   */
  constructor(ctx, opts) {
    this.ctx = ctx;
    this.kind = opts.kind || 'iceBoulder';
    this.from = opts.from.clone();
    this.to = opts.to.clone();
    this.speed = opts.speed || 18;
    this.damage = opts.damage || 15;
    this.arcHeight = opts.arcHeight != null ? opts.arcHeight : 0;
    this.radius = opts.radius || 0.5;
    this.alive = true;
    this.hitPlayer = false;
    this.age = 0;
    this.maxAge = 6; // safety: never fly forever

    // Parametric flight: t in [0, T]; position = lerp(from, to) + arc bump.
    _tmpA.copy(this.to).sub(this.from);
    this.flightTime = Math.max(0.25, _tmpA.length() / this.speed);
    this.t = 0;

    this.mesh = this._buildMesh();
    this.mesh.position.copy(this.from);
    ctx.scene.add(this.mesh);

    this.spin = new THREE.Vector3(
      (Math.random() - 0.5) * 10,
      (Math.random() - 0.5) * 10,
      (Math.random() - 0.5) * 10
    );
  }

  _buildMesh() {
    let mesh;
    if (this.kind === 'whetstone') {
      // Long grey hone stone: stretched, jittered box with chipped ends.
      const group = new THREE.Group();
      const stoneMat = enemyMaterial(0x8a8a85, { roughness: 0.95, flatShading: true });
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, 1.6, 2, 2, 4), stoneMat);
      // Jitter vertices for a rough quarried look.
      const pos = body.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        pos.setXYZ(
          i,
          pos.getX(i) + (Math.random() - 0.5) * 0.08,
          pos.getY(i) + (Math.random() - 0.5) * 0.08,
          pos.getZ(i) + (Math.random() - 0.5) * 0.1
        );
      }
      body.geometry.computeVertexNormals();
      body.castShadow = true;
      group.add(body);
      // Chipped tip wedge.
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.4, 5), stoneMat);
      tip.position.z = 0.95;
      tip.rotation.x = Math.PI / 2;
      group.add(tip);
      mesh = group;
    } else if (this.kind === 'frostBolt') {
      // Glowing cyan sphere with an additive halo shell.
      const group = new THREE.Group();
      const coreMat = new THREE.MeshStandardMaterial({
        color: 0x66d9ff,
        emissive: 0x33bbff,
        emissiveIntensity: 3.0,
        roughness: 0.2,
      });
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), coreMat);
      group.add(core);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0x9fe6ff,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const halo = new THREE.Mesh(new THREE.SphereGeometry(0.4, 12, 10), haloMat);
      group.add(halo);
      mesh = group;
    } else {
      // iceBoulder: icy dodecahedron.
      const iceMat = enemyMaterial(0xa8d8ee, {
        roughness: 0.3,
        metalness: 0.1,
        emissive: 0x1a4a66,
        emissiveIntensity: 0.5,
        flatShading: true,
      });
      const boulder = new THREE.Mesh(new THREE.DodecahedronGeometry(0.55, 0), iceMat);
      // Slightly irregular scale.
      boulder.scale.set(1.0, 0.85 + Math.random() * 0.3, 0.9 + Math.random() * 0.25);
      boulder.castShadow = true;
      mesh = new THREE.Group();
      mesh.add(boulder);
    }
    return mesh;
  }

  /** Current world position (parametric parabola from -> to). */
  positionAt(out) {
    const k = Math.min(1, this.t / this.flightTime);
    out.lerpVectors(this.from, this.to, k);
    if (this.arcHeight > 0) {
      out.y += 4 * this.arcHeight * k * (1 - k);
    }
    return out;
  }

  update(dt) {
    if (!this.alive) return;
    this.age += dt;
    this.t += dt;

    this.positionAt(_tmpA);
    this.mesh.position.copy(_tmpA);

    // Spin.
    this.mesh.rotation.x += this.spin.x * dt;
    this.mesh.rotation.y += this.spin.y * dt;
    this.mesh.rotation.z += this.spin.z * dt;

    // Frost bolt trail sparks.
    if (this.kind === 'frostBolt' && this.ctx.effects && Math.random() < dt * 30) {
      this.ctx.effects.sparks(_tmpA, 0x9fe6ff, 2, 1.5);
    }

    // Player hit check: within radius + player.radius (horizontal + vertical).
    const player = this.ctx.player;
    if (player && player.alive && !this.hitPlayer) {
      const pr = player.radius || 0.6;
      const dx = _tmpA.x - player.position.x;
      const dz = _tmpA.z - player.position.z;
      const dy = _tmpA.y - (player.position.y + player.height * 0.5);
      const distSq = dx * dx + dz * dz + dy * dy * 0.5;
      const hitDist = this.radius + pr;
      if (distSq <= hitDist * hitDist) {
        this.hitPlayer = true;
        _tmpB.copy(player.position).sub(_tmpA);
        _tmpB.y = 0;
        if (_tmpB.lengthSq() > 0.0001) _tmpB.normalize().multiplyScalar(8);
        player.takeDamage(this.damage, { knockback: _tmpB });
        this._explode();
        return;
      }
    }

    // Ground impact.
    const groundY = this.ctx.world ? this.ctx.world.getHeight(_tmpA.x, _tmpA.z) : 0;
    if (_tmpA.y <= groundY + 0.15 || this.age >= this.maxAge) {
      _tmpA.y = groundY;
      this._explodeAt(_tmpA);
      return;
    }
  }

  _explode() {
    this.positionAt(_tmpA);
    this._explodeAt(_tmpA);
  }

  _explodeAt(pos) {
    if (!this.alive) return;
    this.alive = false;

    const fx = this.ctx.effects;
    const audio = this.ctx.audio;
    if (fx) {
      if (this.kind === 'whetstone') {
        fx.rockDebris(pos, 20);
        fx.shockwave(pos, 3.5, 0xbba98a, 0.4);
        fx.shake(0.25, 0.25);
        fx.groundDecal(pos, 2.2, 0x33302a, 3);
      } else {
        fx.iceShatter(pos, 22);
        fx.shockwave(pos, 2.5, 0x9fd8ff, 0.35);
      }
    }
    if (audio) {
      audio.play(this.kind === 'whetstone' ? 'rockImpact' : 'iceShatter', { position: pos });
    }

    // Small AoE (2.5 m) damage to the player.
    const player = this.ctx.player;
    if (player && player.alive && !this.hitPlayer) {
      if (horizDist(pos, player.position) <= 2.5) {
        _tmpB.copy(player.position).sub(pos);
        _tmpB.y = 0;
        if (_tmpB.lengthSq() > 0.0001) _tmpB.normalize().multiplyScalar(6);
        player.takeDamage(Math.round(this.damage * 0.5), { knockback: _tmpB });
      }
    }

    this.dispose();
  }

  dispose() {
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
    this.mesh.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) if (m) m.dispose();
      }
    });
  }
}

// ===========================================================================
// EnemyManager
// ===========================================================================

export class EnemyManager {
  /**
   * @param {Object} ctx - shared ctx (everything except pickups at construction;
   *   pickups is used lazily in handleKill, which only runs during play).
   */
  constructor(ctx) {
    this.ctx = ctx;
    this.list = []; // all enemies (alive and dying)
    this.projectiles = [];
    this.boss = null;
  }

  // -------------------------------------------------------------------------
  // Spawning
  // -------------------------------------------------------------------------

  /**
   * Creates an enemy of the given type at the given position with a
   * rise-from-ground spawn effect. Invulnerable while rising.
   * @param {'draugr'|'wolf'|'giant'|'wraith'|'brute'|'wyrm'|'boss'} type
   * @param {THREE.Vector3} position
   * @returns {EnemyBase}
   */
  spawn(type, position) {
    let enemy;
    if (type === 'boss') {
      enemy = new Hrungnir(this.ctx);
      this.boss = enemy;
      if (this.ctx.hud && this.ctx.hud.setBoss) {
        this.ctx.hud.setBoss(enemy);
      }
    } else if (type === 'wolf') {
      enemy = new FrostWolf(this.ctx);
    } else if (type === 'giant') {
      enemy = new FrostGiant(this.ctx);
    } else if (type === 'wraith') {
      enemy = new ShadowWraith(this.ctx);
    } else if (type === 'brute') {
      enemy = new MuspelBrute(this.ctx);
    } else if (type === 'wyrm') {
      enemy = new NidhoggWyrm(this.ctx);
    } else {
      enemy = new Draugr(this.ctx);
    }

    // Place at the requested position, then sink 2 units below the ground.
    const groundY = this.ctx.world ? this.ctx.world.getHeight(position.x, position.z) : position.y || 0;
    enemy.position.set(position.x, groundY - 2.0, position.z);
    enemy.group.visible = true;

    // Rising spawn state (handled here in the manager).
    enemy.spawnTimer = 0.8;
    enemy.rising = true;
    enemy.invulnerable = true;
    enemy.riseStartY = groundY - 2.0;
    enemy.riseEndY = groundY;

    // Wrap takeDamage so hits during the rise are ignored (enemyBase has no
    // built-in invulnerability check).
    const baseTakeDamage = enemy.takeDamage.bind(enemy);
    enemy.takeDamage = (amount, opts) => {
      if (enemy.invulnerable || enemy.rising) return 0;
      return baseTakeDamage(amount, opts);
    };

    // Spawn effects: dark smoky burst + dust + ice shards + rumble.
    if (this.ctx.effects) {
      _tmpA.set(position.x, groundY + 0.1, position.z);
      // Dark smoke: slow dark sparks rising from the grave.
      this.ctx.effects.sparks(_tmpA, 0x2a3038, type === 'boss' ? 24 : type === 'giant' ? 16 : 10, 2.5);
      this.ctx.effects.dust(_tmpA, type === 'boss' ? 30 : type === 'giant' ? 18 : 12);
      if (type === 'wolf') {
        // Hel-wolves burst out in embers.
        this.ctx.effects.embers(_tmpA, 12);
      }
      if (type === 'giant' || type === 'boss') {
        this.ctx.effects.iceShatter(_tmpA, type === 'boss' ? 20 : 12);
        this.ctx.effects.shake(type === 'boss' ? 0.7 : 0.35, 0.5);
      }
    }
    if (this.ctx.audio) {
      this.ctx.audio.play(
        type === 'boss' ? 'bossRoar' : type === 'giant' ? 'giantRoar' : 'rockImpact',
        { position: enemy.position, volume: type === 'draugr' || type === 'wolf' ? 0.5 : 1.0 }
      );
    }

    this.list.push(enemy);
    return enemy;
  }

  // -------------------------------------------------------------------------
  // Per-frame update
  // -------------------------------------------------------------------------

  update(dt) {
    // Telegraphs (attack warning circles) live in enemyBase's module list.
    updateTelegraphs(dt);

    // --- Enemies ---
    for (let i = this.list.length - 1; i >= 0; i--) {
      const enemy = this.list[i];

      if (enemy.rising) {
        this._updateRising(enemy, dt);
        continue;
      }

      enemy.update(dt);

      if (enemy.dead) {
        this.list.splice(i, 1);
      }
    }

    // --- Projectiles ---
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.update(dt);
      if (!p.alive) {
        this.projectiles.splice(i, 1);
      }
    }
  }

  _updateRising(enemy, dt) {
    enemy.spawnTimer -= dt;
    const k = 1 - Math.max(0, enemy.spawnTimer) / 0.8; // 0 -> 1 over the rise
    // Ease-out rise with a slight overshoot settle.
    const eased = 1 - (1 - k) * (1 - k) * (1 - k);
    enemy.position.y = enemy.riseStartY + (enemy.riseEndY - enemy.riseStartY) * eased;

    // Rumbling dust + dark smoke while breaking through the surface.
    if (this.ctx.effects && Math.random() < dt * 20) {
      _tmpA.set(
        enemy.position.x + (Math.random() - 0.5) * enemy.radius * 2,
        enemy.riseEndY + 0.05,
        enemy.position.z + (Math.random() - 0.5) * enemy.radius * 2
      );
      this.ctx.effects.dust(_tmpA, 2);
      if (Math.random() < 0.5) {
        this.ctx.effects.sparks(_tmpA, 0x2a3038, 2, 1.5);
      }
    }

    if (enemy.spawnTimer <= 0) {
      enemy.position.y = enemy.riseEndY;
      enemy.rising = false;
      enemy.invulnerable = false;
      if (this.ctx.effects) {
        _tmpA.copy(enemy.position);
        this.ctx.effects.dust(_tmpA, enemy.isBoss ? 24 : 8);
        this.ctx.effects.sparks(_tmpA, 0x2a3038, enemy.isBoss ? 16 : 8, 2.0);
        if (enemy.isBoss) this.ctx.effects.shake(0.5, 0.4);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  /**
   * Alive enemies whose horizontal distance minus their radius is <= r.
   * @param {THREE.Vector3} pos
   * @param {number} r
   * @returns {EnemyBase[]}
   */
  getInRadius(pos, r) {
    const result = [];
    for (const e of this.list) {
      if (!e.alive || e.rising) continue;
      if (horizDist(pos, e.position) - e.radius <= r) {
        result.push(e);
      }
    }
    return result;
  }

  /**
   * Nearest alive enemy within maxDist (horizontal), or null.
   * @param {THREE.Vector3} pos
   * @param {number} maxDist
   * @returns {EnemyBase|null}
   */
  getNearest(pos, maxDist) {
    let best = null;
    let bestDist = maxDist;
    for (const e of this.list) {
      if (!e.alive || e.rising) continue;
      const d = horizDist(pos, e.position);
      if (d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    return best;
  }

  /** Number of alive (not dying, not rising) enemies. */
  aliveCount() {
    let n = 0;
    for (const e of this.list) {
      if (e.alive && !e.rising) n++;
    }
    return n;
  }

  // -------------------------------------------------------------------------
  // Projectiles
  // -------------------------------------------------------------------------

  /**
   * Spawns a lobbed (parabolic) or straight projectile.
   * @param {Object} opts - { kind:'iceBoulder'|'frostBolt'|'whetstone',
   *   from: Vector3, to: Vector3, speed, damage, arcHeight, radius }
   * @returns {Projectile}
   */
  spawnProjectile(opts) {
    const projectile = new Projectile(this.ctx, {
      kind: opts.kind || 'iceBoulder',
      from: opts.from,
      to: opts.to,
      speed: opts.speed != null ? opts.speed : 18,
      damage: opts.damage != null ? opts.damage : 15,
      arcHeight: opts.arcHeight != null ? opts.arcHeight : 0,
      radius: opts.radius != null ? opts.radius : 0.5,
    });
    this.projectiles.push(projectile);
    return projectile;
  }

  // -------------------------------------------------------------------------
  // Kills & drops
  // -------------------------------------------------------------------------

  /**
   * Called by EnemyBase.takeDamage when an enemy's hp reaches 0.
   * Adds score, rolls drops, and handles boss-defeat bookkeeping.
   * @param {EnemyBase} enemy
   */
  handleKill(enemy) {
    if (this.ctx.game && this.ctx.game.addScore) {
      this.ctx.game.addScore(enemy.score);
    }

    if (enemy.isBoss) {
      // Guaranteed several drops around the fallen giant.
      if (this.ctx.pickups && this.ctx.pickups.spawn) {
        for (let i = 0; i < 3; i++) {
          _tmpA.set(
            enemy.position.x + (Math.random() - 0.5) * 6,
            enemy.position.y,
            enemy.position.z + (Math.random() - 0.5) * 6
          );
          this.ctx.pickups.spawn('mead', _tmpA);
        }
        for (let i = 0; i < 3; i++) {
          _tmpA.set(
            enemy.position.x + (Math.random() - 0.5) * 6,
            enemy.position.y,
            enemy.position.z + (Math.random() - 0.5) * 6
          );
          this.ctx.pickups.spawn('rune', _tmpA);
        }
      }
      this.boss = null;
      if (this.ctx.hud && this.ctx.hud.setBoss) {
        this.ctx.hud.setBoss(null);
      }
      if (this.ctx.game && this.ctx.game.onBossDefeated) {
        this.ctx.game.onBossDefeated();
      }
      return;
    }

    // Regular drops: 35% mead, 30% rune (independent rolls).
    if (this.ctx.pickups && this.ctx.pickups.spawn) {
      if (Math.random() < 0.35) {
        this.ctx.pickups.spawn('mead', enemy.position);
      }
      if (Math.random() < 0.3) {
        this.ctx.pickups.spawn('rune', enemy.position);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Cleanup
  // -------------------------------------------------------------------------

  /**
   * Removes every enemy and projectile immediately (wave restart / reset).
   */
  clearAll() {
    clearTelegraphs();

    for (const enemy of this.list) {
      // Dispose rig cloned materials + detach the rig group (its geometry is
      // shared with the rigFactory template and must NOT be disposed here).
      if (enemy.rig) {
        disposeRig(enemy);
      }
      if (enemy.group && enemy.group.parent) {
        enemy.group.parent.remove(enemy.group);
      }
      // Dispose geometries/materials (same traversal as EnemyBase.dispose,
      // but safe even if dispose already ran).
      if (enemy.group) {
        enemy.group.traverse((obj) => {
          if (obj.geometry && !obj.geometry.__sharedTelegraphGeometry) {
            obj.geometry.dispose();
          }
          if (obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const mat of mats) {
              if (!mat) continue;
              if (mat.map) mat.map.dispose();
              if (mat.emissiveMap && mat.emissiveMap !== mat.map) mat.emissiveMap.dispose();
              mat.dispose();
            }
          }
        });
      }
      if (enemy.hitFlashMeshes) enemy.hitFlashMeshes.length = 0;
      enemy.dead = true;
    }
    this.list.length = 0;

    for (const p of this.projectiles) {
      p.alive = false;
      p.dispose();
    }
    this.projectiles.length = 0;

    this.boss = null;
  }
}