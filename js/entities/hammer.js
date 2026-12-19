import * as THREE from 'three';
import { createMjolnir } from './mjolnir.js';

/* ============================================================================
 * THUNDERBORN — js/entities/hammer.js  (worker W5)
 * Mjölnir: throw / flight / return physics, enemy hit detection, and the
 * in-flight visuals (SPEC2):
 *   - smooth fading ribbon trail (triangle strip of recent head positions)
 *   - 3-4 jagged electric crackle arcs around the head (regenerated 0.05 s)
 *   - one PointLight riding with the hammer while airborne
 *   - rune glow: 6 while flying, else 0.5 + 5.5 * thunder fraction + flicker
 *
 * Spec contract (SPEC.md, section js/entities/hammer.js):
 *   export class Hammer {
 *     constructor(ctx)   // available: scene, camera, audio, input, effects,
 *                        //            world, hud. NOT player/enemies (lazy).
 *     mesh               // THREE.Group from createMjolnir()
 *     state              // 'held' | 'flying' | 'returning'
 *     attachTo(obj3D)    // parent mesh to socket, zero local transform
 *     throw(origin, dir) // detach to scene, velocity = dir * 42, 'flying'
 *     recall()           // flying -> 'returning'
 *     update(dt)
 *     reset()            // re-attach to ctx.player.handSocket
 *   }
 * ==========================================================================*/

/* Tuning constants (all from the spec). */
const THROW_SPEED = 42;          // m/s on release
const MAX_FLIGHT_DISTANCE = 32;  // meters before auto-return
const MAX_FLIGHT_TIME = 1.1;     // seconds before auto-return
const GROUND_CLEARANCE = 0.3;    // hammer y below terrain height + this => impact
const STUCK_TIME = 0.25;         // pause when embedded in terrain
const RETURN_SPEED_MIN = 20;     // m/s at start of return
const RETURN_SPEED_MAX = 55;     // m/s at end of return
const CATCH_RADIUS = 1.0;        // attach distance to the hand socket
const HIT_RADIUS = 1.6;          // enemy hit radius around the hammer
// SPEC4: hammer throw damage ×2 and the hammer PIERCES (keeps flying through
// enemies, hitting each once per throw).
const HIT_DAMAGE_FLYING = 70;    // 35 × 2
const HIT_DAMAGE_RETURNING = 56; // 28 × 2
const HIT_KNOCKBACK = 10;
const HIT_STUN = 0.6;
// SPEC4: each hit arcs a small lightning bolt to the nearest other enemy
// within 6 m for 25 damage.
const ARC_RANGE = 6;
const ARC_DAMAGE = 25;
const ARC_STUN = 0.3;
const SPIN_RATE = 26;            // rad/s around local X while airborne
const SPARK_INTERVAL = 0.06;     // seconds between tiny electric sparks
const SPIN_SOUND_INTERVAL = 0.15;// seconds between 'hammerSpin' loops

/* In-flight visual constants (SPEC2). */
const TRAIL_POINTS = 20;         // head positions kept for the ribbon
const TRAIL_WIDTH = 0.25;        // ribbon width at the head, tapering to 0
const TRAIL_LIFE = 0.32;         // seconds a trail point stays alive
const ARC_INTERVAL = 0.05;       // seconds between crackle arc regenerations
const ARC_COUNT = 4;             // jagged arcs around the head
const ARC_SEGMENTS = 6;          // segments per arc
const ARC_RADIUS = 0.16;         // base radius of the arcs around the head
const LIGHT_INTENSITY = 6;       // riding PointLight intensity
const LIGHT_DISTANCE = 8;
const RUNE_GLOW_FLYING = 6;      // emissiveIntensity while airborne
const RUNE_GLOW_HELD_BASE = 0.5; // held: 0.5 + 5.5 * thunder fraction
const RUNE_GLOW_HELD_RANGE = 5.5;

/* Reusable temporaries (no per-frame allocations). */
const _tmpA = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
const _tmpC = new THREE.Vector3();
const _tmpDir = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _upVec = new THREE.Vector3(0, 1, 0);
const _sideVec = new THREE.Vector3();
const _viewVec = new THREE.Vector3();

/* Head center in mesh space (mjolnir.js sets userData.headLocalY = 0.37). */
const _headLocal = new THREE.Vector3(0, 0.37, 0);

