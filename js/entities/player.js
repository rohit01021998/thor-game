// js/entities/player.js — Thor: third-person controller, abilities, camera.
// Implements the Player class exactly as defined in SPEC.md.
import * as THREE from 'three';
import { createMixamoThor } from './thorMixamo.js';
import {
  clamp, damp, dampAngle, angleDiff, rand, choice, horizontalDistance
} from '../core/utils.js';

/* ============================================================================
 * Tuning constants (all values from SPEC.md)
 * ==========================================================================*/

// Movement
const WALK_SPEED = 7;
const SPRINT_SPEED = 11;
const SPRINT_STAMINA_COST = 18;      // per second
const STAMINA_REGEN = 22;            // per second
const STAMINA_REGEN_DELAY = 0.8;     // seconds without use before regen
const GRAVITY = -28;
const JUMP_VELOCITY = 11;
const FAST_FALL_SPEED = -9;          // fall speed that triggers land fx

// Camera
const CAM_SENSITIVITY = 0.0025;
const CAM_PITCH_MIN = -0.35;
const CAM_PITCH_MAX = 1.1;
const CAM_DIST_MIN = 4;
const CAM_DIST_MAX = 12;
const CAM_DIST_DEFAULT = 7;
const CAM_SHOULDER_OFFSET = 0.6;
const CAM_FOV_BASE = 60;
const CAM_FOV_SPRINT = 66;

// Melee combo (hammer). SPEC4: melee damage ×1.7 (attack3 pinned to 70).
const MELEE_DAMAGE_MULT = 1.7;
const ATTACK_DATA = [
  { action: 'attack1', duration: 0.42, damage: Math.round(18 * MELEE_DAMAGE_MULT), range: 3.2, angle: 100, knockback: 6 },
  { action: 'attack2', duration: 0.42, damage: Math.round(22 * MELEE_DAMAGE_MULT), range: 3.2, angle: 100, knockback: 6 },
  { action: 'attack3', duration: 0.70, damage: 70, range: 4.0, angle: 100, knockback: 14 }
];
const PUNCH_DATA = { action: 'attack1', duration: 0.36, damage: Math.round(8 * MELEE_DAMAGE_MULT), range: 2.2, angle: 100, knockback: 5 };
const HIT_FRAME = 0.45;              // actionT where melee damage lands
const COMBO_WINDOW = 0.65;           // seconds after an attack starts to queue the next
const COMBO_QUEUE_FROM = 0.30;       // earliest actionT that accepts a combo queue

// Hammer throw
const THROW_DURATION = 0.85;
const THROW_RELEASE_T = 0.5;
const THROW_RAY_LENGTH = 60;
const THROW_AIM_RADIUS = 2.5;

// Abilities (SPEC4 buffs)
const LIGHTNING = {
  cost: 25, cooldown: 4, strikeDelay: 0.35, duration: 1.1, range: 28,
  maxTargets: 10, damage: 90, stun: 1.0,
  chainRange: 7, chainMaxTargets: 2, chainDamageMult: 0.5
};
const SLAM = { cost: 25, cooldown: 6, jumpVy: 13, radius: 12, damage: 120, minFalloff: 0.5, knockback: 18, stun: 1.2 };
const ULTIMATE = { duration: 5, height: 6, boltInterval: 0.25, boltRange: 35, boltDamage: 120, finalRadius: 20, finalDamage: 220 };
const DODGE = { cost: 25, cooldown: 0.6, duration: 0.45, speed: 16 };

// Combo finisher (SPEC4): attack3 also releases a thunder shockwave.
const FINISHER = { radius: 5, damage: 35, knockback: 12 };

// Godstorm (SPEC4 Part B item 4): Thor, God of Thunder.
const GODSTORM = {
  cost: 50, cooldown: 25, duration: 12,
  auraInterval: 0.4,        // electricAura refresh period
  sparkInterval: 0.12,      // crackling sparks at the hammer
  arcInterval: 0.45,        // lightning arc period
  arcRange: 12, arcDamage: 40, arcStun: 0.3,
  speedMult: 1.35, meleeMult: 1.6, damageTakenMult: 0.4,
  activationShockwaveRadius: 10, activationDamage: 60, activationKnockback: 14
};

// Misc
const THUNDER_DECAY = 1;             // per second out of combat
const THUNDER_COMBAT_DELAY = 6;      // seconds without a hit before decay resumes
const COMBO_RESET_TIME = 3;          // comboHits reset window
const POST_HIT_INVULN = 0.5;
const DEATH_REPORT_DELAY = 2;
const THUNDER_GAIN_MULT = 1.5;       // SPEC4: thunder gain from hits ×1.5

/* Reusable temporaries (avoid per-frame allocation). */
const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpC = new THREE.Vector3();
const _tmpDir = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _rayPoint = new THREE.Vector3();

/* ============================================================================
 * Player
 * ==========================================================================*/

export class Player {
  /**
   * @param {object} ctx  shared context. Available at construction:
   *   scene, camera, renderer, audio, input, effects, world, hud, hammer.
   */
  constructor(ctx) {
    this.ctx = ctx;

    /* ---------------- model ---------------- */
    const model = createMixamoThor();
    this.group = model.group;
    this.parts = model.parts;
    this.materials = model.materials;
    this.animator = model.animator;
    this.handSocket = this.parts.handSocketR;
    ctx.scene.add(this.group);

    /* ---------------- transform / physics ---------------- */
    this.position = this.group.position; // same Vector3 reference
    this.velocity = new THREE.Vector3();
    this.yaw = Math.PI;                  // facing -Z toward the altar
    this.radius = 0.6;
    this.height = 2.2;
    this.grounded = true;
    this.wasGrounded = true;
    this.moveSpeedNorm = 0;              // 0 idle .. 1 run .. 1.4 sprint (for animator)
    this.gaitPhase = 0;                  // footstep phase accumulator

    /* ---------------- vitals ---------------- */
    this.maxHp = 100;
    this.hp = this.maxHp;
    this.maxStamina = 100;
    this.stamina = this.maxStamina;
    this.maxThunder = 100;
    this.thunder = 0;
    this.alive = true;

    /* ---------------- combo / thunder meta ---------------- */
    this.comboHits = 0;
    this.comboTimer = 0;
    this.timeSinceHit = 0;               // for thunder decay out of combat

    /* ---------------- action state machine ---------------- */
    this.action = 'none';
    this.actionT = 0;                    // 0..1 progress
    this.actionTime = 0;                 // seconds elapsed in the action
    this.actionDuration = 0;
    this.hitFired = false;               // hit-frame triggered flag
    this.comboQueue = -1;                // queued next attack index (0..2), -1 none
    this.currentAttackIndex = -1;        // which melee attack is playing
    this.throwReleased = false;
    this.lightningStruck = false;
    this.slamPhase = 'none';             // 'none' | 'leap' | 'dive' | 'recover'
    this.slamRecoverT = 0;

    /* ---------------- invulnerability ---------------- */
    this.invulnTimer = 0;                // post-hit / dodge i-frames
    this.dodgeInvuln = false;
    this.ultimateActive = false;
    this.deathTimer = -1;                // counts down to ctx.game.onPlayerDeath()

    /* ---------------- cooldowns ---------------- */
    this.cdLightning = 0;
    this.cdSlam = 0;
    this.cdDodge = 0;
    this.cdGodstorm = 0;

    /* ---------------- godstorm bookkeeping ---------------- */
    this.godstormActive = false;
    this.godstormT = 0;
    this.godstormAuraTimer = 0;
    this.godstormSparkTimer = 0;
    this.godstormArcTimer = 0;
    this._eyeGlowMeshes = null;      // lazily created emissive eye spheres

    /* ---------------- stamina bookkeeping ---------------- */
    this.staminaRegenDelay = 0;
    this.sprinting = false;

    /* ---------------- ultimate bookkeeping ---------------- */
    this.ultimateT = 0;
    this.ultimateBoltTimer = 0;
    this.ultimateAuraTimer = 0;
    this.stormRestoreTimer = -1;         // >0: restore storm level after ultimate

    /* ---------------- camera state ---------------- */
    this.camYaw = this.yaw;
    this.camPitch = 0.28;
    this.camDist = CAM_DIST_DEFAULT;
    this.camPos = new THREE.Vector3();
    this.camLook = new THREE.Vector3();
    this.camFov = CAM_FOV_BASE;
    this._cameraInitialized = false;

    /* ---------------- glow bookkeeping ---------------- */
    this.fullThunderSparkTimer = 0;
    this._lastThunderFrac = -1;

    /* ---------------- initial placement ---------------- */
    this.reset();
  }

