// js/entities/enemyBase.js
// Base class for all enemies + telegraph helper + material helper.
// Contract: SPEC.md section "js/entities/enemyBase.js".

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Module-level telegraph list. EnemyManager calls updateTelegraphs(dt) each
// frame; telegraphs created via makeTelegraph() are updated & auto-removed.
// ---------------------------------------------------------------------------
const activeTelegraphs = [];

// Shared geometries for telegraphs (unit sized; scaled per telegraph).
let telegraphRingGeometry = null;
let telegraphFillGeometry = null;

function getTelegraphRingGeometry() {
  if (!telegraphRingGeometry) {
    // Unit ring: outer radius 1, inner radius 0.86, lying in XZ plane.
    telegraphRingGeometry = new THREE.RingGeometry(0.86, 1.0, 48, 1);
    telegraphRingGeometry.rotateX(-Math.PI / 2);
  }
  return telegraphRingGeometry;
}

function getTelegraphFillGeometry() {
  if (!telegraphFillGeometry) {
    // Unit filled disc: radius 1, lying in XZ plane.
    telegraphFillGeometry = new THREE.CircleGeometry(1.0, 40, 0, Math.PI * 2);
    telegraphFillGeometry.rotateX(-Math.PI / 2);
  }
  return telegraphFillGeometry;
}

/**
 * Creates a flat ring + inner fill circle on the ground that pulses and fills
 * over `duration` seconds, then auto-removes itself. Managed by the module
 * level list updated through updateTelegraphs(dt).
 *
 * @param {THREE.Scene} ctx - shared ctx object (uses ctx.scene, ctx.world)
 * @param {THREE.Vector3} pos - center position on the ground (y is re-snapped)
 * @param {number} radius - final radius of the telegraph in meters
 * @param {number} duration - seconds until the attack lands / telegraph ends
 * @param {number} color - hex color (default 0xff3322, warning red)
 * @returns {{ mesh: THREE.Group, done: boolean }}
 */
export function makeTelegraph(ctx, pos, radius, duration, color = 0xff3322) {
  const group = new THREE.Group();

  // Snap to terrain height, slightly above ground to avoid z-fighting.
  const groundY = ctx.world ? ctx.world.getHeight(pos.x, pos.z) : (pos.y || 0);
  group.position.set(pos.x, groundY + 0.06, pos.z);

  // --- Outer ring (static outline, pulses in opacity) ---
  const ringMaterial = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const ring = new THREE.Mesh(getTelegraphRingGeometry(), ringMaterial);
  ring.scale.set(radius, 1, radius);
  ring.renderOrder = 5;
  group.add(ring);

  // --- Inner fill circle (scales from 0 to 1 over duration) ---
  const fillMaterial = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const fill = new THREE.Mesh(getTelegraphFillGeometry(), fillMaterial);
  fill.scale.set(0.001, 1, 0.001);
  fill.renderOrder = 4;
  group.add(fill);

  ctx.scene.add(group);

  const telegraph = {
    mesh: group,
    ring,
    fill,
    ringMaterial,
    fillMaterial,
    radius,
    duration: Math.max(0.01, duration),
    elapsed: 0,
    done: false,
  };
  activeTelegraphs.push(telegraph);
  return telegraph;
}

/**
 * Removes a telegraph immediately (e.g. when the attack is interrupted).
 * @param {{ mesh: THREE.Group, done: boolean }} telegraph
 */
function removeTelegraph(telegraph) {
  const idx = activeTelegraphs.indexOf(telegraph);
  if (idx !== -1) activeTelegraphs.splice(idx, 1);
  if (telegraph.mesh.parent) telegraph.mesh.parent.remove(telegraph.mesh);
  telegraph.ringMaterial.dispose();
  telegraph.fillMaterial.dispose();
  telegraph.done = true;
}

/**
 * Updates all active telegraphs. Called by EnemyManager.update(dt) each frame.
 * Fills scale 0 -> 1 over the duration, rings pulse, everything fades out and
 * disposes itself when done.
 * @param {number} dt - delta time in seconds
 */
export function updateTelegraphs(dt) {
  for (let i = activeTelegraphs.length - 1; i >= 0; i--) {
    const t = activeTelegraphs[i];
    t.elapsed += dt;
    const frac = Math.min(1, t.elapsed / t.duration);

    // Fill grows from 0 to full radius (ease-out so it feels urgent near end).
    const eased = 1 - (1 - frac) * (1 - frac);
    const s = Math.max(0.001, eased * t.radius);
    t.fill.scale.set(s, 1, s);
    t.fillMaterial.opacity = 0.25 + 0.25 * frac;

    // Ring pulses faster as completion approaches.
    const pulse = 0.6 + 0.4 * Math.abs(Math.sin(t.elapsed * (6 + 10 * frac)));
    t.ringMaterial.opacity = pulse;

    // Slight ring breathing scale.
    const breathe = 1 + 0.03 * Math.sin(t.elapsed * 12);
    t.ring.scale.set(t.radius * breathe, 1, t.radius * breathe);

    if (frac >= 1) {
      removeTelegraph(t);
    }
  }
}