/* ---------------------------------------------------------------------------
 * Hammer
 * -------------------------------------------------------------------------*/
export class Hammer {
  /**
   * @param {object} ctx shared context. Available at construction:
   *   scene, camera, audio, input, effects, world, hud.
   *   ctx.player / ctx.enemies are used lazily (they exist by update time).
   */
  constructor(ctx) {
    this.ctx = ctx;

    /** The Mjölnir mesh (origin at grip, handle along local +Y). */
    this.mesh = createMjolnir();
    this.mesh.name = 'mjolnir';
    if (typeof this.mesh.userData.headLocalY === 'number') {
      _headLocal.set(0, this.mesh.userData.headLocalY, 0);
    }

    /** 'held' | 'flying' | 'returning' */
    this.state = 'held';

    /* --- flight bookkeeping --- */
    this.velocity = new THREE.Vector3();
    this.flightOrigin = new THREE.Vector3(); // world position at throw
    this.flightDistance = 0;                 // meters traveled this leg
    this.flightTime = 0;                     // seconds since leg started
    this.stuckTimer = 0;                     // >0 while embedded in terrain
    this.returnSpeed = RETURN_SPEED_MIN;
    this.curveSign = 1;                      // random side for the return curve
    this.returnTime = 0;                     // seconds since the return leg began
    this.hitSet = new Set();                 // enemies hit this THROW (once each — pierce)

    /* --- timers --- */
    this.sparkTimer = 0;
    this.spinSoundTimer = 0;
    this.arcTimer = 0;
    this.glowFlicker = 0;

    /* --- trail: smooth fading ribbon (triangle strip) --- */
    this.trailPoints = []; // { pos: Vector3, age: number } newest last
    this._buildTrailMesh();

    /* --- electric crackle arcs around the head --- */
    this._buildArcs();

    /* --- riding PointLight (one, reused; counted in Q.maxPointLights) --- */
    this.light = new THREE.PointLight(0x88ccff, 0, LIGHT_DISTANCE, 2);
    this.light.name = 'mjolnirLight';
    this.light.visible = false;
    ctx.scene.add(this.light);

    /* Start held (player attaches it in reset(); also self-attach if possible). */
    if (ctx.player && ctx.player.handSocket) {
      this.attachTo(ctx.player.handSocket);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Visual construction                                                 */
  /* ------------------------------------------------------------------ */

  /** Ribbon triangle strip: TRAIL_POINTS positions -> (N-1)*2 triangles. */
  _buildTrailMesh() {
    const segs = TRAIL_POINTS - 1;
    const vertCount = TRAIL_POINTS * 2;
    const positions = new Float32Array(vertCount * 3);
    const alphas = new Float32Array(vertCount);
    const indices = [];
    for (let i = 0; i < segs; i++) {
      const a = i * 2, b = i * 2 + 1, c = i * 2 + 2, d = i * 2 + 3;
      indices.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
    geo.setIndex(indices);
    geo.setDrawRange(0, 0);

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(0x88ccff).multiplyScalar(2.5) }
      },
      vertexShader: `
        attribute float aAlpha;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          gl_FragColor = vec4(uColor * vAlpha, vAlpha);
        }
      `
    });
    // HDR-bright additive energy: skip tone mapping so bloom picks it up.
    mat.toneMapped = false;

