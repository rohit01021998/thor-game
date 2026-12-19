import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Shared procedural textures (built once, reused by every pickup instance).
// ---------------------------------------------------------------------------

let _runeSpriteTex = null;
function getRuneSpriteTexture() {
  if (_runeSpriteTex) return _runeSpriteTex;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const c = canvas.getContext('2d');
  c.clearRect(0, 0, 128, 128);
  // Glowing rune "ᛉ" (Algiz — protection / power) drawn with strokes.
  c.strokeStyle = 'rgba(210, 245, 255, 0.95)';
  c.lineWidth = 10;
  c.lineCap = 'round';
  c.shadowColor = 'rgba(120, 220, 255, 1)';
  c.shadowBlur = 18;
  c.beginPath();
  c.moveTo(64, 110);
  c.lineTo(64, 26);
  c.moveTo(64, 62);
  c.lineTo(34, 26);
  c.moveTo(64, 62);
  c.lineTo(94, 26);
  c.stroke();
  _runeSpriteTex = new THREE.CanvasTexture(canvas);
  _runeSpriteTex.colorSpace = THREE.SRGBColorSpace;
  return _runeSpriteTex;
}

let _hornStripeTex = null;
function getHornStripeTexture() {
  if (_hornStripeTex) return _hornStripeTex;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const c = canvas.getContext('2d');
  // Warm ivory horn with subtle darker growth bands.
  const grad = c.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, '#e8d9b8');
  grad.addColorStop(0.5, '#d9c49a');
  grad.addColorStop(1, '#b89a6a');
  c.fillStyle = grad;
  c.fillRect(0, 0, 64, 128);
  c.strokeStyle = 'rgba(120, 90, 50, 0.35)';
  c.lineWidth = 3;
  for (let i = 0; i < 7; i++) {
    const y = 12 + i * 17 + (i % 2) * 4;
    c.beginPath();
    c.moveTo(0, y);
    c.quadraticCurveTo(32, y + 6, 64, y - 2);
    c.stroke();
  }
  _hornStripeTex = new THREE.CanvasTexture(canvas);
  _hornStripeTex.colorSpace = THREE.SRGBColorSpace;
  _hornStripeTex.wrapS = THREE.RepeatWrapping;
  _hornStripeTex.wrapT = THREE.RepeatWrapping;
  return _hornStripeTex;
}

// ---------------------------------------------------------------------------
// Procedural pickup meshes.
// ---------------------------------------------------------------------------