/**
 * Removes every active telegraph (used on wave restart / clearAll).
 */
export function clearTelegraphs() {
  while (activeTelegraphs.length > 0) {
    removeTelegraph(activeTelegraphs[activeTelegraphs.length - 1]);
  }
}

// ---------------------------------------------------------------------------
// Material helper
// ---------------------------------------------------------------------------

/**
 * Creates a NEW MeshStandardMaterial for enemy meshes. Emissive defaults to
 * black so subclasses can flash it white on hit (see hitFlashMeshes).
 * Each enemy gets its own material instances (never shared between enemies).
 *
 * @param {number} color - hex base color
 * @param {Object} [opts] - extra MeshStandardMaterial parameters
 * @returns {THREE.MeshStandardMaterial}
 */
export function enemyMaterial(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.85,
    metalness: 0.05,
    flatShading: false,
    emissive: 0x000000,
    ...opts,
  });
}

// ---------------------------------------------------------------------------
// EnemyBase
// ---------------------------------------------------------------------------

// Reused temporaries (avoid per-frame allocations).
const _tmpVec = new THREE.Vector3();
const _tmpColor = new THREE.Color();
const FLASH_COLOR = new THREE.Color(0xffffff);

export class EnemyBase {
  /**
   * @param {Object} ctx - shared game context (scene, world, effects, audio,
   *   game, player, enemies available lazily in update/methods)
   * @param {Object} opts - { type, maxHp, radius, height, speed, damage, score, isBoss = false }
   */
  constructor(ctx, opts = {}) {
    this.ctx = ctx;
    this.type = opts.type || 'enemy';
    this.isBoss = !!opts.isBoss;

    this.maxHp = opts.maxHp != null ? opts.maxHp : 50;
    this.hp = this.maxHp;
    this.radius = opts.radius != null ? opts.radius : 0.6;
    this.height = opts.height != null ? opts.height : 2.0;
    this.speed = opts.speed != null ? opts.speed : 4.0;
    this.damage = opts.damage != null ? opts.damage : 10;
    this.score = opts.score != null ? opts.score : 100;

    this.alive = true;
    this.dead = false;

    this.stunTimer = 0;
    this.attackCooldown = 0;
    this.state = 'chase';
    this.stateTime = 0;

    // Internal timers / flags
    this.hitFlashTimer = 0;         // remaining white-flash time (s)
    this.dyingTimer = 0;            // counts up during death animation
    this.dyingDuration = 1.5;       // sink + fade duration
    this.hasTakenDamage = false;    // health bar only appears after first hit
    this.rising = false;            // spawn rise handled by manager/subclass
    this.knockback = new THREE.Vector3(); // horizontal knockback velocity

    // Meshes whose material.emissive flashes white on hit (subclass pushes).
    this.hitFlashMeshes = [];

    // Root group. Subclasses build their model and add it under this.group.
    this.group = new THREE.Group();
    this.group.position.set(0, 0, 0);
    this.position = this.group.position; // alias — same Vector3
    this.velocity = new THREE.Vector3();

    // Health bar (billboard sprites above head). Hidden for bosses.
    this.healthBar = this._createHealthBar();
    if (this.healthBar) {
      this.healthBar.visible = false;
      this.group.add(this.healthBar);
    }

    ctx.scene.add(this.group);
  }

  // -------------------------------------------------------------------------
  // Health bar
  // -------------------------------------------------------------------------

  _createHealthBar() {
    if (this.isBoss) return null; // HUD shows the boss bar instead.

    const barWidth = Math.max(1.0, this.radius * 2.2);
    const barHeight = 0.14;

    const barGroup = new THREE.Group();

    // Dark background sprite (full width, anchored at bar center).
    const bgMaterial = new THREE.SpriteMaterial({
      color: 0x1a1a1a,
      transparent: true,
      opacity: 0.75,
      depthTest: true,
      depthWrite: false,
    });
    const bg = new THREE.Sprite(bgMaterial);
    bg.scale.set(barWidth + 0.06, barHeight + 0.06, 1);
    bg.renderOrder = 998;
    barGroup.add(bg);

    // Red fill sprite, anchored LEFT: its center is offset so the left edge
    // stays fixed while the width shrinks with hp fraction.
    const fillMaterial = new THREE.SpriteMaterial({
      color: 0xcc2222,
      transparent: true,
      opacity: 0.95,
      depthTest: true,
      depthWrite: false,
    });
    const fill = new THREE.Sprite(fillMaterial);
    fill.scale.set(barWidth, barHeight, 1);
    fill.position.z = 0.001; // render slightly in front of the background
    fill.renderOrder = 999;
    barGroup.add(fill);

    barGroup.userData = { barWidth, barHeight, bg, fill, fillMaterial, bgMaterial };
    barGroup.position.y = this.height + 0.5;
    return barGroup;
  }