    this.trailMesh = new THREE.Mesh(geo, mat);
    this.trailMesh.name = 'mjolnirTrail';
    this.trailMesh.frustumCulled = false;
    this.trailMesh.renderOrder = 5;
    this.trailMesh.visible = false;
    this.ctx.scene.add(this.trailMesh);
  }

  /** LineSegments holding ARC_COUNT jagged arcs around the head. */
  _buildArcs() {
    const segCount = ARC_COUNT * ARC_SEGMENTS;
    const positions = new Float32Array(segCount * 2 * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(0x9fdcff).multiplyScalar(4),
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    mat.toneMapped = false;
    this.arcMesh = new THREE.LineSegments(geo, mat);
    this.arcMesh.name = 'mjolnirArcs';
    this.arcMesh.frustumCulled = false;
    this.arcMesh.renderOrder = 6;
    this.arcMesh.visible = false;
    this.ctx.scene.add(this.arcMesh);
  }

  /* ------------------------------------------------------------------ */
  /* State transitions                                                    */
  /* ------------------------------------------------------------------ */

  /**
   * Parent the hammer to a socket Object3D with zero local transform so the
   * handle (local +Y) aligns with the socket's local Y.
   */
  attachTo(object3D) {
    if (!object3D) return;
    if (this.mesh.parent !== object3D) {
      object3D.add(this.mesh);
    }
    this.mesh.position.set(0, 0, 0);
    this.mesh.rotation.set(0, 0, 0);
    this.mesh.scale.set(1, 1, 1);
    this.state = 'held';
    this.velocity.set(0, 0, 0);
    this.stuckTimer = 0;
    this.hitSet.clear();
    this._hideAirVisuals();
  }

  /**
   * Detach to the scene preserving the current world transform, then place
   * at `origin` and launch along `direction` (normalized internally).
   */
  throw(origin, direction) {
    // Detach to the scene preserving the current world transform.
    detachToScene(this.mesh, this.ctx.scene);
    this.mesh.position.copy(origin);
    this.state = 'flying';
    this.flightOrigin.copy(origin);
    this.flightDistance = 0;
    this.flightTime = 0;
    this.stuckTimer = 0;
    this.hitSet.clear();
    this.trailPoints.length = 0;

    _tmpDir.copy(direction);
    if (_tmpDir.lengthSq() < 1e-8) _tmpDir.set(0, 0, 1);
    _tmpDir.normalize();
    this.velocity.copy(_tmpDir).multiplyScalar(THROW_SPEED);

    // Face the head along the throw direction (handle trails behind).
    this._orientToVelocity();

    if (this.ctx.audio) this.ctx.audio.play('throw', { position: origin });
  }

  /** If flying, switch to the homing return leg. */
  recall() {
    if (this.state !== 'flying') return;
    this._beginReturn();
  }

  /** Re-attach to the player's right-hand socket (called on player reset). */
  reset() {
    const socket = this.ctx.player ? this.ctx.player.handSocket : null;
    if (socket) {
      this.attachTo(socket);
    } else {
      // Fallback: park it in the scene, held state, hidden visuals.
      detachToScene(this.mesh, this.ctx.scene);
      this.mesh.position.set(0, 0, 0);
      this.mesh.rotation.set(0, 0, 0);
      this.state = 'held';
      this.velocity.set(0, 0, 0);
      this._hideAirVisuals();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Per-frame update                                                     */
  /* ------------------------------------------------------------------ */

  update(dt) {
    if (this.state === 'held') {
      this._updateRuneGlowHeld(dt);
      this._fadeTrail(dt);
      return;
    }

    if (this.state === 'flying') {
      this._updateFlying(dt);
    } else if (this.state === 'returning') {
      this._updateReturning(dt);
    }

    this._emitTrailPoint();
    this._fadeTrail(dt);
    this._updateArcs(dt);
    this._updateLight();
    this._ambientSparks(dt);
    this._spinSound(dt);
    this._updateRuneGlowFlying(dt);
  }

  /* ------------------------------------------------------------------ */
  /* Flying leg                                                           */
  /* ------------------------------------------------------------------ */

  _updateFlying(dt) {
    // Embedded in terrain: pause briefly, then return.
    if (this.stuckTimer > 0) {
      this.stuckTimer -= dt;
      this.velocity.set(0, 0, 0);
      if (this.stuckTimer <= 0) this._beginReturn();
      return;
    }

    this.flightTime += dt;

    // Straight flight.
    _tmpA.copy(this.velocity).multiplyScalar(dt);
    this.mesh.position.add(_tmpA);
    this.flightDistance += _tmpA.length();

    // Fast spin around the local X axis (the head tumbles end over end).
    _tmpQuat.setFromAxisAngle(_tmpDir.set(1, 0, 0), SPIN_RATE * dt);
    this.mesh.quaternion.multiply(_tmpQuat);

    // Enemy hits along the way.
    this._checkHits(HIT_DAMAGE_FLYING);

    // Terrain impact: stop, dust + sparks, then return.
    const groundY = this.ctx.world.getHeight(this.mesh.position.x, this.mesh.position.z);
    if (this.mesh.position.y < groundY + GROUND_CLEARANCE) {
      this.mesh.position.y = groundY + GROUND_CLEARANCE;
      this.stuckTimer = STUCK_TIME;
      if (this.ctx.effects) {
        this.ctx.effects.dust(this.mesh.position, 10);
        this.ctx.effects.sparks(this.mesh.position, 0x9fd8ff, 14, 6);
      }
      if (this.ctx.audio) this.ctx.audio.play('rockImpact', { position: this.mesh.position });
      return;
    }

    // Auto-return conditions: distance or time budget exhausted.
    if (this.flightDistance >= MAX_FLIGHT_DISTANCE || this.flightTime >= MAX_FLIGHT_TIME) {
      this._beginReturn();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Returning leg (homing on the hand socket)                            */
  /* ------------------------------------------------------------------ */

  _updateReturning(dt) {
    const player = this.ctx.player;
    const socket = player ? player.handSocket : null;

    // Target: the hand socket's world position (fallback: player position).
    if (socket) {
      socket.getWorldPosition(_tmpA);
    } else if (player) {
      _tmpA.copy(player.position);
      _tmpA.y += 1.4;
    } else {
      _tmpA.set(0, 2, 0);
    }

    // Ramp speed 20 -> 55 over the return.
    this.returnSpeed = Math.min(RETURN_SPEED_MAX, this.returnSpeed + 60 * dt);
    this.returnTime += dt;

    _tmpDir.copy(_tmpA).sub(this.mesh.position);
    const dist = _tmpDir.length();

    // Step this frame; the catch radius grows with the step so a fast hammer
    // (or a low frame rate) can never tunnel past / orbit the hand.
    const step = this.returnSpeed * dt;
    const catchRadius = Math.max(CATCH_RADIUS, step * 1.2);

    // Caught (or safety snap after 3 s of returning): attach and notify.
    if (dist <= catchRadius || this.returnTime > 3.0) {
      if (socket) {
        this.attachTo(socket);
        if (player.onHammerCaught) player.onHammerCaught();
      } else {
        this.state = 'held';
        this.velocity.set(0, 0, 0);
        this._hideAirVisuals();
      }
      return;
    }

    _tmpDir.normalize();

    // Slight curved path: add a perpendicular offset that fades to zero as
    // the distance shrinks, so the path always converges on the hand.
    const curveAmount = Math.min(1, dist / 12) * 6;
    _tmpB.set(-_tmpDir.z, 0, _tmpDir.x); // horizontal perpendicular
    if (_tmpB.lengthSq() > 1e-8) {
      _tmpB.normalize().multiplyScalar(curveAmount * this.curveSign);
      _tmpDir.add(_tmpB).normalize();
    }

    // Move by at most the remaining distance (never overshoot the hand).
    this.velocity.copy(_tmpDir).multiplyScalar(this.returnSpeed);
    this.mesh.position.addScaledVector(_tmpDir, Math.min(step, dist));

    // Keep above terrain while homing.
    const groundY = this.ctx.world.getHeight(this.mesh.position.x, this.mesh.position.z);
    if (this.mesh.position.y < groundY + GROUND_CLEARANCE) {
      this.mesh.position.y = groundY + GROUND_CLEARANCE;
    }

    // Tumble faster on the way home; face travel direction.
    _tmpQuat.setFromAxisAngle(_tmpDir.set(1, 0, 0), SPIN_RATE * 1.3 * dt);
    this.mesh.quaternion.multiply(_tmpQuat);

    this._checkHits(HIT_DAMAGE_RETURNING);
  }

  /* ------------------------------------------------------------------ */
  /* Hit detection                                                        */
  /* ------------------------------------------------------------------ */

  _checkHits(damage) {
    const enemies = this.ctx.enemies;
    if (!enemies || !enemies.getInRadius) return;
    const pos = this.mesh.position;
    const list = enemies.getInRadius(pos, HIT_RADIUS);
    if (!list || list.length === 0) return;

    // Knockback direction: along current velocity (fallback: away from hammer).
    _tmpDir.copy(this.velocity);
    if (_tmpDir.lengthSq() < 1e-8) _tmpDir.set(0, 0, 0);
    _tmpDir.normalize();

    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e || !e.alive || this.hitSet.has(e)) continue;
      this.hitSet.add(e);

      _tmpB.copy(e.position).sub(pos);
      _tmpB.y = 0;
      if (_tmpB.lengthSq() > 1e-8) {
        // Blend velocity direction with radial direction for a natural shove.
        _tmpB.normalize();
        _tmpDir.addScaledVector(_tmpB, 0.5).normalize();
      }

      e.takeDamage(damage, {
        knockback: _tmpDir.clone().multiplyScalar(HIT_KNOCKBACK),
        stun: HIT_STUN,
        source: 'hammer'
      });

      if (this.ctx.player && this.ctx.player.registerHit) {
        this.ctx.player.registerHit(damage);
      }
      if (this.ctx.effects) {
        _tmpA.copy(e.position);
        _tmpA.y += e.height * 0.6;
        this.ctx.effects.sparks(_tmpA, 0x9fd8ff, 18, 8);
      }
      if (this.ctx.audio) this.ctx.audio.play('hit', { position: e.position });

      // SPEC4: each hit arcs a small lightning bolt to the nearest OTHER
      // enemy within 6 m for 25 damage.
      this._arcToNearest(e);
    }
  }

  /**
   * Chain arc from a struck enemy to the nearest other enemy within ARC_RANGE
   * (25 damage). The struck enemy is never re-arc'd-to this frame.
   */
  _arcToNearest(struck) {
    const enemies = this.ctx.enemies;
    if (!enemies || !enemies.getInRadius) return;

    let target = null;
    let bestDist = Infinity;
    const near = enemies.getInRadius(struck.position, ARC_RANGE);
    for (const e of near) {
      if (!e || !e.alive || e === struck) continue;
      _tmpC.copy(e.position).sub(struck.position);
      _tmpC.y = 0;
      const d = _tmpC.length();
      if (d < bestDist) {
        bestDist = d;
        target = e;
      }
    }
    if (!target) return;

    // Arc endpoints: chest heights of both enemies.
    _tmpA.copy(struck.position);
    _tmpA.y += struck.height * 0.6;
    _tmpB.copy(target.position);
    _tmpB.y += target.height * 0.6;
    if (this.ctx.effects) {
      this.ctx.effects.lightningBolt(_tmpA, _tmpB, {
        color: 0x9fd8ff, width: 0.1, duration: 0.22, branches: 2
      });
      this.ctx.effects.sparks(_tmpB, 0x9fd8ff, 10, 6);
    }
    target.takeDamage(ARC_DAMAGE, { stun: ARC_STUN, source: 'hammer' });
    if (this.ctx.player && this.ctx.player.registerHit) {
      this.ctx.player.registerHit(ARC_DAMAGE);
    }
    if (this.ctx.audio) {
      this.ctx.audio.play('lightning', { position: target.position, volume: 0.4 });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Trail: smooth fading ribbon of recent head positions                */
  /* ------------------------------------------------------------------ */

  /** World position of the hammer head (local y = headLocalY in mesh space). */
  _headWorldPos(out) {
    out.copy(_headLocal);
    this.mesh.updateWorldMatrix(true, false);
    return this.mesh.localToWorld(out);
  }

  _emitTrailPoint() {
    this._headWorldPos(_tmpA);
    this.trailPoints.push({ pos: _tmpA.clone(), age: 0 });
    while (this.trailPoints.length > TRAIL_POINTS) this.trailPoints.shift();
  }

  _fadeTrail(dt) {
    const pts = this.trailPoints;
    // Age out and drop dead points.
    for (let i = pts.length - 1; i >= 0; i--) {
      pts[i].age += dt;
      if (pts[i].age >= TRAIL_LIFE) pts.splice(i, 1);
    }

    const n = pts.length;
    if (n < 2) {
      this.trailMesh.visible = false;
      this.trailMesh.geometry.setDrawRange(0, 0);
      return;
    }

    const geo = this.trailMesh.geometry;
    const posAttr = geo.attributes.position;
    const alphaAttr = geo.attributes.aAlpha;
    const posArr = posAttr.array;
    const alphaArr = alphaAttr.array;

    // Camera direction for view-aligned ribbon width.
    _viewVec.copy(this.ctx.camera.position).sub(pts[n - 1].pos);
    if (_viewVec.lengthSq() < 1e-8) _viewVec.set(0, 0, 1);
    _viewVec.normalize();

    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const t = i / (n - 1); // 0 = oldest tail, 1 = head
      // Width tapers 0 at the tail to TRAIL_WIDTH at the head.
      const w = TRAIL_WIDTH * t;
      // Side direction: perpendicular to the trail tangent, facing the camera.
      const prev = pts[Math.max(0, i - 1)].pos;
      const next = pts[Math.min(n - 1, i + 1)].pos;
      _tmpB.copy(next).sub(prev);
      _sideVec.crossVectors(_tmpB, _viewVec);
      if (_sideVec.lengthSq() < 1e-10) _sideVec.set(1, 0, 0);
      _sideVec.normalize().multiplyScalar(w * 0.5);

      const a = i * 2, b = i * 2 + 1;
      posArr[a * 3] = p.pos.x - _sideVec.x;
      posArr[a * 3 + 1] = p.pos.y - _sideVec.y;
      posArr[a * 3 + 2] = p.pos.z - _sideVec.z;
      posArr[b * 3] = p.pos.x + _sideVec.x;
      posArr[b * 3 + 1] = p.pos.y + _sideVec.y;
      posArr[b * 3 + 2] = p.pos.z + _sideVec.z;

      // Fade by age AND by position along the ribbon.
      const ageFade = Math.max(0, 1 - p.age / TRAIL_LIFE);
      const alpha = ageFade * t * 0.9;
      alphaArr[a] = alpha;
      alphaArr[b] = alpha;
    }

    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    geo.setDrawRange(0, (n - 1) * 6);
    this.trailMesh.visible = true;
  }

  _hideAirVisuals() {
    this.trailPoints.length = 0;
    this.trailMesh.visible = false;
    this.trailMesh.geometry.setDrawRange(0, 0);
    this.arcMesh.visible = false;
    this.light.visible = false;
    this.light.intensity = 0;
  }

  /* ------------------------------------------------------------------ */
  /* Electric crackle arcs around the head                               */
  /* ------------------------------------------------------------------ */

  _updateArcs(dt) {
    this.arcTimer -= dt;
    if (this.arcTimer <= 0) {
      this.arcTimer = ARC_INTERVAL;
      this._regenerateArcs();
    }
    this.arcMesh.visible = true;
    // Flicker opacity slightly each frame for a live crackle feel.
    this.arcMesh.material.opacity = 0.55 + Math.random() * 0.45;
  }

  _regenerateArcs() {
    this._headWorldPos(_tmpA); // head center (world)
    const posArr = this.arcMesh.geometry.attributes.position.array;

    // Two perpendicular basis vectors around the travel/head axis.
    _tmpDir.copy(this.velocity);
    if (_tmpDir.lengthSq() < 1e-8) _tmpDir.copy(_upVec);
    _tmpDir.normalize();
    _tmpB.set(0, 1, 0);
    if (Math.abs(_tmpDir.dot(_tmpB)) > 0.9) _tmpB.set(1, 0, 0);
    _tmpB.crossVectors(_tmpDir, _tmpB).normalize(); // basis u
    _tmpC.crossVectors(_tmpDir, _tmpB).normalize(); // basis v

    let w = 0;
    for (let a = 0; a < ARC_COUNT; a++) {
      // Random start angle around the head axis.
      const startAngle = Math.random() * Math.PI * 2;
      const sweep = 0.9 + Math.random() * 1.4; // radians of arc coverage
      const radius = ARC_RADIUS * (0.75 + Math.random() * 0.5);

      // Jagged polyline points around the head.
      let px = 0, py = 0, pz = 0;
      for (let s = 0; s <= ARC_SEGMENTS; s++) {
        const t = s / ARC_SEGMENTS;
        const angle = startAngle + sweep * t;
        const jitter = 1 + (Math.random() - 0.5) * 0.5;
        const r = radius * jitter;
        const along = (t - 0.5) * radius * 1.2 + (Math.random() - 0.5) * 0.05;
        const cx = Math.cos(angle) * r;
        const cy = Math.sin(angle) * r;
        const wx = _tmpA.x + _tmpB.x * cx + _tmpC.x * cy + _tmpDir.x * along;
        const wy = _tmpA.y + _tmpB.y * cx + _tmpC.y * cy + _tmpDir.y * along;
        const wz = _tmpA.z + _tmpB.z * cx + _tmpC.z * cy + _tmpDir.z * along;
        if (s > 0) {
          posArr[w++] = px; posArr[w++] = py; posArr[w++] = pz;
          posArr[w++] = wx; posArr[w++] = wy; posArr[w++] = wz;
        }
        px = wx; py = wy; pz = wz;
      }
    }
    // Zero out any unused tail (ARC_COUNT fixed => fully written, but be safe).
    for (; w < posArr.length; w++) posArr[w] = 0;
    this.arcMesh.geometry.attributes.position.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ */
  /* Riding PointLight                                                   */
  /* ------------------------------------------------------------------ */

  _updateLight() {
    this._headWorldPos(_tmpA);
    this.light.position.copy(_tmpA);
    this.light.visible = true;
    // Subtle flicker around the spec intensity.
    this.light.intensity = LIGHT_INTENSITY * (0.85 + Math.random() * 0.3);
  }

  /* ------------------------------------------------------------------ */
  /* Ambient effects while airborne                                       */
  /* ------------------------------------------------------------------ */

  _ambientSparks(dt) {
    this.sparkTimer -= dt;
    if (this.sparkTimer <= 0) {
      this.sparkTimer = SPARK_INTERVAL;
      if (this.ctx.effects) {
        this._headWorldPos(_tmpA);
        this.ctx.effects.sparks(_tmpA, 0x9fd8ff, 2, 3);
      }
    }
  }

  _spinSound(dt) {
    this.spinSoundTimer -= dt;
    if (this.spinSoundTimer <= 0) {
      this.spinSoundTimer = SPIN_SOUND_INTERVAL;
      if (this.ctx.audio) {
        this.ctx.audio.play('hammerSpin', { position: this.mesh.position });
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Rune glow                                                            */
  /* ------------------------------------------------------------------ */

  /** Airborne: emissiveIntensity 6 with a subtle flicker. */
  _updateRuneGlowFlying(dt) {
    const runeMat = this.mesh.userData.runeMaterial;
    if (!runeMat) return;
    this.glowFlicker += dt * 18;
    const flicker = 0.9 + 0.1 * Math.sin(this.glowFlicker) * Math.sin(this.glowFlicker * 2.7);
    runeMat.emissiveIntensity = RUNE_GLOW_FLYING * flicker;
  }

  /** Held: 0.5 + 5.5 * (thunder / maxThunder) with a subtle flicker. */
  _updateRuneGlowHeld(dt) {
    const runeMat = this.mesh.userData.runeMaterial;
    if (!runeMat) return;
    const player = this.ctx.player;
    let frac = 0;
    if (player && typeof player.thunder === 'number' &&
        typeof player.maxThunder === 'number' && player.maxThunder > 0) {
      frac = Math.max(0, Math.min(1, player.thunder / player.maxThunder));
    }
    this.glowFlicker += dt * 6;
    const flicker = 1 + 0.06 * Math.sin(this.glowFlicker * 3.1) * (0.3 + frac);
    runeMat.emissiveIntensity =
      (RUNE_GLOW_HELD_BASE + RUNE_GLOW_HELD_RANGE * frac) * flicker;
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                              */
  /* ------------------------------------------------------------------ */

  _beginReturn() {
    this.state = 'returning';
    this.returnSpeed = RETURN_SPEED_MIN;
    this.curveSign = Math.random() < 0.5 ? -1 : 1;
    this.flightTime = 0;
    this.flightDistance = 0;
    this.returnTime = 0;
    // SPEC4: the hammer pierces — hitSet is NOT cleared here, so each enemy
    // is hit at most once per throw (flight + return leg combined).
  }

  /** Point the hammer so its head leads along the velocity (handle behind). */
  _orientToVelocity() {
    if (this.velocity.lengthSq() < 1e-8) return;
    _tmpA.copy(this.velocity).normalize();
    // Mesh +Y should point along travel; build a quaternion from +Y to dir.
    _tmpQuat.setFromUnitVectors(_upVec, _tmpA);
    this.mesh.quaternion.copy(_tmpQuat);
  }
}

/* ---------------------------------------------------------------------------
 * Reparent an Object3D to a new parent while preserving its world transform.
 * (THREE has no built-in attach for arbitrary scenes in all versions; this
 * keeps the module self-contained and explicit.)
 * -------------------------------------------------------------------------*/
function detachToScene(object3D, scene) {
  object3D.updateWorldMatrix(true, false);
  _tmpA.setFromMatrixPosition(object3D.matrixWorld);
  _tmpQuat.setFromRotationMatrix(object3D.matrixWorld);
  _tmpB.setFromMatrixScale(object3D.matrixWorld);
  if (object3D.parent) object3D.parent.remove(object3D);
  scene.add(object3D);
  object3D.position.copy(_tmpA);
  object3D.quaternion.copy(_tmpQuat);
  object3D.scale.copy(_tmpB);
}