  /* ==========================================================================
   * Public API
   * ========================================================================*/

  /** True while Mjölnir is attached to Thor's hand. */
  get hammerHeld() {
    return this.ctx.hammer ? this.ctx.hammer.state === 'held' : false;
  }

  /** Full state reset (used on game start / player respawn). */
  reset() {
    const h = this.ctx.world ? this.ctx.world.getHeight(0, 8) : 0;
    this.position.set(0, h, 8);
    this.velocity.set(0, 0, 0);
    this.yaw = Math.PI;                  // facing -Z toward the altar at origin
    this.hp = this.maxHp;
    this.stamina = this.maxStamina;
    this.thunder = 0;
    this.alive = true;
    this.comboHits = 0;
    this.comboTimer = 0;
    this.timeSinceHit = 0;

    this.action = 'none';
    this.actionT = 0;
    this.actionTime = 0;
    this.actionDuration = 0;
    this.hitFired = false;
    this.comboQueue = -1;
    this.currentAttackIndex = -1;
    this.throwReleased = false;
    this.lightningStruck = false;
    this.slamPhase = 'none';
    this.slamRecoverT = 0;

    this.invulnTimer = 0;
    this.dodgeInvuln = false;
    this.ultimateActive = false;
    this.deathTimer = -1;
    this.ultimateT = 0;
    this.stormRestoreTimer = -1;

    this.cdLightning = 0;
    this.cdSlam = 0;
    this.cdDodge = 0;
    this.cdGodstorm = 0;
    this.godstormActive = false;
    this.godstormT = 0;
    this.godstormAuraTimer = 0;
    this.godstormSparkTimer = 0;
    this.godstormArcTimer = 0;
    this._hideGodstormEyes();
    this.staminaRegenDelay = 0;
    this.sprinting = false;
    this.grounded = true;
    this.wasGrounded = true;
    this.moveSpeedNorm = 0;
    this.gaitPhase = 0;

    this.camYaw = this.yaw;
    this.camPitch = 0.28;
    this.camDist = CAM_DIST_DEFAULT;
    this._cameraInitialized = false;

    this.group.rotation.set(0, this.yaw, 0);
    this.group.visible = true;

    // Re-attach the hammer to the hand socket.
    if (this.ctx.hammer && typeof this.ctx.hammer.reset === 'function') {
      this.ctx.hammer.reset();
    }
  }