// Mead drinking horn: curved tapering horn built from stacked cone segments
// along a gentle arc, gold rim band, honey-colored liquid surface on top,
// warm glow sprite underneath. Origin at the horn's center (floats/bobs there).
function createMeadHornMesh() {
  const group = new THREE.Group();

  const hornMat = new THREE.MeshStandardMaterial({
    map: getHornStripeTexture(),
    color: 0xd8c090,
    roughness: 0.55,
    metalness: 0.05,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xd4a945,
    roughness: 0.25,
    metalness: 0.9,
    emissive: 0x6a4a10,
    emissiveIntensity: 0.35,
  });
  const meadMat = new THREE.MeshStandardMaterial({
    color: 0xe8a820,
    roughness: 0.15,
    metalness: 0.1,
    emissive: 0xc07800,
    emissiveIntensity: 0.55,
  });

  // Build the horn as a chain of short tapered cylinders following an arc.
  const segments = 9;
  const segLen = 0.11;
  const curve = 0.16; // radians of bend per segment
  let px = 0, py = -0.42, angle = 0; // start at the tip, curving upward
  for (let i = 0; i < segments; i++) {
    const t = i / (segments - 1);
    const rBottom = 0.115 * (1 - t * 0.85) + 0.012;
    const rTop = 0.115 * (1 - (t + 1 / (segments - 1)) * 0.85) + 0.012;
    const seg = new THREE.Mesh(
      new THREE.CylinderGeometry(Math.max(rTop, 0.012), Math.max(rBottom, 0.014), segLen, 10),
      hornMat
    );
    angle += curve;
    // Position each segment along the arc, then orient along its direction.
    px += Math.sin(angle) * segLen * 0.5;
    py += Math.cos(angle) * segLen * 0.5;
    seg.position.set(px, py, 0);
    seg.rotation.z = -angle;
    seg.castShadow = true;
    group.add(seg);
    px += Math.sin(angle) * segLen * 0.5;
    py += Math.cos(angle) * segLen * 0.5;
  }

  // Gold rim band at the wide (top) end.
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.028, 8, 18), goldMat);
  rim.position.set(px, py, 0);
  rim.rotation.x = Math.PI / 2;
  rim.rotation.y = -angle;
  rim.rotateX(Math.PI / 2);
  rim.castShadow = true;
  group.add(rim);

  // Decorative gold band around the middle of the horn.
  const midIdx = Math.floor(segments / 2);
  const midT = midIdx / (segments - 1);
  const band = new THREE.Mesh(
    new THREE.TorusGeometry(0.115 * (1 - midT * 0.85) + 0.02, 0.018, 8, 16),
    goldMat
  );
  band.position.set(px * 0.55, py * 0.55, 0);
  band.rotation.x = Math.PI / 2;
  band.rotation.z = -angle * 0.5;
  group.add(band);

  // Honey mead surface visible at the opening (slightly inset disc).
  const liquid = new THREE.Mesh(new THREE.CircleGeometry(0.105, 14), meadMat);
  liquid.position.set(px, py - 0.02, 0);
  liquid.rotation.x = -Math.PI / 2;
  liquid.rotation.z = -angle;
  group.add(liquid);

  // Warm glow sprite (additive) so the horn reads clearly in the dark storm.
  const glowMat = new THREE.SpriteMaterial({
    color: 0xffc860,
    transparent: true,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Sprite(glowMat);
  glow.scale.set(1.6, 1.6, 1);
  glow.position.y = 0.1;
  glow.name = 'glow';
  group.add(glow);

  group.userData.glow = glow;
  return group;
}

// Rune shard: glowing blue octahedron crystal with an inner rune sprite,
// small orbiting fragment chips, cyan glow sprite. Origin at shard center.
function createRuneShardMesh() {
  const group = new THREE.Group();

  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0x2288cc,
    roughness: 0.1,
    metalness: 0.3,
    emissive: 0x1166ff,
    emissiveIntensity: 0.9,
    transparent: true,
    opacity: 0.92,
  });
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xbfeaff,
    transparent: true,
    opacity: 0.85,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  // Main shard: stretched octahedron.
  const shard = new THREE.Mesh(new THREE.OctahedronGeometry(0.28, 0), crystalMat);
  shard.scale.set(0.75, 1.5, 0.75);
  shard.castShadow = true;
  shard.name = 'shard';
  group.add(shard);

  // Bright inner core.
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), coreMat);
  core.scale.set(0.7, 1.6, 0.7);
  group.add(core);

  // Inner rune sprite (canvas-drawn ᛉ glyph).
  const runeMat = new THREE.SpriteMaterial({
    map: getRuneSpriteTexture(),
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const rune = new THREE.Sprite(runeMat);
  rune.scale.set(0.55, 0.55, 1);
  rune.name = 'rune';
  group.add(rune);

  // Small orbiting chip fragments.
  const chipMat = new THREE.MeshStandardMaterial({
    color: 0x66bbff,
    roughness: 0.2,
    metalness: 0.4,
    emissive: 0x2266dd,
    emissiveIntensity: 0.7,
  });
  const chips = new THREE.Group();
  chips.name = 'chips';
  for (let i = 0; i < 3; i++) {
    const chip = new THREE.Mesh(new THREE.OctahedronGeometry(0.06, 0), chipMat);
    const a = (i / 3) * Math.PI * 2;
    chip.position.set(Math.cos(a) * 0.42, Math.sin(a * 2) * 0.12, Math.sin(a) * 0.42);
    chip.rotation.set(a, a * 1.3, 0);
    chips.add(chip);
  }
  group.add(chips);

  // Cyan glow sprite.
  const glowMat = new THREE.SpriteMaterial({
    color: 0x55ccff,
    transparent: true,
    opacity: 0.6,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Sprite(glowMat);
  glow.scale.set(1.8, 1.8, 1);
  glow.name = 'glow';
  group.add(glow);

  group.userData.glow = glow;
  group.userData.chips = chips;
  group.userData.shard = shard;
  return group;
}

// ---------------------------------------------------------------------------
// PickupManager
// ---------------------------------------------------------------------------

const PICKUP_LIFETIME = 25;      // seconds before despawn
const PICKUP_BLINK_TIME = 4;     // blink during the last N seconds
const MAGNET_RADIUS = 4.5;       // pulled toward player within this
const COLLECT_RADIUS = 1.3;      // collected within this
const POPUP_HEIGHT = 1.6;        // arc height of the initial pop-up
const POPUP_DURATION = 0.55;     // seconds of the pop-up arc

export class PickupManager {
  constructor(ctx) {
    this.ctx = ctx;
    /**
     * Public array of active pickups, each { type, position (Vector3), mesh }.
     * The HUD minimap reads ctx.pickups.list to draw gold/cyan dots.
     */
    this.list = [];
    // Reused temporaries to avoid per-frame allocations.
    this._tmpA = new THREE.Vector3();
    this._tmpB = new THREE.Vector3();
  }

  /**
   * Spawn a pickup.
   * @param {'mead'|'rune'} type
   * @param {THREE.Vector3} position  world position (usually the dead enemy's spot)
   */
  spawn(type, position) {
    const mesh = type === 'mead' ? createMeadHornMesh() : createRuneShardMesh();
    const groundY = this.ctx.world.getHeight(position.x, position.z);
    const baseY = Math.max(groundY, position.y) + 0.55; // hover height above ground
    mesh.position.set(position.x, baseY - POPUP_HEIGHT, position.z);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    this.ctx.scene.add(mesh);

    const pickup = {
      type,
      position: mesh.position, // Vector3 reference — mesh moves with it
      mesh,
      baseY,
      age: 0,
      phase: Math.random() * Math.PI * 2, // desynchronize bobbing/spin
      popped: false,
      collected: false,
    };
    this.list.push(pickup);

    // Small spawn flourish: a few sparks at the drop point.
    this._tmpA.set(position.x, baseY - POPUP_HEIGHT + 0.2, position.z);
    this.ctx.effects.sparks(
      this._tmpA,
      type === 'mead' ? 0xffc860 : 0x66ccff,
      10,
      4
    );
    return pickup;
  }

  update(dt) {
    const ctx = this.ctx;
    const player = ctx.player;
    const playerPos = player ? player.position : null;

    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      p.age += dt;
      const mesh = p.mesh;
      const t = ctx.time;

      // --- Phase 1: pop up from the enemy position in a small arc ---
      if (!p.popped) {
        const k = Math.min(p.age / POPUP_DURATION, 1);
        // Ease-out rise with a slight overshoot settle.
        const rise = 1 - (1 - k) * (1 - k);
        mesh.position.y = p.baseY - POPUP_HEIGHT + POPUP_HEIGHT * rise;
        mesh.rotation.y += dt * 9; // fast spin during the pop
        if (k >= 1) p.popped = true;
        continue;
      }

      // --- Phase 2: idle bob + spin + glow pulse ---
      const bob = Math.sin(t * 2.2 + p.phase) * 0.14;
      mesh.rotation.y += dt * 1.6;

      // Magnet toward the player when close.
      let collected = false;
      if (playerPos && player.alive) {
        this._tmpA.copy(playerPos);
        this._tmpA.y += 1.0; // aim at chest height
        const dist = this._tmpA.distanceTo(mesh.position);
        if (dist < MAGNET_RADIUS) {
          // Pull strength ramps up as it gets closer.
          const pull = (1 - dist / MAGNET_RADIUS) * 14 * dt;
          this._tmpB.copy(this._tmpA).sub(mesh.position).normalize();
          mesh.position.addScaledVector(this._tmpB, Math.min(pull, dist));
        }
        if (dist < COLLECT_RADIUS) collected = true;
      }

      if (!collected) {
        mesh.position.y = p.baseY + bob;
      }

      // Glow pulse (and chip orbit for rune shards).
      const glow = mesh.userData.glow;
      if (glow) {
        const pulse = 0.45 + 0.25 * Math.sin(t * 3.5 + p.phase);
        glow.material.opacity = pulse;
        const s = 1.5 + 0.35 * Math.sin(t * 3.5 + p.phase);
        glow.scale.set(s, s, 1);
      }
      if (p.type === 'rune') {
        const chips = mesh.userData.chips;
        if (chips) chips.rotation.y -= dt * 2.4;
        const shard = mesh.userData.shard;
        if (shard) shard.rotation.x = Math.sin(t * 1.8 + p.phase) * 0.15;
      }

      // --- Blink during the last PICKUP_BLINK_TIME seconds ---
      const remaining = PICKUP_LIFETIME - p.age;
      if (remaining < PICKUP_BLINK_TIME) {
        const blinkOn = Math.sin(p.age * (6 + (PICKUP_BLINK_TIME - remaining))) > -0.2;
        mesh.visible = blinkOn;
      } else {
        mesh.visible = true;
      }

      if (collected) {
        this._collect(p);
        this.list.splice(i, 1);
      } else if (remaining <= 0) {
        // Expired: fade-out puff then remove.
        this._tmpA.copy(mesh.position);
        ctx.effects.sparks(this._tmpA, p.type === 'mead' ? 0xffc860 : 0x66ccff, 8, 3);
        this._disposePickup(p);
        this.list.splice(i, 1);
      }
    }
  }

  _collect(p) {
    const ctx = this.ctx;
    const pos = p.mesh.position;

    if (p.type === 'mead') {
      const amount = 25;
      if (ctx.player) ctx.player.heal(amount);
      ctx.audio.play('heal', { position: pos });
      ctx.effects.sparks(pos, 0xffc860, 18, 6);
      ctx.effects.damageNumber(pos, amount, { heal: true, color: '#ffd870' });
    } else {
      const amount = 20;
      if (ctx.player) ctx.player.addThunder(amount);
      ctx.audio.play('pickup', { position: pos });
      ctx.effects.sparks(pos, 0x66ccff, 18, 6);
      ctx.effects.damageNumber(pos, amount, { heal: true, color: '#7fd8ff' });
    }

    this._disposePickup(p);
  }

  _disposePickup(p) {
    const mesh = p.mesh;
    this.ctx.scene.remove(mesh);
    mesh.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        // Materials may be shared per-type via textures; only dispose the
        // material itself (textures are cached module-level and reused).
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) m.dispose();
      }
    });
  }

  clear() {
    for (const p of this.list) this._disposePickup(p);
    this.list.length = 0;
  }
}