  _updateHealthBar() {
    if (!this.healthBar) return;
    // Show only after the first damage taken; hide again while dying.
    const show = this.hasTakenDamage && this.alive;
    this.healthBar.visible = show;
    if (!show) return;

    const { barWidth, fill } = this.healthBar.userData;
    const frac = Math.max(0, Math.min(1, this.hp / this.maxHp));
    // Anchor left: left edge at -barWidth/2, so center moves right by frac.
    fill.scale.x = Math.max(0.0001, barWidth * frac);
    fill.position.x = -barWidth / 2 + (barWidth * frac) / 2;

    // Color shifts from red toward dark red as hp drops (subtle feedback).
    const fillMaterial = this.healthBar.userData.fillMaterial;
    fillMaterial.color.setRGB(0.8, 0.13 + 0.1 * frac, 0.13);
  }

  // -------------------------------------------------------------------------
  // Damage / death
  // -------------------------------------------------------------------------

  /**
   * Applies damage. Returns the damage actually dealt (0 if already dead).
   * @param {number} amount
   * @param {Object} [opts] - { knockback: Vector3|null, stun: number, source: string }
   * @returns {number}
   */
  takeDamage(amount, { knockback = null, stun = 0, source = '' } = {}) {
    if (!this.alive) return 0;
    if (amount <= 0) return 0;

    this.hp -= amount;
    this.hasTakenDamage = true;
    this.hitFlashTimer = 0.12;

    // Knockback (bosses resist: only 15% of the impulse).
    if (knockback) {
      const scale = this.isBoss ? 0.15 : 1.0;
      this.knockback.x += knockback.x * scale;
      this.knockback.z += knockback.z * scale;
    }

    // Stun (bosses are mostly stun-immune).
    this.stunTimer = Math.max(this.stunTimer, stun * (this.isBoss ? 0.2 : 1));

    // Feedback: damage number at chest height + hurt sound.
    _tmpVec.copy(this.position);
    _tmpVec.y += this.height * 0.65;
    if (this.ctx.effects) {
      this.ctx.effects.damageNumber(_tmpVec, Math.round(amount), {
        crit: amount >= 45,
      });
    }
    if (this.ctx.audio) {
      this.ctx.audio.play('enemyHurt', { position: _tmpVec });
    }

    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.onDeath();
      if (this.ctx.enemies && this.ctx.enemies.handleKill) {
        this.ctx.enemies.handleKill(this);
      }
    }
    return amount;
  }

  // -------------------------------------------------------------------------
  // Per-frame update
  // -------------------------------------------------------------------------

  /**
   * Common update: timers, hit flash, knockback friction, gravity/ground snap,
   * collision resolution, health bar, dying animation. Subclass AI runs via
   * think(dt) when alive and not stunned.
   * @param {number} dt
   */
  update(dt) {
    if (this.dead) return;

    // --- Timers ---
    if (this.stunTimer > 0) this.stunTimer -= dt;
    if (this.attackCooldown > 0) this.attackCooldown -= dt;
    this.stateTime += dt;

    // --- Hit flash decay ---
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      const k = Math.max(0, this.hitFlashTimer / 0.12);
      for (let i = 0; i < this.hitFlashMeshes.length; i++) {
        const mesh = this.hitFlashMeshes[i];
        const mat = mesh.material;
        if (!mat || !mat.emissive) continue;
        // Blend from white back toward the material's own base emissive.
        _tmpColor.copy(FLASH_COLOR).multiplyScalar(k);
        mat.emissive.add(_tmpColor);
      }
      if (this.hitFlashTimer <= 0) {
        // Ensure emissive is fully restored (floating point safety).
        for (let i = 0; i < this.hitFlashMeshes.length; i++) {
          const mesh = this.hitFlashMeshes[i];
          const mat = mesh.material;
          if (!mat || !mat.emissive) continue;
          if (mat.userData && mat.userData.baseEmissive) {
            mat.emissive.copy(mat.userData.baseEmissive);
          } else {
            mat.emissive.setHex(0x000000);
          }
        }
      }
    }

    // --- Dying animation: sink 1.5 units and fade over 1.5 s, then dispose ---
    if (!this.alive) {
      this.dyingTimer += dt;
      const t = Math.min(1, this.dyingTimer / this.dyingDuration);

      // Sink into the ground.
      this.group.position.y -= (1.5 / this.dyingDuration) * dt;

      // Fade all materials.
      this.group.traverse((obj) => {
        if (obj.isMesh || obj.isSprite) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (!mat) continue;
            mat.transparent = true;
            mat.opacity = (1 - t) * (mat.userData && mat.userData.baseOpacity != null ? mat.userData.baseOpacity : 1);
          }
        }
      });

      if (this.healthBar) this.healthBar.visible = false;

      if (t >= 1) {
        this.dispose();
        this.dead = true;
      }
      return;
    }

    // --- Knockback friction (damp horizontal knockback velocity to 0) ---
    if (this.knockback.lengthSq() > 0.0001) {
      const lambda = 8;
      const factor = Math.exp(-lambda * dt);
      this.knockback.x *= factor;
      this.knockback.z *= factor;
      this.position.x += this.knockback.x * dt;
      this.position.z += this.knockback.z * dt;
    } else {
      this.knockback.set(0, 0, 0);
    }

    // --- Gravity / ground snap ---
    const groundY = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
    if (this.position.y > groundY + 0.001) {
      // Airborne (e.g. lunging wolf): simple gravity.
      this.velocity.y -= 28 * dt;
      this.position.y += this.velocity.y * dt;
      if (this.position.y <= groundY) {
        this.position.y = groundY;
        this.velocity.y = 0;
      }
    } else {
      this.position.y = groundY;
      this.velocity.y = 0;
    }

    // --- World collision (colliders + arena bounds) ---
    if (this.ctx.world && this.ctx.world.resolveCollision) {
      this.ctx.world.resolveCollision(this.position, this.radius);
    }

    // --- AI (subclass) ---
    if (this.alive && this.stunTimer <= 0) {
      this.think(dt);
    }

    // --- Procedural animation (subclass), runs every frame while alive ---
    if (this.alive) {
      this.animate(dt);
    }

    // --- Health bar billboard (sprites auto-face camera; just position) ---
    this._updateHealthBar();
  }

  // -------------------------------------------------------------------------
  // Overridable hooks
  // -------------------------------------------------------------------------

  /** Subclass AI. Called each frame while alive and not stunned. */
  think(dt) {}

  /** Subclass procedural limb animation. Called every frame while alive. */
  animate(dt) {}

  /**
   * Called once when hp reaches 0. Default: play the death sound.
   * Subclasses override for special effects (but should still call super
   * or play 'enemyDie' themselves).
   */
  onDeath() {
    if (this.ctx.audio) {
      this.ctx.audio.play('enemyDie', { position: this.position });
    }
  }

  // -------------------------------------------------------------------------
  // Movement / facing helpers
  // -------------------------------------------------------------------------

  /**
   * Damps group.rotation.y toward the yaw that faces targetPos.
   * Facing convention: yaw y faces (sin(y), 0, cos(y)).
   * @param {THREE.Vector3} targetPos
   * @param {number} dt
   * @param {number} turnSpeed
   */
  faceTowards(targetPos, dt, turnSpeed = 8) {
    const dx = targetPos.x - this.position.x;
    const dz = targetPos.z - this.position.z;
    if (dx * dx + dz * dz < 0.000001) return;
    const targetYaw = Math.atan2(dx, dz);
    // Shortest-path angular damping.
    let diff = targetYaw - this.group.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.group.rotation.y += diff * (1 - Math.exp(-turnSpeed * dt));
  }

  /**
   * Horizontal distance from this enemy to the player.
   * @returns {number}
   */
  distanceToPlayer() {
    const p = this.ctx.player;
    if (!p || !p.position) return Infinity;
    const dx = p.position.x - this.position.x;
    const dz = p.position.z - this.position.z;
    return Math.sqrt(dx * dx + dz * dz);
  }

  /**
   * Moves this enemy horizontally toward targetPos at the given speed for
   * this frame (adds to position), and faces the target.
   * @param {THREE.Vector3} targetPos
   * @param {number} speed - meters per second
   * @param {number} dt
   */
  moveTowards(targetPos, speed, dt) {
    const dx = targetPos.x - this.position.x;
    const dz = targetPos.z - this.position.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist > 0.001) {
      const step = Math.min(speed * dt, dist);
      this.position.x += (dx / dist) * step;
      this.position.z += (dz / dist) * step;
    }
    this.faceTowards(targetPos, dt);
  }

  // -------------------------------------------------------------------------
  // Cleanup
  // -------------------------------------------------------------------------

  /**
   * Removes the enemy from the scene and disposes all geometries and
   * materials created for it. Shared telegraph geometries are NOT disposed
   * here (they are module-level and reused).
   */
  dispose() {
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
    this.group.traverse((obj) => {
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
    this.hitFlashMeshes.length = 0;
  }
}