  /** Per-frame gameplay update (called by main while state === 'playing'). */
  update(dt) {
    const ctx = this.ctx;

    // Cooldowns tick even while dead (harmless, keeps HUD tidy).
    this.cdLightning = Math.max(0, this.cdLightning - dt);
    this.cdSlam = Math.max(0, this.cdSlam - dt);
    this.cdDodge = Math.max(0, this.cdDodge - dt);
    this.cdGodstorm = Math.max(0, this.cdGodstorm - dt);
    this.invulnTimer = Math.max(0, this.invulnTimer - dt);

    // Combo chain reset.
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.comboTimer = 0;
        this.comboHits = 0;
      }
    }
    this.timeSinceHit += dt;

    // Thunder decays slowly out of combat.
    if (this.thunder > 0 && this.timeSinceHit >= THUNDER_COMBAT_DELAY && !this.ultimateActive) {
      this.thunder = Math.max(0, this.thunder - THUNDER_DECAY * dt);
    }

    if (!this.alive) {
      this._updateDead(dt);
      this._updateGlow(dt);
      return;
    }

    this._handleCameraInput(dt);
    this._handleActionsInput();
    this._updateActionState(dt);
    this._updateMovement(dt);
    this._updatePhysics(dt);
    this._updateUltimate(dt);
    this._updateGodstorm(dt);
    this._pushOutOfEnemies();
    this._updateGlow(dt);
    this._animate(dt);
  }

  /** Camera update — called by main AFTER effects.update so shake is fresh. */
  updateCamera(dt) {
    const ctx = this.ctx;
    const camera = ctx.camera;
    const world = ctx.world;

    // Orbit basis: forward is the direction the camera looks (horizontal).
    const fwdX = Math.sin(this.camYaw);
    const fwdZ = Math.cos(this.camYaw);
    // Right vector (for the shoulder offset).
    const rightX = -Math.cos(this.camYaw);
    const rightZ = Math.sin(this.camYaw);

    const cosP = Math.cos(this.camPitch);
    const sinP = Math.sin(this.camPitch);

    // Look target: chest/eye height of the player, shifted to the right shoulder.
    _camTarget.set(
      this.position.x + rightX * CAM_SHOULDER_OFFSET,
      this.position.y + 1.8,
      this.position.z + rightZ * CAM_SHOULDER_OFFSET
    );

    // Desired camera position: behind and above along the orbit angles.
    _camDesired.set(
      _camTarget.x - fwdX * cosP * this.camDist,
      _camTarget.y + sinP * this.camDist,
      _camTarget.z - fwdZ * cosP * this.camDist
    );

    // Keep the camera above the terrain.
    const groundY = world.getHeight(_camDesired.x, _camDesired.z) + 0.5;
    if (_camDesired.y < groundY) _camDesired.y = groundY;

    if (!this._cameraInitialized) {
      this.camPos.copy(_camDesired);
      this.camLook.copy(_camTarget);
      this._cameraInitialized = true;
    } else {
      // Smooth follow (frame-rate independent damping).
      const lambda = 12;
      this.camPos.x = damp(this.camPos.x, _camDesired.x, lambda, dt);
      this.camPos.y = damp(this.camPos.y, _camDesired.y, lambda, dt);
      this.camPos.z = damp(this.camPos.z, _camDesired.z, lambda, dt);
      this.camLook.x = damp(this.camLook.x, _camTarget.x, lambda * 1.4, dt);
      this.camLook.y = damp(this.camLook.y, _camTarget.y, lambda * 1.4, dt);
      this.camLook.z = damp(this.camLook.z, _camTarget.z, lambda * 1.4, dt);
    }

    // Apply shake offset (reused vector from effects).
    const shake = ctx.effects.getShakeOffset();
    camera.position.set(
      this.camPos.x + shake.x,
      this.camPos.y + shake.y,
      this.camPos.z + shake.z
    );
    camera.lookAt(this.camLook);

    // FOV widens slightly while sprinting.
    const targetFov = this.sprinting && this.moveSpeedNorm > 1.05 ? CAM_FOV_SPRINT : CAM_FOV_BASE;
    this.camFov = damp(this.camFov, targetFov, 6, dt);
    if (Math.abs(camera.fov - this.camFov) > 0.01) {
      camera.fov = this.camFov;
      camera.updateProjectionMatrix();
    }
  }

  /**
   * Apply damage to Thor. Ignored while invulnerable (dodge i-frames,
   * ultimate hover, post-hit window).
   * @param {number} amount
   * @param {THREE.Vector3} fromPos  source position for knockback direction
   */
  takeDamage(amount, fromPos) {
    if (!this.alive) return;
    if (this.invulnTimer > 0 || this.ultimateActive || this.dodgeInvuln) return;

    // Godstorm: incoming damage ×0.4 (SPEC4).
    if (this.godstormActive) amount *= GODSTORM.damageTakenMult;

    this.hp -= amount;
    this.timeSinceHit = 0;

    // Knockback away from the damage source.
    if (fromPos) {
      _tmpA.set(
        this.position.x - fromPos.x,
        0,
        this.position.z - fromPos.z
      );
      const len = _tmpA.length();
      if (len > 1e-4) {
        _tmpA.multiplyScalar(1 / len);
        this.velocity.x += _tmpA.x * 6;
        this.velocity.z += _tmpA.z * 6;
      }
      this.velocity.y = Math.max(this.velocity.y, 2.5);
    }

    // Feedback.
    this.ctx.audio.play('hurt', { position: this.position });
    this.ctx.effects.flash('#ff3030', 0.35, 0.25);
    this.ctx.effects.shake(0.35, 0.3);

    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      this.velocity.set(0, 0, 0);
      this._startAction('dead', 2.0);
      this.deathTimer = DEATH_REPORT_DELAY;
      return;
    }

    // Hurt anim + brief invulnerability (interrupts most actions).
    this.invulnTimer = POST_HIT_INVULN;
    this._startAction('hurt', 0.4);
  }

  /** Restore hp (capped at maxHp). */
  heal(n) {
    if (!this.alive) return;
    this.hp = Math.min(this.maxHp, this.hp + n);
  }

  /** Add thunder charge (capped at maxThunder). */
  addThunder(n) {
    this.thunder = Math.min(this.maxThunder, this.thunder + n);
  }

  /**
   * Called by anyone when Thor damages an enemy: charges thunder and
   * advances the combo chain counter shown by the HUD.
   */
  registerHit(damage) {
    this.addThunder(damage * 0.25 * THUNDER_GAIN_MULT);
    this.comboHits++;
    this.comboTimer = COMBO_RESET_TIME;
    this.timeSinceHit = 0;
  }

  /** Mjölnir flew back into the hand. */
  onHammerCaught() {
    if (!this.alive) return;
    // Only play the catch pose if not mid-something-important.
    if (this.action === 'none' || this.action === 'catch') {
      this._startAction('catch', 0.45);
    }
    this.ctx.audio.play('catch', { position: this.position });
    this.handSocket.getWorldPosition(_tmpA);
    this.ctx.effects.sparks(_tmpA, 0x9fd8ff, 14, 5);
  }

  /**
   * Ability slot states for the HUD.
   * @returns {Array<{key:string,name:string,cost:number,cdFrac:number,ready:boolean}>}
   */
  getAbilityStates() {
    const held = this.hammerHeld;
    return [
      {
        key: 'E',
        name: 'Lightning Call',
        cost: LIGHTNING.cost,
        cdFrac: this.cdLightning / LIGHTNING.cooldown,
        ready: this.alive && this.cdLightning <= 0 &&
               this.thunder >= LIGHTNING.cost && held &&
               this.action === 'none' && !this.ultimateActive
      },
      {
        key: 'Q',
        name: 'Thunder Slam',
        cost: SLAM.cost,
        cdFrac: this.cdSlam / SLAM.cooldown,
        ready: this.alive && this.cdSlam <= 0 &&
               this.thunder >= SLAM.cost &&
               this.action === 'none' && !this.ultimateActive
      },
      {
        key: 'R',
        name: 'Wrath of Asgard',
        cost: 100, // requires full 100 thunder
        cdFrac: 0,
        ready: this.alive && this.thunder >= this.maxThunder &&
               this.action === 'none' && !this.ultimateActive
      },
      {
        key: 'C',
        name: 'Dodge Roll',
        cost: DODGE.cost,
        cdFrac: this.cdDodge / DODGE.cooldown,
        ready: this.alive && this.cdDodge <= 0 &&
               this.stamina >= DODGE.cost &&
               (this.action === 'none' || this._isAttack(this.action)) &&
               !this.ultimateActive
      },
      {
        key: 'F',
        name: 'Godstorm',
        cost: GODSTORM.cost,
        cdFrac: this.cdGodstorm / GODSTORM.cooldown,
        ready: this.alive && this.cdGodstorm <= 0 &&
               this.thunder >= GODSTORM.cost &&
               this.action === 'none' && !this.ultimateActive &&
               !this.godstormActive
      }
    ];
  }

  /* ==========================================================================
   * Action state machine
   * ========================================================================*/

  _isAttack(action) {
    return action === 'attack1' || action === 'attack2' || action === 'attack3';
  }

  _startAction(name, duration) {
    this.action = name;
    this.actionTime = 0;
    this.actionT = 0;
    this.actionDuration = duration;
    this.hitFired = false;
    this.throwReleased = false;
    this.lightningStruck = false;
  }

  _endAction() {
    this.action = 'none';
    this.actionT = 0;
    this.actionTime = 0;
    this.actionDuration = 0;
    this.hitFired = false;
    this.currentAttackIndex = -1;
    this.comboQueue = -1;
  }

  /** Advance the action timer; fire hit frames; handle queued combos. */
  _updateActionState(dt) {
    if (this.action === 'none') {
      this.comboQueue = -1;
      this.currentAttackIndex = -1;
      return;
    }

    this.actionTime += dt;
    this.actionT = this.actionDuration > 0
      ? clamp(this.actionTime / this.actionDuration, 0, 1)
      : 1;

    // --- melee hit frame ---
    if (this._isAttack(this.action) && !this.hitFired && this.actionT >= HIT_FRAME) {
      this.hitFired = true;
      this._executeMeleeHit();
    }

    // --- throw release frame ---
    if (this.action === 'throw' && !this.throwReleased && this.actionT >= THROW_RELEASE_T) {
      this.throwReleased = true;
      this._releaseThrow();
    }

    // --- lightning strike frame ---
    if (this.action === 'lightning' && !this.lightningStruck && this.actionTime >= LIGHTNING.strikeDelay) {
      this.lightningStruck = true;
      this._castLightning();
    }

    // --- action finished ---
    if (this.actionT >= 1) {
      // Queued combo continuation?
      if (this.comboQueue >= 0 && this._isAttack(this.action)) {
        const next = this.comboQueue;
        this.comboQueue = -1;
        this._beginMeleeAttack(next);
        return;
      }
      if (this.action === 'slam' && this.slamPhase === 'recover') {
        this.slamPhase = 'none';
      }
      this._endAction();
    }
  }

  /* ==========================================================================
   * Input handling
   * ========================================================================*/

  _handleCameraInput(dt) {
    const input = this.ctx.input;
    const mouse = input.mouse;

    // Orbit yaw/pitch from mouse deltas.
    this.camYaw -= mouse.dx * CAM_SENSITIVITY;
    this.camPitch += mouse.dy * CAM_SENSITIVITY;
    this.camPitch = clamp(this.camPitch, CAM_PITCH_MIN, CAM_PITCH_MAX);

    // Wheel zoom.
    if (mouse.wheel !== 0) {
      this.camDist = clamp(
        this.camDist + mouse.wheel * 0.005,
        CAM_DIST_MIN,
        CAM_DIST_MAX
      );
    }
  }

  _handleActionsInput() {
    const input = this.ctx.input;
    const mouse = input.mouse;

    // --- LMB: melee combo ---
    if (mouse.leftPressed) {
      if (this.action === 'none') {
        this._beginMeleeAttack(0);
      } else if (this._isAttack(this.action) && this.actionT >= COMBO_QUEUE_FROM) {
        // Queue the next swing of the chain (after the wind-up portion).
        if (this.currentAttackIndex >= 0 && this.currentAttackIndex < 2) {
          this.comboQueue = this.currentAttackIndex + 1;
        }
      }
    }

    // --- RMB: throw / recall hammer ---
    if (mouse.rightPressed) {
      if (this.hammerHeld && (this.action === 'none')) {
        this._startAction('throw', THROW_DURATION);
      } else if (this.ctx.hammer && this.ctx.hammer.state === 'flying') {
        this.ctx.hammer.recall();
      }
    }

    // --- E: Lightning Call ---
    if (input.wasPressed('KeyE')) {
      this._tryLightningCall();
    }

    // --- Q: Thunder Slam ---
    if (input.wasPressed('KeyQ')) {
      this._tryThunderSlam();
    }

    // --- R: Wrath of Asgard ---
    if (input.wasPressed('KeyR')) {
      this._tryUltimate();
    }

    // --- C or AltLeft: Dodge Roll ---
    if (input.wasPressed('KeyC') || input.wasPressed('AltLeft')) {
      this._tryDodge();
    }

    // --- F: Godstorm ---
    if (input.wasPressed('KeyF')) {
      this._tryGodstorm();
    }

    // --- Space: jump ---
    if (input.wasPressed('Space') && this.grounded && this.action === 'none' && !this.ultimateActive) {
      this.velocity.y = JUMP_VELOCITY;
      this.grounded = false;
      this.ctx.audio.play('jump', { position: this.position });
    }
  }

  /* ==========================================================================
   * Melee combo
   * ========================================================================*/

  _beginMeleeAttack(index) {
    const held = this.hammerHeld;
    const data = held ? ATTACK_DATA[index] : PUNCH_DATA;
    this.currentAttackIndex = index;
    this._startAction(data.action, data.duration);
    this.ctx.audio.play('swing', { position: this.position, pitch: 0.9 + index * 0.15 });
  }

  /** Cone attack in front of Thor at the hit frame. */
  _executeMeleeHit() {
    const held = this.hammerHeld;
    const index = clamp(this.currentAttackIndex, 0, 2);
    const baseData = held ? ATTACK_DATA[index] : PUNCH_DATA;
    // Godstorm: melee damage ×1.6 (SPEC4).
    const data = this.godstormActive
      ? { ...baseData, damage: baseData.damage * GODSTORM.meleeMult }
      : baseData;
    const enemies = this.ctx.enemies;
    if (!enemies) return;

    // Forward direction from current yaw.
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const halfAngle = (data.angle * Math.PI / 180) * 0.5;
    const cosLimit = Math.cos(halfAngle);

    const candidates = enemies.getInRadius(this.position, data.range);
    let hitAny = false;

    for (let i = 0; i < candidates.length; i++) {
      const e = candidates[i];
      if (!e.alive) continue;
      _tmpA.set(
        e.position.x - this.position.x,
        0,
        e.position.z - this.position.z
      );
      const dist = _tmpA.length();
      if (dist > data.range + e.radius) continue;
      if (dist > 1e-4) {
        _tmpA.multiplyScalar(1 / dist);
        const dot = _tmpA.x * fx + _tmpA.z * fz;
        if (dot < cosLimit) continue; // outside the cone
      }

      // Knockback along the direction from Thor to the enemy.
      _tmpB.set(_tmpA.x * data.knockback, 0, _tmpA.z * data.knockback);
      e.takeDamage(data.damage, { knockback: _tmpB, stun: 0.25, source: 'melee' });
      this.registerHit(data.damage);

      // Sparks at the hit point (enemy chest).
      _tmpC.set(e.position.x, e.position.y + e.height * 0.6, e.position.z);
      this.ctx.effects.sparks(_tmpC, 0x9fd8ff, 16, 7);
      hitAny = true;
    }

    if (hitAny) {
      this.ctx.audio.play('hit', { position: this.position });
      this.ctx.game.setTimeScale(0.05, 0.05); // brief hitstop
    }

    // attack3: overhead smash also cracks the ground.
    if (held && index === 2) {
      _tmpC.set(
        this.position.x + fx * 2.2,
        this.ctx.world.getHeight(this.position.x + fx * 2.2, this.position.z + fz * 2.2),
        this.position.z + fz * 2.2
      );
      this.ctx.effects.shockwave(_tmpC, 4, 0x88ccff, 0.5);
      this.ctx.effects.sparks(_tmpC, 0xbfe6ff, 20, 9);
      this.ctx.effects.shake(0.25, 0.25);
      // Combo finisher (SPEC4): a thunder shockwave damages every enemy in
      // radius 5 around Thor (35 damage + knockback), on top of the cone hit.
      this._finisherShockwave();
    }
  }

  /** Thunder shockwave released by the attack3 combo finisher. */
  _finisherShockwave() {
    const ctx = this.ctx;
    const enemies = ctx.enemies;
    if (!enemies) return;

    const pos = this.position;
    const groundY = ctx.world.getHeight(pos.x, pos.z);
    _tmpA.set(pos.x, groundY, pos.z);
    ctx.effects.shockwave(_tmpA, FINISHER.radius, 0x88ccff, 0.55);
    ctx.effects.sparks(_tmpA, 0xbfe6ff, 14, 8);
    ctx.audio.play('lightning', { position: pos, volume: 0.5 });

    const near = enemies.getInRadius(pos, FINISHER.radius);
    for (const e of near) {
      if (!e.alive) continue;
      _tmpB.set(e.position.x - pos.x, 0, e.position.z - pos.z);
      const len = _tmpB.length();
      if (len > 1e-4) _tmpB.multiplyScalar(FINISHER.knockback / len);
      else _tmpB.set(0, 0, 0);
      e.takeDamage(FINISHER.damage, { knockback: _tmpB, stun: 0.35, source: 'melee' });
      this.registerHit(FINISHER.damage);
      ctx.effects.sparks(
        _tmpC.set(e.position.x, e.position.y + e.height * 0.5, e.position.z),
        0x9fd8ff, 10, 6
      );
    }
  }

  /* ==========================================================================
   * Hammer throw
   * ========================================================================*/

  /** Compute the aim point (enemy near the camera ray, or far point). */
  _computeThrowAim(out) {
    const camera = this.ctx.camera;
    // Ray from the camera center forward.
    camera.getWorldDirection(_rayDir);
    const origin = camera.position;

    let bestEnemy = null;
    let bestDist = Infinity;
    const enemies = this.ctx.enemies;
    if (enemies) {
      const list = enemies.list;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e.alive) continue;
        // Vector from ray origin to enemy chest.
        _tmpA.set(
          e.position.x - origin.x,
          (e.position.y + e.height * 0.6) - origin.y,
          e.position.z - origin.z
        );
        const proj = _tmpA.dot(_rayDir);
        if (proj < 0 || proj > THROW_RAY_LENGTH) continue;
        // Perpendicular distance from the ray.
        _tmpB.copy(_rayDir).multiplyScalar(proj).add(origin);
        const perp = Math.hypot(
          _tmpB.x - (e.position.x),
          _tmpB.y - (e.position.y + e.height * 0.6),
          _tmpB.z - (e.position.z)
        );
        if (perp <= THROW_AIM_RADIUS && proj < bestDist) {
          bestDist = proj;
          bestEnemy = e;
        }
      }
    }

    if (bestEnemy) {
      out.set(bestEnemy.position.x, bestEnemy.position.y + bestEnemy.height * 0.6, bestEnemy.position.z);
    } else {
      out.copy(origin).addScaledVector(_rayDir, THROW_RAY_LENGTH);
    }
  }

  /** Release the hammer at the throw animation's release frame. */
  _releaseThrow() {
    const hammer = this.ctx.hammer;
    if (!hammer || hammer.state !== 'held') return;

    // Aim point.
    this._computeThrowAim(_tmpA);

    // Origin: the hammer's current world position.
    this.handSocket.getWorldPosition(_tmpB);

    // Direction from Thor's chest toward the aim point (feels better than
    // from the camera, and keeps the throw on-screen).
    _tmpC.set(
      _tmpA.x - this.position.x,
      _tmpA.y - (this.position.y + 1.6),
      _tmpA.z - this.position.z
    );
    if (_tmpC.lengthSq() < 1e-6) {
      _tmpC.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    }
    _tmpC.normalize();

    hammer.throw(_tmpB, _tmpC);
  }

  /* ==========================================================================
   * Abilities
   * ========================================================================*/

  _tryLightningCall() {
    if (this.action !== 'none' || this.ultimateActive) return;
    if (this.cdLightning > 0) return;
    if (this.thunder < LIGHTNING.cost) return;
    if (!this.hammerHeld) return;

    this.thunder -= LIGHTNING.cost;
    this.cdLightning = LIGHTNING.cooldown;
    this._startAction('lightning', LIGHTNING.duration);
    this.ctx.audio.play('ultimate', { position: this.position, pitch: 1.4, volume: 0.5 });
  }

  /**
   * Sky start point for a bolt aimed at `target`: height +32..+45 above the
   * target, horizontally offset 4..12 m in a random direction AWAY from the
   * camera (dot(offsetDir, cameraToTarget) > 0) so the bolt never passes
   * between the camera and Thor. Writes into `out`, returns `out`.
   */
  _skyStart(target, out) {
    const cam = this.ctx.camera.position;
    let dx = target.x - cam.x;
    let dz = target.z - cam.z;
    const len = Math.hypot(dx, dz);
    let ax, az;
    if (len < 1e-3) {
      // Target directly under the camera: any horizontal direction works.
      const a = Math.random() * Math.PI * 2;
      ax = Math.sin(a); az = Math.cos(a);
    } else {
      dx /= len; dz /= len;
      // Random horizontal direction with a positive dot against
      // cameraToTarget (i.e. offsetting the start point away from the camera).
      let ox = dx, oz = dz;
      for (let tries = 0; tries < 8; tries++) {
        const a = Math.random() * Math.PI * 2;
        ox = Math.sin(a); oz = Math.cos(a);
        if (ox * dx + oz * dz > 0) break;
      }
      if (ox * dx + oz * dz <= 0) { ox = dx; oz = dz; } // fallback
      ax = ox; az = oz;
    }
    const off = rand(4, 12);
    out.set(
      target.x + ax * off,
      target.y + rand(32, 45),
      target.z + az * off
    );
    return out;
  }

  /** Strike up to 6 nearest enemies within range (or random ground points). */
  _castLightning() {
    const ctx = this.ctx;
    const enemies = ctx.enemies;
    const effects = ctx.effects;

    // Bolt into Mjölnir first — the hammer is the conduit.
    this.handSocket.getWorldPosition(_tmpA);
    this._skyStart(_tmpA, _tmpB);
    effects.lightningBolt(_tmpB, _tmpA, { color: 0xbfe6ff, width: 0.18, duration: 0.4, branches: 4 });

    let targets = [];
    if (enemies) {
      const near = enemies.getInRadius(this.position, LIGHTNING.range);
      near.sort((a, b) => horizontalDistance(a.position, this.position) -
                             horizontalDistance(b.position, this.position));
      targets = near.slice(0, LIGHTNING.maxTargets);
    }

    if (targets.length > 0) {
      const chainDamage = LIGHTNING.damage * LIGHTNING.chainDamageMult;
      for (const e of targets) {
        if (!e.alive) continue;
        const chestY = e.position.y + e.height * 0.6;
        _tmpC.set(e.position.x, chestY, e.position.z);
        this._skyStart(_tmpC, _tmpB);
        effects.lightningBolt(_tmpB, _tmpC, { color: 0xbfe6ff, width: 0.16, duration: 0.35, branches: 3 });
        e.takeDamage(LIGHTNING.damage, { stun: LIGHTNING.stun, source: 'lightning' });
        this.registerHit(LIGHTNING.damage);
        effects.sparks(_tmpC, 0x9fd8ff, 18, 8);

        // Chain lightning (SPEC4): the bolt arcs from this enemy to up to 2
        // other enemies within 7 m for 50% damage.
        const chained = new Set([e]);
        const around = enemies.getInRadius(e.position, LIGHTNING.chainRange);
        around.sort((a, b) => horizontalDistance(a.position, e.position) -
                               horizontalDistance(b.position, e.position));
        let arcs = 0;
        for (const other of around) {
          if (arcs >= LIGHTNING.chainMaxTargets) break;
          if (!other.alive || chained.has(other)) continue;
          chained.add(other);
          arcs++;
          const otherY = other.position.y + other.height * 0.6;
          _tmpA.set(other.position.x, otherY, other.position.z);
          effects.lightningBolt(_tmpC, _tmpA, { color: 0x9fd8ff, width: 0.1, duration: 0.25, branches: 2 });
          other.takeDamage(chainDamage, { stun: LIGHTNING.stun * 0.5, source: 'lightning' });
          this.registerHit(chainDamage);
          effects.sparks(_tmpA, 0x9fd8ff, 10, 6);
        }
      }
    } else {
      // No enemies: strike 3 random nearby points anyway (feels good).
      for (let i = 0; i < 3; i++) {
        const a = rand(0, Math.PI * 2);
        const r = rand(4, 14);
        const px = this.position.x + Math.sin(a) * r;
        const pz = this.position.z + Math.cos(a) * r;
        const py = ctx.world.getHeight(px, pz);
        _tmpC.set(px, py, pz);
        this._skyStart(_tmpC, _tmpB);
        effects.lightningBolt(_tmpB, _tmpC, { color: 0xbfe6ff, width: 0.14, duration: 0.3, branches: 2 });
        effects.sparks(_tmpC, 0x9fd8ff, 10, 6);
      }
    }

    ctx.audio.play('lightning', { position: this.position });
    ctx.audio.play('thunder', { position: this.position, volume: 0.9 });
    effects.flash('#cfe8ff', 0.5, 0.3);
    effects.shake(0.35, 0.35);
  }

  _tryThunderSlam() {
    if (this.action !== 'none' || this.ultimateActive) return;
    if (this.cdSlam > 0) return;
    if (this.thunder < SLAM.cost) return;

    this.thunder -= SLAM.cost;
    this.cdSlam = SLAM.cooldown;
    this._startAction('slam', 1.1);
    this.slamPhase = 'leap';

    // Leap up and forward.
    this.velocity.y = SLAM.jumpVy;
    this.grounded = false;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.velocity.x += fx * 6;
    this.velocity.z += fz * 6;
    this.ctx.audio.play('jump', { position: this.position, pitch: 0.7 });
  }

  /** Slam physics: after the leap apex, dive fast; on landing, AoE. */
  _updateSlamPhysics(dt) {
    if (this.action !== 'slam') return;

    if (this.slamPhase === 'leap') {
      // Transition to the dive once falling.
      if (this.velocity.y <= 1) {
        this.slamPhase = 'dive';
      }
    } else if (this.slamPhase === 'dive') {
      // Slam down fast.
      this.velocity.y = -34;
      if (this.grounded) {
        this._slamImpact();
        this.slamPhase = 'recover';
        this.slamRecoverT = 0.25;
        // Hold the smash pose briefly.
        this.actionTime = this.actionDuration * 0.85;
      }
    }
  }

  /** Ground impact of Thunder Slam. */
  _slamImpact() {
    const ctx = this.ctx;
    const effects = ctx.effects;
    const pos = this.position;
    const groundY = ctx.world.getHeight(pos.x, pos.z);
    _tmpA.set(pos.x, groundY, pos.z);

    effects.shockwave(_tmpA, SLAM.radius, 0x88ccff, 0.7);
    effects.rockDebris(_tmpA, 24);
    effects.dust(_tmpA, 18);
    effects.groundDecal(_tmpA, SLAM.radius * 0.7, '#2a2418', 6);
    effects.shake(0.8, 0.5);
    ctx.audio.play('slam', { position: pos });

    // Damage all enemies in radius with falloff 1 -> 0.5 at the edge.
    const enemies = ctx.enemies;
    if (enemies) {
      const near = enemies.getInRadius(pos, SLAM.radius);
      for (const e of near) {
        if (!e.alive) continue;
        const d = horizontalDistance(e.position, pos);
        const t = clamp(d / SLAM.radius, 0, 1);
        const dmg = SLAM.damage * (1 - t * (1 - SLAM.minFalloff));
        _tmpB.set(e.position.x - pos.x, 0, e.position.z - pos.z);
        const len = _tmpB.length();
        if (len > 1e-4) _tmpB.multiplyScalar(SLAM.knockback / len);
        else _tmpB.set(0, 0, 0);
        e.takeDamage(dmg, { knockback: _tmpB, stun: SLAM.stun, source: 'slam' });
        this.registerHit(dmg);
        effects.sparks(
          _tmpC.set(e.position.x, e.position.y + e.height * 0.5, e.position.z),
          0x9fd8ff, 12, 7
        );
      }
    }
  }

  _tryUltimate() {
    if (this.action !== 'none' || this.ultimateActive) return;
    if (this.thunder < this.maxThunder) return;

    this.ultimateActive = true;
    this.ultimateT = 0;
    this.ultimateBoltTimer = 0;
    this.ultimateAuraTimer = 0;
    this.invulnTimer = 0;
    this._startAction('ultimate', ULTIMATE.duration);
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.velocity.y = 0;
    this.grounded = false;

    // Storm intensifies for the duration.
    this.ctx.world.setStorm(1);
    this.stormRestoreTimer = ULTIMATE.duration + 4;
    this.ctx.audio.play('ultimate', { position: this.position });
    this.ctx.effects.flash('#cfe8ff', 0.7, 0.5);
    this.ctx.effects.shake(0.5, 0.6);
  }

  /** Ultimate: rise, hover, periodic bolts, final blast, descend. */
  _updateUltimate(dt) {
    // Storm restore countdown (runs even outside the ultimate).
    if (this.stormRestoreTimer > 0) {
      this.stormRestoreTimer -= dt;
      if (this.stormRestoreTimer <= 0) {
        this.stormRestoreTimer = -1;
        // Restore a moderate storm level; main.js may override per wave.
        this.ctx.world.setStorm(0.55);
      }
    }

    if (!this.ultimateActive) return;

    this.ultimateT += dt;
    const t = this.ultimateT;
    const pos = this.position;
    const groundY = this.ctx.world.getHeight(pos.x, pos.z);
    const hoverY = groundY + ULTIMATE.height;

    // Phase 1 (0..0.8s): rise. Phase 2: hover with bob. Last 0.8s: descend.
    if (t < 0.8) {
      pos.y = damp(pos.y, hoverY, 4, dt);
    } else if (t < ULTIMATE.duration - 0.8) {
      pos.y = damp(pos.y, hoverY + Math.sin(t * 2.4) * 0.35, 6, dt);
    } else {
      pos.y = damp(pos.y, groundY, 5, dt);
    }

    // Drain thunder over the duration.
    this.thunder = Math.max(0, this.maxThunder * (1 - t / ULTIMATE.duration));

    // Periodic lightning bolts.
    this.ultimateBoltTimer -= dt;
    if (this.ultimateBoltTimer <= 0 && t < ULTIMATE.duration - 0.5) {
      this.ultimateBoltTimer = ULTIMATE.boltInterval;
      this._ultimateStrikeBolt();
    }

    // Electric aura crackling around Thor.
    this.ultimateAuraTimer -= dt;
    if (this.ultimateAuraTimer <= 0) {
      this.ultimateAuraTimer = 0.3;
      this.ctx.effects.electricAura(this.group, 0.4);
    }

    // Final blast when the action ends.
    if (t >= ULTIMATE.duration && this.action !== 'ultimate') {
      this._ultimateFinalBlast();
    } else if (t >= ULTIMATE.duration + 0.15) {
      // Safety: ensure the blast happened exactly once.
      this._ultimateFinalBlast();
    }
  }

  _ultimateFinalBlast() {
    this.ultimateActive = false;
    const ctx = this.ctx;
    const pos = this.position;
    const groundY = ctx.world.getHeight(pos.x, pos.z);
    _tmpA.set(pos.x, groundY, pos.z);

    ctx.effects.shockwave(_tmpA, ULTIMATE.finalRadius, 0xbfe6ff, 0.9);
    ctx.effects.flash('#cfe8ff', 0.8, 0.4);
    ctx.effects.shake(0.9, 0.6);
    ctx.effects.rockDebris(_tmpA, 20);
    ctx.audio.play('slam', { position: pos, pitch: 0.8 });

    const enemies = ctx.enemies;
    if (enemies) {
      const near = enemies.getInRadius(pos, ULTIMATE.finalRadius);
      for (const e of near) {
        if (!e.alive) continue;
        _tmpB.set(e.position.x - pos.x, 0, e.position.z - pos.z);
        const len = _tmpB.length();
        if (len > 1e-4) _tmpB.multiplyScalar(16 / len);
        e.takeDamage(ULTIMATE.finalDamage, { knockback: _tmpB, stun: 1.5, source: 'ultimate' });
        this.registerHit(ULTIMATE.finalDamage);
      }
    }
  }

  /** One random bolt during the ultimate: enemy within 35, else ground. */
  _ultimateStrikeBolt() {
    const ctx = this.ctx;
    const effects = ctx.effects;
    const enemies = ctx.enemies;

    let struck = false;
    if (enemies) {
      const near = enemies.getInRadius(this.position, ULTIMATE.boltRange);
      if (near.length > 0) {
        const e = choice(near);
        if (e.alive) {
          const chestY = e.position.y + e.height * 0.6;
          _tmpC.set(e.position.x, chestY, e.position.z);
          this._skyStart(_tmpC, _tmpB);
          effects.lightningBolt(_tmpB, _tmpC, { color: 0xbfe6ff, width: 0.15, duration: 0.28, branches: 3 });
          e.takeDamage(ULTIMATE.boltDamage, { stun: 0.5, source: 'ultimate' });
          this.registerHit(ULTIMATE.boltDamage);
          effects.sparks(_tmpC, 0x9fd8ff, 12, 7);
          struck = true;
        }
      }
    }
    if (!struck) {
      const a = rand(0, Math.PI * 2);
      const r = rand(6, 24);
      const px = this.position.x + Math.sin(a) * r;
      const pz = this.position.z + Math.cos(a) * r;
      const py = ctx.world.getHeight(px, pz);
      _tmpC.set(px, py, pz);
      this._skyStart(_tmpC, _tmpB);
      effects.lightningBolt(_tmpB, _tmpC, { color: 0xbfe6ff, width: 0.13, duration: 0.28, branches: 2 });
      effects.sparks(_tmpC, 0x9fd8ff, 8, 6);
    }
    ctx.audio.play('lightning', { position: this.position, volume: 0.7 });
  }

  _tryDodge() {
    if (this.ultimateActive) return;
    if (this.cdDodge > 0) return;
    if (this.stamina < DODGE.cost) return;
    // Dodging cancels attacks but not hard-locked actions.
    if (this.action !== 'none' && !this._isAttack(this.action) && this.action !== 'throw') return;

    this.stamina -= DODGE.cost;
    this.staminaRegenDelay = STAMINA_REGEN_DELAY;
    this.cdDodge = DODGE.cooldown;
    this._startAction('dodge', DODGE.duration);
    this.dodgeInvuln = true;
    this.invulnTimer = Math.max(this.invulnTimer, DODGE.duration * 0.8);
    this.ctx.audio.play('dodge', { position: this.position });
  }

  /* ==========================================================================
   * Godstorm (SPEC4 Part B item 4) — Thor, God of Thunder
   * ========================================================================*/

  _tryGodstorm() {
    if (this.action !== 'none' || this.ultimateActive) return;
    if (this.cdGodstorm > 0) return;
    if (this.thunder < GODSTORM.cost) return;
    if (this.godstormActive) return;

    this.thunder -= GODSTORM.cost;
    this.cdGodstorm = GODSTORM.cooldown;
    this.godstormActive = true;
    this.godstormT = 0;
    this.godstormAuraTimer = 0;
    this.godstormSparkTimer = 0;
    this.godstormArcTimer = 0;

    // Raise the hammer to the sky (reuse the lightning-call pose/animation).
    this._startAction('lightning', LIGHTNING.duration);
    this._showGodstormEyes();

    // Activation: a sky bolt strikes Thor himself.
    const pos = this.position;
    _tmpA.set(pos.x, pos.y + 2.0, pos.z);
    this._skyStart(_tmpA, _tmpB);
    this.ctx.effects.lightningBolt(_tmpB, _tmpA, { color: 0xbfe6ff, width: 0.22, duration: 0.45, branches: 5 });
    this.ctx.effects.flash('#cfe8ff', 0.35, 0.3);
    this.ctx.effects.shake(0.5, 0.45);
    this.ctx.audio.play('ultimate', { position: pos });
    this.ctx.audio.play('lightning', { position: pos });

    // Activation shockwave: radius 10, 60 damage + knockback.
    const groundY = this.ctx.world.getHeight(pos.x, pos.z);
    _tmpA.set(pos.x, groundY, pos.z);
    this.ctx.effects.shockwave(_tmpA, GODSTORM.activationShockwaveRadius, 0x88ccff, 0.7);
    const enemies = this.ctx.enemies;
    if (enemies) {
      const near = enemies.getInRadius(pos, GODSTORM.activationShockwaveRadius);
      for (const e of near) {
        if (!e.alive) continue;
        _tmpB.set(e.position.x - pos.x, 0, e.position.z - pos.z);
        const len = _tmpB.length();
        if (len > 1e-4) _tmpB.multiplyScalar(GODSTORM.activationKnockback / len);
        else _tmpB.set(0, 0, 0);
        e.takeDamage(GODSTORM.activationDamage, { knockback: _tmpB, stun: 0.8, source: 'godstorm' });
        this.registerHit(GODSTORM.activationDamage);
        this.ctx.effects.sparks(
          _tmpC.set(e.position.x, e.position.y + e.height * 0.5, e.position.z),
          0x9fd8ff, 12, 7
        );
      }
    }
  }

  /** Per-frame godstorm upkeep: aura, hammer sparks, lightning arcs, timer. */
  _updateGodstorm(dt) {
    if (!this.godstormActive) return;

    this.godstormT += dt;
    if (this.godstormT >= GODSTORM.duration) {
      this.godstormActive = false;
      this._hideGodstormEyes();
      return;
    }

    const ctx = this.ctx;
    const effects = ctx.effects;

    // Lightning wreath around Thor's model (refreshed every 0.4 s).
    this.godstormAuraTimer -= dt;
    if (this.godstormAuraTimer <= 0) {
      this.godstormAuraTimer = GODSTORM.auraInterval;
      effects.electricAura(this.group, GODSTORM.auraInterval + 0.1);
    }

    // Crackling sparks at the hammer head while it is in hand.
    this.godstormSparkTimer -= dt;
    if (this.godstormSparkTimer <= 0) {
      this.godstormSparkTimer = GODSTORM.sparkInterval;
      if (this.hammerHeld && ctx.hammer && ctx.hammer.mesh) {
        this.handSocket.getWorldPosition(_tmpA);
        effects.sparks(_tmpA, 0x9fd8ff, 3, 4);
      }
    }

    // Lightning arc: leaps from Thor to the nearest enemy within 12 m.
    this.godstormArcTimer -= dt;
    if (this.godstormArcTimer <= 0) {
      this.godstormArcTimer = GODSTORM.arcInterval;
      this._godstormArc();
    }
  }

  /** One godstorm arc: Thor -> nearest enemy within range (40 dmg, stun 0.3). */
  _godstormArc() {
    const ctx = this.ctx;
    const effects = ctx.effects;
    const enemies = ctx.enemies;

    // Thor's chest as the arc origin.
    _tmpA.set(this.position.x, this.position.y + 1.6, this.position.z);

    let target = null;
    if (enemies) {
      const near = enemies.getInRadius(this.position, GODSTORM.arcRange);
      let bestDist = Infinity;
      for (const e of near) {
        if (!e.alive) continue;
        const d = horizontalDistance(e.position, this.position);
        if (d < bestDist) {
          bestDist = d;
          target = e;
        }
      }
    }

    if (target) {
      _tmpB.set(target.position.x, target.position.y + target.height * 0.6, target.position.z);
      effects.lightningBolt(_tmpA, _tmpB, { color: 0xbfe6ff, width: 0.12, duration: 0.22, branches: 2 });
      target.takeDamage(GODSTORM.arcDamage, { stun: GODSTORM.arcStun, source: 'godstorm' });
      this.registerHit(GODSTORM.arcDamage);
      effects.sparks(_tmpB, 0x9fd8ff, 10, 6);
      ctx.audio.play('lightning', { position: target.position, volume: 0.45 });
    } else {
      // No target: a small arc crackles around Thor anyway.
      const a = rand(0, Math.PI * 2);
      _tmpB.set(
        this.position.x + Math.sin(a) * 1.2,
        this.position.y + rand(0.6, 2.2),
        this.position.z + Math.cos(a) * 1.2
      );
      effects.lightningBolt(_tmpA, _tmpB, { color: 0x9fd8ff, width: 0.08, duration: 0.15, branches: 1 });
    }
  }

  /**
   * Godstorm eye glow: two small emissive blue-white spheres attached to the
   * head bone (NO lights — SPEC4 global rules). Created lazily on first use
   * and reused afterwards.
   */
  _showGodstormEyes() {
    if (this._eyeGlowMeshes) {
      for (const m of this._eyeGlowMeshes) m.visible = true;
      return;
    }
    const head = this.parts ? this.parts.head : null;
    if (!head) return;
    const geo = new THREE.SphereGeometry(0.035, 8, 8);
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xcfe8ff).multiplyScalar(4) });
    mat.toneMapped = false;
    this._eyeGlowMeshes = [];
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(geo, mat);
      eye.position.set(side * 0.075, 0.1, 0.13);
      eye.visible = true;
      head.add(eye);
      this._eyeGlowMeshes.push(eye);
    }
  }

  _hideGodstormEyes() {
    if (!this._eyeGlowMeshes) return;
    for (const m of this._eyeGlowMeshes) {
      m.visible = false;
      if (m.parent) m.parent.remove(m);
    }
    this._eyeGlowMeshes = null;
  }

  /* ==========================================================================
   * Movement & physics
   * ========================================================================*/

  _updateMovement(dt) {
    const input = this.ctx.input;

    // Desired horizontal movement direction relative to camera yaw.
    let ix = 0;
    let iz = 0;
    // Analog input (touch joystick): x = strafe right, y = forward.
    // Used instead of WASD when its length exceeds 0.1; magnitude scales speed.
    let analogMag = 0;
    if (input.moveAxis) {
      const ax = input.moveAxis.x;
      const ay = input.moveAxis.y;
      const alen = Math.hypot(ax, ay);
      if (alen > 0.1) {
        ix = ax / alen;
        iz = ay / alen;
        analogMag = Math.min(alen, 1);
      }
    }
    if (analogMag === 0) {
      if (input.isDown('KeyW') || input.isDown('ArrowUp')) iz += 1;
      if (input.isDown('KeyS') || input.isDown('ArrowDown')) iz -= 1;
      if (input.isDown('KeyD') || input.isDown('ArrowRight')) ix += 1;
      if (input.isDown('KeyA') || input.isDown('ArrowLeft')) ix -= 1;
    }

    const hasInput = (ix !== 0 || iz !== 0);

    // Sprint: ShiftLeft on keyboard, full analog tilt (>= 0.95) on touch.
    const wantSprintInput = analogMag > 0 ? analogMag >= 0.95 : input.isDown('ShiftLeft');
    const wantSprint = wantSprintInput && hasInput && this.stamina > 0 &&
                       this.action === 'none' && this.grounded;
    this.sprinting = wantSprint;
    if (wantSprint) {
      this.stamina = Math.max(0, this.stamina - SPRINT_STAMINA_COST * dt);
      this.staminaRegenDelay = STAMINA_REGEN_DELAY;
      if (this.stamina <= 0) this.sprinting = false;
    } else if (this.staminaRegenDelay > 0) {
      this.staminaRegenDelay -= dt;
    } else {
      this.stamina = Math.min(this.maxStamina, this.stamina + STAMINA_REGEN * dt);
    }

    // Dodge overrides normal movement.
    if (this.action === 'dodge') {
      // Roll direction captured at the start: use current move input or facing.
      let dx, dz;
      if (hasInput) {
        dx = ix; dz = iz;
      } else {
        dx = Math.sin(this.yaw); dz = Math.cos(this.yaw);
      }
      const len = Math.hypot(dx, dz) || 1;
      this.position.x += (dx / len) * DODGE.speed * dt;
      this.position.z += (dz / len) * DODGE.speed * dt;
      this.moveSpeedNorm = 1.4;
      return;
    }

    // Slam: reduced air control.
    let speed = this.sprinting ? SPRINT_SPEED : WALK_SPEED;
    // Godstorm: move speed ×1.35 (SPEC4).
    if (this.godstormActive) speed *= GODSTORM.speedMult;
    let control = 1;
    if (this.action === 'slam') control = this.grounded ? 0.3 : 0.15;
    if (this._isAttack(this.action)) control = this.grounded ? 0.25 : 0.1;
    if (this.action === 'lightning' || this.action === 'throw' || this.action === 'catch') {
      control = this.grounded ? 0.15 : 0.1;
    }
    if (this.ultimateActive) control = 0;

    if (hasInput && control > 0) {
      // Camera-relative basis.
      const fx = Math.sin(this.camYaw);
      const fz = Math.cos(this.camYaw);
      const rx = -Math.cos(this.camYaw);
      const rz = Math.sin(this.camYaw);
      _tmpDir.set(
        fx * iz + rx * ix,
        0,
        fz * iz + rz * ix
      );
      const len = _tmpDir.length();
      if (len > 1e-4) {
        _tmpDir.multiplyScalar(1 / len);
        // Analog magnitude scales the speed (full tilt = full speed).
        const mag = analogMag > 0 ? analogMag : 1;
        this.position.x += _tmpDir.x * speed * control * mag * dt;
        this.position.z += _tmpDir.z * speed * control * mag * dt;
      }
      const targetNorm = (this.sprinting ? 1.4 : 1) * control * (analogMag > 0 ? analogMag : 1);
      this.moveSpeedNorm = damp(this.moveSpeedNorm, targetNorm, 10, dt);

      // Turn toward the move direction (unless attacking: face camera forward).
      if (!this._isAttack(this.action) && this.action !== 'throw' && this.action !== 'lightning') {
        const targetYaw = Math.atan2(_tmpDir.x, _tmpDir.z);
        this.yaw = dampAngle(this.yaw, targetYaw, 12, dt);
      }
    } else {
      this.moveSpeedNorm = damp(this.moveSpeedNorm, 0, 10, dt);
    }

    // While attacking, Thor faces the camera forward direction.
    if (this._isAttack(this.action) || this.action === 'throw') {
      this.yaw = dampAngle(this.yaw, this.camYaw, 14, dt);
    }

    // Footstep sounds by gait phase.
    if (this.grounded && this.moveSpeedNorm > 0.15) {
      const prev = this.gaitPhase;
      this.gaitPhase += dt * (4 + this.moveSpeedNorm * 6);
      if (Math.floor(prev / Math.PI) !== Math.floor(this.gaitPhase / Math.PI)) {
        this.ctx.audio.play('footstep', {
          position: this.position,
          volume: this.sprinting ? 0.8 : 0.5,
          pitch: rand(0.85, 1.15)
        });
      }
    }
  }

  _updatePhysics(dt) {
    const ctx = this.ctx;
    const pos = this.position;

    // Slam dive physics.
    this._updateSlamPhysics(dt);

    // Gravity (not while hovering in the ultimate).
    if (!this.ultimateActive) {
      this.velocity.y += GRAVITY * dt;
    }

    // Knockback / impulse horizontal velocity (decays quickly).
    pos.x += this.velocity.x * dt;
    pos.z += this.velocity.z * dt;
    pos.y += this.velocity.y * dt;
    const hLambda = this.grounded ? 8 : 1.5;
    this.velocity.x = damp(this.velocity.x, 0, hLambda, dt);
    this.velocity.z = damp(this.velocity.z, 0, hLambda, dt);

    // Ground snap.
    const groundY = ctx.world.getHeight(pos.x, pos.z);
    this.wasGrounded = this.grounded;
    const fallSpeed = this.velocity.y; // capture BEFORE zeroing on impact
    if (pos.y <= groundY) {
      pos.y = groundY;
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.grounded = true;
      // Landing feedback when falling fast.
      if (!this.wasGrounded && fallSpeed < FAST_FALL_SPEED) {
        ctx.audio.play('land', { position: pos });
        ctx.effects.dust(pos, 10);
        if (fallSpeed < -16) ctx.effects.shake(0.15, 0.15);
      }
    } else {
      this.grounded = false;
    }

    // World collision (colliders + arena clamp).
    ctx.world.resolveCollision(pos, this.radius);
  }

  /* ==========================================================================
   * Enemy separation
   * ========================================================================*/

  _pushOutOfEnemies() {
    const enemies = this.ctx.enemies;
    if (!enemies) return;
    const near = enemies.getInRadius(this.position, 3);
    for (let i = 0; i < near.length; i++) {
      const e = near[i];
      if (!e.alive) continue;
      const minDist = this.radius + e.radius;
      _tmpA.set(
        this.position.x - e.position.x,
        0,
        this.position.z - e.position.z
      );
      const dist = _tmpA.length();
      if (dist < minDist && dist > 1e-4) {
        const push = (minDist - dist);
        _tmpA.multiplyScalar(1 / dist);
        this.position.x += _tmpA.x * push * 0.6;
        this.position.z += _tmpA.z * push * 0.6;
      }
    }
  }

  /* ==========================================================================
   * Death
   * ========================================================================*/

  _updateDead(dt) {
    // Keep the body on the ground and count down to the death report.
    const groundY = this.ctx.world.getHeight(this.position.x, this.position.z);
    if (this.position.y > groundY) {
      this.velocity.y += GRAVITY * dt;
      this.position.y = Math.max(groundY, this.position.y + this.velocity.y * dt);
      if (this.position.y === groundY) this.velocity.y = 0;
    }
    this.velocity.x = damp(this.velocity.x, 0, 8, dt);
    this.velocity.z = damp(this.velocity.z, 0, 8, dt);
    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;

    if (this.deathTimer > 0) {
      this.deathTimer -= dt;
      if (this.deathTimer <= 0) {
        this.deathTimer = -1;
        if (this.ctx.game && typeof this.ctx.game.onPlayerDeath === 'function') {
          this.ctx.game.onPlayerDeath();
        }
      }
    }
  }

  /* ==========================================================================
   * Thunder glow / full-charge sparks
   * ========================================================================*/

  _updateGlow(dt) {
    const frac = clamp(this.thunder / this.maxThunder, 0, 1);

    // Megingjörð buckle glow follows the charge.
    const buckleMat = this.materials.buckleGlow;
    if (buckleMat) {
      const target = 0.4 + frac * 2.2 + (frac >= 1 ? Math.sin(this.ctx.time * 6) * 0.4 : 0);
      buckleMat.emissiveIntensity = damp(buckleMat.emissiveIntensity, target, 8, 1 / 60);
    }

    // Hammer rune glow (when held; the hammer module also updates it).
    if (this.hammerHeld && this.ctx.hammer && this.ctx.hammer.mesh) {
      const runeMat = this.ctx.hammer.mesh.userData.runeMaterial;
      if (runeMat) {
        runeMat.emissiveIntensity = 0.35 + frac * 1.6;
      }
    }

    // Full charge: small random sparks around Thor.
    if (frac >= 1 && this.alive) {
      this.fullThunderSparkTimer -= dt;
      if (this.fullThunderSparkTimer <= 0) {
        this.fullThunderSparkTimer = rand(0.25, 0.7);
        _tmpA.set(
          this.position.x + rand(-0.8, 0.8),
          this.position.y + rand(0.4, 2.2),
          this.position.z + rand(-0.8, 0.8)
        );
        this.ctx.effects.sparks(_tmpA, 0x9fd8ff, 4, 3);
      }
    }
  }

  /* ==========================================================================
   * Animation
   * ========================================================================*/

  _animate(dt) {
    const s = {
      speed: this.moveSpeedNorm,
      grounded: this.grounded,
      vy: this.velocity.y,
      action: this.action,
      actionT: this.actionT,
      hammerHeld: this.hammerHeld,
      flying: this.ctx.hammer ? this.ctx.hammer.state !== 'held' : false,
      time: this.ctx.time
    };
    this.animator.update(dt, s);
    this.group.rotation.y = this.yaw;
  }
}