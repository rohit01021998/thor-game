import * as THREE from 'three';
import { Q } from '../core/quality.js';

// ---------------------------------------------------------------------------
// THUNDERBORN — js/fx/effects.js
// Pooled particle systems (THREE.Points + ShaderMaterial), instanced solid
// chunks, spectacular HDR lightning (branching, jagged, flickering re-strikes
// with brightness pulses, white-hot core + blue-violet glow, ground impact
// flash, scene lighting, bloom pulses), shockwaves, impact rings, DOM damage
// numbers, screen flash, camera shake, rain, ground decals.
//
// SPEC2: all additive "energy" materials are toneMapped:false and their
// colors are pushed above 1.0 so the UnrealBloomPass (threshold ~0.82)
// picks them up and they glow.
// ---------------------------------------------------------------------------

// HDR multipliers for energy colors (bloom food).
const HDR_CORE = 4.5;   // lightning core: white * 6
const HDR_GLOW = 2.0;   // lightning glow: color * 3
const HDR_SPARK = 3.0;  // sparks * 3
const HDR_RING = 2.5;   // shockwave / impact ring * 2.5
const HDR_EMBER = 2.0;  // embers * 2

// Lightning ribbon geometry constants (visual rework contract).
const BOLT_CORE_WIDTH = 0.07;    // core ribbon world width (m)
const BOLT_GLOW_WIDTH = 0.45;    // glow ribbon world width (m)
const BOLT_BRANCH_SCALE = 0.5;   // branches are half as wide (and dimmer)
const BOLT_MAX_HALF_WIDTH = 0.006; // per-vertex half-width <= distToCamera * this
const BOLT_GLOW_OPACITY = 0.55;  // glow ribbon base opacity

const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpV3 = new THREE.Vector3();
const _tmpV4 = new THREE.Vector3();
const _tmpColor = new THREE.Color();
const _tmpMat4 = new THREE.Matrix4();
const _tmpQuat = new THREE.Quaternion();
const _tmpEuler = new THREE.Euler();

// ---------------------------------------------------------------------------
// Soft round sprite shader for pooled THREE.Points particles.
// Per-particle attributes: color (vec3), size (float), alpha (float).
// ---------------------------------------------------------------------------
const PARTICLE_VERT = /* glsl */ `
  attribute float size;
  attribute float alpha;
  attribute vec3 pcolor;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = pcolor;
    vAlpha = alpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = size * (300.0 / max(1.0, -mv.z));
    gl_Position = projectionMatrix * mv;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv) * 2.0;
    float soft = smoothstep(1.0, 0.15, d);
    if (soft * vAlpha < 0.004) discard;
    gl_FragColor = vec4(vColor, soft * vAlpha);
  }
`;

class ParticlePool {
  constructor(scene, capacity, blending) {
    this.capacity = capacity;
    this.count = 0; // active particles are packed into [0, count)
    this.positions = new Float32Array(capacity * 3);
    this.velocities = new Float32Array(capacity * 3);
    this.colors = new Float32Array(capacity * 3);
    this.sizes = new Float32Array(capacity);
    this.alphas = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.gravity = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    this.baseSize = new Float32Array(capacity);
    this.bounce = new Uint8Array(capacity);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('pcolor', new THREE.BufferAttribute(this.colors, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(this.sizes, 1));
    geo.setAttribute('alpha', new THREE.BufferAttribute(this.alphas, 1));
    geo.setDrawRange(0, 0);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    const mat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: blending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.geometry = geo;
    this.material = mat;
    scene.add(this.points);
  }

  spawn(x, y, z, vx, vy, vz, r, g, b, size, life, gravity, drag, bounce) {
    let i;
    if (this.count < this.capacity) {
      i = this.count++;
    } else {
      // recycle the oldest-ish slot (round robin over the tail)
      i = (Math.random() * this.capacity) | 0;
    }
    const i3 = i * 3;
    this.positions[i3] = x; this.positions[i3 + 1] = y; this.positions[i3 + 2] = z;
    this.velocities[i3] = vx; this.velocities[i3 + 1] = vy; this.velocities[i3 + 2] = vz;
    this.colors[i3] = r; this.colors[i3 + 1] = g; this.colors[i3 + 2] = b;
    this.sizes[i] = size;
    this.baseSize[i] = size;
    this.alphas[i] = 1;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.gravity[i] = gravity;
    this.drag[i] = drag;
    this.bounce[i] = bounce ? 1 : 0;
  }

  _removeAt(i) {
    const last = --this.count;
    if (i !== last) {
      const i3 = i * 3, l3 = last * 3;
      this.positions[i3] = this.positions[l3];
      this.positions[i3 + 1] = this.positions[l3 + 1];
      this.positions[i3 + 2] = this.positions[l3 + 2];
      this.velocities[i3] = this.velocities[l3];
      this.velocities[i3 + 1] = this.velocities[l3 + 1];
      this.velocities[i3 + 2] = this.velocities[l3 + 2];
      this.colors[i3] = this.colors[l3];
      this.colors[i3 + 1] = this.colors[l3 + 1];
      this.colors[i3 + 2] = this.colors[l3 + 2];
      this.sizes[i] = this.sizes[last];
      this.alphas[i] = this.alphas[last];
      this.life[i] = this.life[last];
      this.maxLife[i] = this.maxLife[last];
      this.gravity[i] = this.gravity[last];
      this.drag[i] = this.drag[last];
      this.bounce[i] = this.bounce[last];
      this.baseSize[i] = this.baseSize[last];
    }
  }

  update(dt, groundFn) {
    for (let i = this.count - 1; i >= 0; i--) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this._removeAt(i); continue; }
      const i3 = i * 3;
      const dragF = Math.max(0, 1 - this.drag[i] * dt);
      this.velocities[i3] *= dragF;
      this.velocities[i3 + 1] = this.velocities[i3 + 1] * dragF - this.gravity[i] * dt;
      this.velocities[i3 + 2] *= dragF;
      this.positions[i3] += this.velocities[i3] * dt;
      this.positions[i3 + 1] += this.velocities[i3 + 1] * dt;
      this.positions[i3 + 2] += this.velocities[i3 + 2] * dt;
      if (this.bounce[i] && groundFn) {
        const gy = groundFn(this.positions[i3], this.positions[i3 + 2]);
        if (this.positions[i3 + 1] < gy + 0.03) {
          this.positions[i3 + 1] = gy + 0.03;
          this.velocities[i3 + 1] *= -0.35;
          this.velocities[i3] *= 0.7;
          this.velocities[i3 + 2] *= 0.7;
        }
      }
      const t = this.life[i] / this.maxLife[i];
      this.alphas[i] = t * t;
      this.sizes[i] = this.baseSize[i] * (0.4 + 0.6 * t);
    }
    this.geometry.setDrawRange(0, this.count);
    if (this.count > 0) {
      this.geometry.attributes.position.needsUpdate = true;
      this.geometry.attributes.pcolor.needsUpdate = true;
      this.geometry.attributes.size.needsUpdate = true;
      this.geometry.attributes.alpha.needsUpdate = true;
    }
  }

  clear() {
    this.count = 0;
    this.geometry.setDrawRange(0, 0);
  }

  dispose() {
    this.points.parent && this.points.parent.remove(this.points);
    this.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// Instanced solid chunk pool (ice shards, rock debris, dust puffs).
// ---------------------------------------------------------------------------
class ChunkPool {
  constructor(scene, capacity, geometry, material) {
    this.capacity = capacity;
    this.count = 0;
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    // instanceColor buffer
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(
      new Float32Array(capacity * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.mesh);

    this.px = new Float32Array(capacity); this.py = new Float32Array(capacity); this.pz = new Float32Array(capacity);
    this.vx = new Float32Array(capacity); this.vy = new Float32Array(capacity); this.vz = new Float32Array(capacity);
    this.rx = new Float32Array(capacity); this.ry = new Float32Array(capacity); this.rz = new Float32Array(capacity);
    this.rvx = new Float32Array(capacity); this.rvy = new Float32Array(capacity); this.rvz = new Float32Array(capacity);
    this.scale = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.gravity = new Float32Array(capacity);
    this.grow = new Float32Array(capacity); // dust puffs grow, shards don't
    this.cr = new Float32Array(capacity); this.cg = new Float32Array(capacity); this.cb = new Float32Array(capacity);
  }

  spawn(x, y, z, vx, vy, vz, r, g, b, scale, life, gravity, grow, rotSpeed) {
    let i;
    if (this.count < this.capacity) i = this.count++;
    else i = (Math.random() * this.capacity) | 0;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.rx[i] = Math.random() * Math.PI * 2;
    this.ry[i] = Math.random() * Math.PI * 2;
    this.rz[i] = Math.random() * Math.PI * 2;
    this.rvx[i] = (Math.random() - 0.5) * rotSpeed;
    this.rvy[i] = (Math.random() - 0.5) * rotSpeed;
    this.rvz[i] = (Math.random() - 0.5) * rotSpeed;
    this.scale[i] = scale;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.gravity[i] = gravity;
    this.grow[i] = grow;
    this.cr[i] = r; this.cg[i] = g; this.cb[i] = b;
  }

  _removeAt(i) {
    const last = --this.count;
    if (i !== last) {
      this.px[i] = this.px[last]; this.py[i] = this.py[last]; this.pz[i] = this.pz[last];
      this.vx[i] = this.vx[last]; this.vy[i] = this.vy[last]; this.vz[i] = this.vz[last];
      this.rx[i] = this.rx[last]; this.ry[i] = this.ry[last]; this.rz[i] = this.rz[last];
      this.rvx[i] = this.rvx[last]; this.rvy[i] = this.rvy[last]; this.rvz[i] = this.rvz[last];
      this.scale[i] = this.scale[last];
      this.life[i] = this.life[last]; this.maxLife[i] = this.maxLife[last];
      this.gravity[i] = this.gravity[last]; this.grow[i] = this.grow[last];
      this.cr[i] = this.cr[last]; this.cg[i] = this.cg[last]; this.cb[i] = this.cb[last];
    }
  }

  update(dt, groundFn) {
    const colArr = this.mesh.instanceColor.array;
    for (let i = this.count - 1; i >= 0; i--) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this._removeAt(i); continue; }
      const dragF = Math.max(0, 1 - 1.2 * dt);
      this.vx[i] *= dragF; this.vz[i] *= dragF;
      this.vy[i] = this.vy[i] * dragF - this.gravity[i] * dt;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      if (groundFn) {
        const gy = groundFn(this.px[i], this.pz[i]);
        if (this.py[i] < gy + 0.05 && this.vy[i] < 0) {
          this.py[i] = gy + 0.05;
          this.vy[i] *= -0.3;
          this.vx[i] *= 0.6; this.vz[i] *= 0.6;
          this.rvx[i] *= 0.5; this.rvy[i] *= 0.5; this.rvz[i] *= 0.5;
        }
      }
      this.rx[i] += this.rvx[i] * dt;
      this.ry[i] += this.rvy[i] * dt;
      this.rz[i] += this.rvz[i] * dt;
      const t = this.life[i] / this.maxLife[i];
      let s = this.scale[i];
      if (this.grow[i] !== 0) s = this.scale[i] * (1 + this.grow[i] * (1 - t));
      _tmpEuler.set(this.rx[i], this.ry[i], this.rz[i]);
      _tmpQuat.setFromEuler(_tmpEuler);
      _tmpV1.set(s, s, s);
      _tmpV2.set(this.px[i], this.py[i], this.pz[i]);
      _tmpMat4.compose(_tmpV2, _tmpQuat, _tmpV1);
      this.mesh.setMatrixAt(i, _tmpMat4);
      const fade = Math.min(1, t * 2.5);
      colArr[i * 3] = this.cr[i] * fade;
      colArr[i * 3 + 1] = this.cg[i] * fade;
      colArr[i * 3 + 2] = this.cb[i] * fade;
    }
    this.mesh.count = this.count;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  clear() {
    this.count = 0;
    this.mesh.count = 0;
  }

  dispose() {
    this.mesh.parent && this.mesh.parent.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// One lightning bolt: realistic forked lightning. The main channel is built
// with recursive midpoint displacement (7 levels, amplitude 0.18 x segment
// length at each level, halving, displaced perpendicular to the bolt in BOTH
// perpendicular axes so the path zig-zags in 3D). 2-4 branches fork off
// random points on the upper 70% of the main path, angled 25-50 degrees away,
// 20-45% of the remaining length, thinner and dimmer, with their own
// sub-forks. The whole path re-jitters 2-3 times over the bolt's life
// (flicker) with the core brightness strobing on/off/on.
//
// Rendering: camera-facing ribbon strips. Core ribbon world width 0.07
// (branches 0.035), crisp white-blue; glow ribbon 0.45 (branches 0.22) with a
// soft gaussian falloff across its width (alpha = exp(-6*u*u), u in -1..1),
// additive, opacity 0.55. Every ribbon vertex half-width is clamped to
// distanceToCamera * 0.006 so bolts near the camera can never fill the
// screen. Both materials: toneMapped false, fog false, depthWrite false.
// ---------------------------------------------------------------------------
class LightningBolt {
  constructor(scene) {
    this.active = false;
    this.age = 0;
    this.duration = 0.35;
    this.width = 0.15;
    this.rejitterTimer = 0;
    this.rejittersLeft = 0;
    this.strobeOn = true;
    this.from = new THREE.Vector3();
    this.to = new THREE.Vector3();
    this.color = new THREE.Color(0xbfe6ff);
    this.branchCount = 3;
    this.segments = []; // array of { pts: Vector3[], branch: bool }

    const maxVerts = 8192;
    this.coreGeo = new THREE.BufferGeometry();
    this.glowGeo = new THREE.BufferGeometry();
    this.corePos = new Float32Array(maxVerts * 3);
    this.glowPos = new Float32Array(maxVerts * 3);
    this.coreAlpha = new Float32Array(maxVerts);
    this.glowAlpha = new Float32Array(maxVerts);
    this.glowU = new Float32Array(maxVerts); // -1..1 across the glow strip
    this.coreGeo.setAttribute('position', new THREE.BufferAttribute(this.corePos, 3));
    this.coreGeo.setAttribute('alpha', new THREE.BufferAttribute(this.coreAlpha, 1));
    this.glowGeo.setAttribute('position', new THREE.BufferAttribute(this.glowPos, 3));
    this.glowGeo.setAttribute('alpha', new THREE.BufferAttribute(this.glowAlpha, 1));
    this.glowGeo.setAttribute('u', new THREE.BufferAttribute(this.glowU, 1));
    this.coreGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.glowGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    const ribbonVert = /* glsl */ `
      attribute float alpha;
      varying float vAlpha;
      void main() {
        vAlpha = alpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `;
    const ribbonFrag = /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4(uColor * uOpacity, vAlpha * uOpacity);
      }
    `;
    // Glow ribbon: gaussian falloff across the strip width (u in -1..1).
    const glowVert = /* glsl */ `
      attribute float alpha;
      attribute float u;
      varying float vAlpha;
      varying float vU;
      void main() {
        vAlpha = alpha;
        vU = u;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `;
    const glowFrag = /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlpha;
      varying float vU;
      void main() {
        float g = exp(-6.0 * vU * vU);
        float a = vAlpha * g * uOpacity;
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor * uOpacity, a);
      }
    `;
    // Crisp white-blue core, HDR-bright so it blooms.
    this.coreMat = new THREE.ShaderMaterial({
      vertexShader: ribbonVert, fragmentShader: ribbonFrag,
      uniforms: {
        uColor: { value: new THREE.Color(1, 1, 1).multiplyScalar(HDR_CORE) },
        uOpacity: { value: 1 },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, toneMapped: false, fog: false,
    });
    // Soft blue glow, bolt color pushed into HDR so it blooms.
    this.glowMat = new THREE.ShaderMaterial({
      vertexShader: glowVert, fragmentShader: glowFrag,
      uniforms: {
        uColor: { value: new THREE.Color(0xbfe6ff).multiplyScalar(HDR_GLOW) },
        uOpacity: { value: BOLT_GLOW_OPACITY },
      },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, toneMapped: false, fog: false,
    });
    this.coreMesh = new THREE.Mesh(this.coreGeo, this.coreMat);
    this.glowMesh = new THREE.Mesh(this.glowGeo, this.glowMat);
    this.coreMesh.frustumCulled = false;
    this.glowMesh.frustumCulled = false;
    this.coreMesh.visible = false;
    this.glowMesh.visible = false;
    scene.add(this.coreMesh);
    scene.add(this.glowMesh);
  }

  // Recursive midpoint displacement between a and b. At each level the
  // midpoint is pushed by up to `amt` (starting at 0.18 x segment length,
  // halving each level) along BOTH axes perpendicular to the bolt direction,
  // so the path is clearly zig-zag in 3D.
  _displace(a, b, out, levels, ampRatio) {
    const pts = [a.clone(), b.clone()];
    const segLen = a.distanceTo(b);
    let amt = segLen * ampRatio;
    // Two perpendicular axes to the bolt direction.
    const dir = _tmpV1.copy(b).sub(a).normalize();
    const u = _tmpV2.set(0, 1, 0);
    if (Math.abs(dir.dot(u)) > 0.9) u.set(1, 0, 0);
    const ax1 = _tmpV3.crossVectors(dir, u).normalize();
    const ax2 = _tmpV4.crossVectors(dir, ax1).normalize();
    for (let it = 0; it < levels; it++) {
      const next = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i], p1 = pts[i + 1];
        const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
        const d1 = (Math.random() - 0.5) * 2 * amt;
        const d2 = (Math.random() - 0.5) * 2 * amt;
        mid.addScaledVector(ax1, d1);
        mid.addScaledVector(ax2, d2);
        next.push(mid, p1);
      }
      pts.length = 0;
      for (const p of next) pts.push(p);
      amt *= 0.5;
    }
    out.length = 0;
    for (const p of pts) out.push(p);
  }

  buildPath() {
    this.segments.length = 0;
    const main = [];
    this._displace(this.from, this.to, main, 7, 0.18);
    this.segments.push({ pts: main, branch: false });

    // Branches fork from random points on the UPPER 70% of the main path
    // (index 0 = sky start), 20-45% of the remaining length, angled 25-50
    // degrees away from the main direction.
    const totalLen = this.from.distanceTo(this.to);
    const count = this.branchCount;
    const upperEnd = Math.max(2, Math.floor(main.length * 0.7));
    for (let b = 0; b < count; b++) {
      const startIdx = 1 + ((Math.random() * (upperEnd - 1)) | 0);
      const start = main[startIdx];
      const frac = startIdx / (main.length - 1);
      const remaining = totalLen * (1 - frac);
      const len = remaining * (0.2 + Math.random() * 0.25);
      // Main direction at the fork point.
      const dir = _tmpV1.copy(main[Math.min(main.length - 1, startIdx + 1)])
        .sub(start).normalize();
      // Random perpendicular direction, then rotate dir by 25-50 degrees.
      const perp = _tmpV2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      if (perp.lengthSq() < 1e-6) perp.set(1, 0, 0);
      perp.cross(dir).normalize();
      if (perp.lengthSq() < 1e-6) perp.set(1, 0, 0);
      const ang = (25 + Math.random() * 25) * Math.PI / 180;
      const endDir = _tmpV3.copy(dir).applyAxisAngle(perp, ang);
      const end = _tmpV4.copy(start).addScaledVector(endDir, len);
      const branch = [];
      this._displace(start, end, branch, 4, 0.22);
      this.segments.push({ pts: branch, branch: true });
      // Sub-forks off the branch (level 2) for extra realism.
      if (branch.length > 8 && Math.random() < 0.7) {
        const s2i = 1 + ((Math.random() * (branch.length - 2)) | 0);
        const s2 = branch[s2i];
        const subLen = len * (0.3 + Math.random() * 0.3);
        const subDir = _tmpV1.copy(branch[Math.min(branch.length - 1, s2i + 1)])
          .sub(s2).normalize();
        const subPerp = _tmpV2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
        if (subPerp.lengthSq() < 1e-6) subPerp.set(1, 0, 0);
        subPerp.cross(subDir).normalize();
        const subAng = (25 + Math.random() * 25) * Math.PI / 180;
        const subEnd = _tmpV3.copy(s2)
          .addScaledVector(subDir.applyAxisAngle(subPerp, subAng), subLen);
        const sub = [];
        this._displace(s2, subEnd, sub, 3, 0.25);
        this.segments.push({ pts: sub, branch: true });
      }
    }
  }

  // Build camera-facing triangle strips for core and glow ribbons. Every
  // half-width is clamped to distanceToCamera * BOLT_MAX_HALF_WIDTH so bolts
  // passing close to the camera can never fill the screen.
  _buildRibbons(camera) {
    let cv = 0, gv = 0;
    const camPos = camera.position;
    const maxV = this.corePos.length / 3;
    for (let s = 0; s < this.segments.length; s++) {
      const seg = this.segments[s];
      const pts = seg.pts;
      const wScale = seg.branch ? BOLT_BRANCH_SCALE : 1;
      const cw = BOLT_CORE_WIDTH * wScale;
      const gw = BOLT_GLOW_WIDTH * wScale;
      const n = pts.length;
      for (let i = 0; i < n - 1; i++) {
        const p0 = pts[i], p1 = pts[i + 1];
        // side vector perpendicular to segment and view direction
        _tmpV1.copy(p1).sub(p0);
        _tmpV2.copy(camPos).sub(p0);
        const dist = _tmpV2.length();
        _tmpV2.normalize();
        _tmpV3.crossVectors(_tmpV1, _tmpV2);
        if (_tmpV3.lengthSq() < 1e-10) { _tmpV3.set(1, 0, 0); }
        _tmpV3.normalize();
        // taper toward the strike end + camera-distance clamp on the
        // per-vertex half-width (widths above are full widths).
        const taper = 1 - (i / (n - 1)) * 0.5;
        const clampW = dist * BOLT_MAX_HALF_WIDTH;
        const cwT = Math.min(cw * taper * 0.5, clampW);
        const gwT = Math.min(gw * taper * 0.5, clampW);
        if (cv + 6 <= maxV) {
          this._pushQuad(this.corePos, this.coreAlpha, null, cv, p0, p1, _tmpV3, cwT, 1);
          cv += 6;
        }
        if (gv + 6 <= maxV) {
          this._pushQuad(this.glowPos, this.glowAlpha, this.glowU, gv, p0, p1, _tmpV3, gwT, 1);
          gv += 6;
        }
      }
    }
    this.coreGeo.setDrawRange(0, cv);
    this.glowGeo.setDrawRange(0, gv);
    this.coreGeo.attributes.position.needsUpdate = true;
    this.coreGeo.attributes.alpha.needsUpdate = true;
    this.glowGeo.attributes.position.needsUpdate = true;
    this.glowGeo.attributes.alpha.needsUpdate = true;
    this.glowGeo.attributes.u.needsUpdate = true;
  }

  _pushQuad(posArr, alphaArr, uArr, vi, p0, p1, side, w, a) {
    const o = vi * 3;
    const ox = side.x * w, oy = side.y * w, oz = side.z * w;
    // triangle 1: p0-, p0+, p1-
    posArr[o] = p0.x - ox; posArr[o + 1] = p0.y - oy; posArr[o + 2] = p0.z - oz;
    posArr[o + 3] = p0.x + ox; posArr[o + 4] = p0.y + oy; posArr[o + 5] = p0.z + oz;
    posArr[o + 6] = p1.x - ox; posArr[o + 7] = p1.y - oy; posArr[o + 8] = p1.z - oz;
    // triangle 2: p0+, p1+, p1-
    posArr[o + 9] = p0.x + ox; posArr[o + 10] = p0.y + oy; posArr[o + 11] = p0.z + oz;
    posArr[o + 12] = p1.x + ox; posArr[o + 13] = p1.y + oy; posArr[o + 14] = p1.z + oz;
    posArr[o + 15] = p1.x - ox; posArr[o + 16] = p1.y - oy; posArr[o + 17] = p1.z - oz;
    const ao = vi;
    alphaArr[ao] = a; alphaArr[ao + 1] = a; alphaArr[ao + 2] = a;
    alphaArr[ao + 3] = a; alphaArr[ao + 4] = a; alphaArr[ao + 5] = a;
    if (uArr) {
      uArr[ao] = -1; uArr[ao + 1] = 1; uArr[ao + 2] = -1;
      uArr[ao + 3] = 1; uArr[ao + 4] = 1; uArr[ao + 5] = -1;
    }
  }

  show(from, to, opts) {
    this.active = true;
    this.age = 0;
    this.from.copy(from);
    this.to.copy(to);
    this.duration = opts.duration !== undefined ? opts.duration : 0.35;
    this.width = opts.width !== undefined ? opts.width : 0.15;
    this.branchCount = opts.branches !== undefined ? opts.branches : 3;
    this.color.set(opts.color !== undefined ? opts.color : 0xbfe6ff);
    // Glow ribbon color = bolt color pushed into HDR so it blooms.
    this.glowMat.uniforms.uColor.value.copy(this.color).multiplyScalar(HDR_GLOW);
    // Re-jitter the whole path 2-3 times over the life (flicker).
    this.rejitterTimer = 0.04 + Math.random() * 0.04;
    this.rejittersLeft = 2 + ((Math.random() * 2) | 0); // 2 or 3
    this.strobeOn = true;
    this.buildPath();
    this.coreMesh.visible = true;
    this.glowMesh.visible = true;
  }

  update(dt, camera) {
    if (!this.active) return false;
    this.age += dt;
    if (this.age >= this.duration) { this.hide(); return false; }
    // Re-jitter + core brightness strobe (on/off/on) on each flicker tick.
    this.rejitterTimer -= dt;
    if (this.rejitterTimer <= 0) {
      if (this.rejittersLeft > 0) {
        this.rejittersLeft--;
        this.buildPath();
      }
      this.strobeOn = !this.strobeOn;
      this.rejitterTimer = 0.035 + Math.random() * 0.045;
    }
    const t = this.age / this.duration;
    const fade = t < 0.1 ? t / 0.1 : 1 - (t - 0.1) / 0.9;
    const env = Math.max(0, fade);
    // Core strobes hard on/off; the glow only dims slightly so the bolt
    // silhouette stays readable between strobe ticks.
    const coreOp = env * (this.strobeOn ? 1 : 0.12);
    const glowOp = env * (this.strobeOn ? 1 : 0.55);
    this.coreMat.uniforms.uOpacity.value = coreOp;
    this.glowMat.uniforms.uOpacity.value = BOLT_GLOW_OPACITY * glowOp;
    this._buildRibbons(camera);
    return true;
  }

  hide() {
    this.active = false;
    this.coreMesh.visible = false;
    this.glowMesh.visible = false;
    this.coreGeo.setDrawRange(0, 0);
    this.glowGeo.setDrawRange(0, 0);
  }

  dispose() {
    this.hide();
    this.coreMesh.parent && this.coreMesh.parent.remove(this.coreMesh);
    this.glowMesh.parent && this.glowMesh.parent.remove(this.glowMesh);
    this.coreGeo.dispose(); this.glowGeo.dispose();
    this.coreMat.dispose(); this.glowMat.dispose();
  }
}

// ---------------------------------------------------------------------------
// Effects — the public class.
// ---------------------------------------------------------------------------
export class Effects {
  constructor(ctx) {
    this.ctx = ctx;
    this.scene = ctx.scene;
    this.camera = ctx.camera;

    // --- particle pools ---
    this.sparkPool = new ParticlePool(this.scene, 1400, THREE.AdditiveBlending);
    this.emberPool = new ParticlePool(this.scene, 500, THREE.AdditiveBlending);

    // --- chunk pools ---
    const iceGeo = new THREE.TetrahedronGeometry(0.16, 0);
    iceGeo.scale(0.6, 1.6, 0.6);
    const iceMat = new THREE.MeshStandardMaterial({
      color: 0xbfe8ff, roughness: 0.15, metalness: 0.0,
      transparent: true, opacity: 0.9,
      emissive: 0x224466, emissiveIntensity: 0.4,
    });
    this.icePool = new ChunkPool(this.scene, 220, iceGeo, iceMat);

    const rockGeo = new THREE.DodecahedronGeometry(0.18, 0);
    const rockMat = new THREE.MeshStandardMaterial({
      color: 0x8a8a8a, roughness: 0.95, metalness: 0.0, transparent: true, opacity: 1,
    });
    this.rockPool = new ChunkPool(this.scene, 220, rockGeo, rockMat);

    const puffGeo = new THREE.SphereGeometry(0.35, 8, 6);
    // Soft volumetric-looking puff: alpha falls off toward the silhouette (no hard disc edge).
    const puffMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */`
        varying vec3 vN; varying vec3 vV; varying vec3 vC;
        void main() {
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
          vV = normalize(-mv.xyz);
          #ifdef USE_INSTANCING_COLOR
            vC = instanceColor;
          #else
            vC = vec3(0.55, 0.48, 0.38);
          #endif
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vN; varying vec3 vV; varying vec3 vC;
        void main() {
          float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
          float a = pow(f, 2.2) * 0.22;
          gl_FragColor = vec4(vC * 1.05, a);
          #include <colorspace_fragment>
        }`,
    });
    this.dustPool = new ChunkPool(this.scene, 160, puffGeo, puffMat);

    // --- lightning bolt pool ---
    this.bolts = [];
    for (let i = 0; i < 8; i++) this.bolts.push(new LightningBolt(this.scene));

    // --- pooled point lights for lightning (capped by Q.maxPointLights) ---
    this.boltLights = [];
    const lightCount = Math.max(1, Math.min(3, Q.maxPointLights));
    for (let i = 0; i < lightCount; i++) {
      const l = new THREE.PointLight(0xbfe6ff, 0, 18, 1.8);
      l.visible = false;
      this.scene.add(l);
      this.boltLights.push({ light: l, age: 0, duration: 0, peak: 0 });
    }

    // --- shockwave pool (HDR additive so it blooms) ---
    this.shockwaves = [];
    for (let i = 0; i < 6; i++) {
      const ringGeo = new THREE.RingGeometry(0.85, 1, 48);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x88ccff).multiplyScalar(HDR_RING),
        transparent: true, opacity: 0.9,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      const domeGeo = new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
      const domeMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x88ccff).multiplyScalar(HDR_RING * 0.6),
        transparent: true, opacity: 0.18,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      const dome = new THREE.Mesh(domeGeo, domeMat);
      ring.visible = false; dome.visible = false;
      this.scene.add(ring); this.scene.add(dome);
      this.shockwaves.push({ ring, dome, active: false, age: 0, duration: 0.6, radius: 8 });
    }

    // --- lightning ground impact flash pool (short-lived bright disks) ---
    this.impactFlashes = [];
    const flashGeo = new THREE.CircleGeometry(1, 28);
    flashGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this._makeImpactTexture(),
        color: new THREE.Color(0xcfe4ff).multiplyScalar(HDR_CORE),
        transparent: true, opacity: 0,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
        toneMapped: false,
        polygonOffset: true, polygonOffsetFactor: -3,
      });
      const mesh = new THREE.Mesh(flashGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.impactFlashes.push({ mesh, active: false, age: 0, duration: 0.22, radius: 2.5 });
    }

    // --- small fast impact rings for melee hits (SPEC2: impactRing) ---
    this.impactRings = [];
    const iRingGeo = new THREE.RingGeometry(0.8, 1, 32);
    iRingGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0x9fd8ff).multiplyScalar(HDR_RING),
        transparent: true, opacity: 0.9,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
        toneMapped: false,
        polygonOffset: true, polygonOffsetFactor: -3,
      });
      const mesh = new THREE.Mesh(iRingGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.impactRings.push({ mesh, active: false, age: 0, duration: 0.28, radius: 1.6 });
    }

    // --- ground decals ---
    this.decalTexture = this._makeDecalTexture();
    this.decalGeo = new THREE.CircleGeometry(1, 24);
    this.decalGeo.rotateX(-Math.PI / 2);
    this.decals = [];

    // --- bloom pulse state (SPEC2: ctx.bloomPass.strength bump on strikes) ---
    this._bloomBoost = 0;
    this._baseBloom = null;

    // --- damage numbers (DOM) ---
    this.damageLayer = document.getElementById('damage-layer');
    if (!this.damageLayer) {
      this.damageLayer = document.createElement('div');
      this.damageLayer.id = 'damage-layer';
      document.body.appendChild(this.damageLayer);
    }
    this.damageNumbers = []; // { el, pos, age, life, vy }

    // --- flash overlay ---
    this.flashEl = document.getElementById('flash');
    if (!this.flashEl) {
      this.flashEl = document.createElement('div');
      this.flashEl.id = 'flash';
      document.body.appendChild(this.flashEl);
    }
    this.flashEl.style.position = 'fixed';
    this.flashEl.style.inset = '0';
    this.flashEl.style.pointerEvents = 'none';
    this.flashEl.style.opacity = '0';
    this.flashState = { age: 0, duration: 0, intensity: 0 };

    // --- camera shake ---
    this.shakeIntensity = 0;
    this.shakeDuration = 0;
    this.shakeTime = 0;
    this._shakeOffset = new THREE.Vector3();

    // --- rain ---
    this._buildRain();

    // ground height helper (world may not exist at construction; lazy)
    this._groundFn = (x, z) => {
      if (this.ctx.world && this.ctx.world.getHeight) return this.ctx.world.getHeight(x, z);
      return 0;
    };
  }

  _makeDecalTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const c = canvas.getContext('2d');
    const grad = c.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(0.45, 'rgba(255,255,255,0.5)');
    grad.addColorStop(0.8, 'rgba(255,255,255,0.15)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = grad;
    c.fillRect(0, 0, 128, 128);
    // crackle streaks
    c.strokeStyle = 'rgba(255,255,255,0.35)';
    c.lineWidth = 1.5;
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2;
      c.beginPath();
      c.moveTo(64, 64);
      let x = 64, y = 64;
      for (let s = 0; s < 4; s++) {
        x += Math.cos(a + (Math.random() - 0.5)) * 12;
        y += Math.sin(a + (Math.random() - 0.5)) * 12;
        c.lineTo(x, y);
      }
      c.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _makeImpactTexture() {
    // Hot white center fading to a soft blue-violet halo, with radial
    // electric streaks — used for the lightning ground impact flash disk.
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const c = canvas.getContext('2d');
    const grad = c.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.25, 'rgba(220,235,255,0.85)');
    grad.addColorStop(0.55, 'rgba(150,170,255,0.35)');
    grad.addColorStop(1, 'rgba(120,110,255,0)');
    c.fillStyle = grad;
    c.fillRect(0, 0, 128, 128);
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.lineWidth = 1.2;
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2;
      c.beginPath();
      c.moveTo(64, 64);
      let x = 64, y = 64;
      for (let s = 0; s < 3; s++) {
        x += Math.cos(a + (Math.random() - 0.5) * 0.9) * 16;
        y += Math.sin(a + (Math.random() - 0.5) * 0.9) * 16;
        c.lineTo(x, y);
      }
      c.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildRain() {
    this.rainCount = Q.rainCount;
    this.rainIntensity = 0;
    const positions = new Float32Array(this.rainCount * 2 * 3);
    this.rainDrops = new Float32Array(this.rainCount * 3); // head position per drop
    for (let i = 0; i < this.rainCount; i++) {
      this.rainDrops[i * 3] = (Math.random() - 0.5) * 60;
      this.rainDrops[i * 3 + 1] = Math.random() * 40;
      this.rainDrops[i * 3 + 2] = (Math.random() - 0.5) * 60;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mat = new THREE.LineBasicMaterial({
      color: 0x9fb8d8, transparent: true, opacity: 0.35, depthWrite: false,
    });
    this.rain = new THREE.LineSegments(geo, mat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.scene.add(this.rain);
    this.rainGeo = geo;
    this.rainMat = mat;
    this.rainSpeed = 26;
    this.rainBoxCenter = new THREE.Vector3();
  }

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------

  sparks(pos, color = 0x9fd8ff, count = 20, speed = 8) {
    _tmpColor.set(color);
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const sp = speed * (0.4 + Math.random() * 0.8);
      const vx = Math.sin(phi) * Math.cos(theta) * sp;
      const vy = Math.abs(Math.cos(phi)) * sp * 0.9 + 1.5;
      const vz = Math.sin(phi) * Math.sin(theta) * sp;
      const bright = (0.7 + Math.random() * 0.6) * HDR_SPARK; // HDR: blooms
      this.sparkPool.spawn(
        pos.x + (Math.random() - 0.5) * 0.2,
        pos.y + (Math.random() - 0.5) * 0.2,
        pos.z + (Math.random() - 0.5) * 0.2,
        vx, vy, vz,
        _tmpColor.r * bright + 0.35,
        _tmpColor.g * bright + 0.35,
        _tmpColor.b * bright + 0.45,
        0.12 + Math.random() * 0.16,
        0.35 + Math.random() * 0.5,
        14, 1.6, true);
    }
  }

  embers(pos, count = 10) {
    for (let i = 0; i < count; i++) {
      const warm = (0.6 + Math.random() * 0.4) * HDR_EMBER; // HDR: blooms
      this.emberPool.spawn(
        pos.x + (Math.random() - 0.5) * 0.6,
        pos.y + Math.random() * 0.3,
        pos.z + (Math.random() - 0.5) * 0.6,
        (Math.random() - 0.5) * 1.2,
        1.5 + Math.random() * 2.5,
        (Math.random() - 0.5) * 1.2,
        warm, warm * (0.35 + Math.random() * 0.25), 0.08,
        0.1 + Math.random() * 0.14,
        1.0 + Math.random() * 1.4,
        -0.6, 0.4, false); // negative gravity => rises
    }
  }

  lightningBolt(from, to, opts = {}) {
    const bolt = this.bolts.find(b => !b.active) || this.bolts[0];
    bolt.show(from, to, opts);
    if (opts.light !== false) {
      const slot = this.boltLights.find(s => s.age >= s.duration) || this.boltLights[0];
      slot.light.position.copy(to);
      slot.light.position.y += 1;
      slot.light.color.set(opts.color !== undefined ? opts.color : 0xbfe6ff);
      slot.age = 0;
      slot.duration = 0.15; // pooled bolt lights: short lifetime
      slot.peak = 25;       // capped intensity
      slot.light.distance = 18;
      slot.light.visible = true;
    }
    // Ground impact flash: short-lived bright additive disk at the strike.
    this._impactFlash(to, opts.color !== undefined ? opts.color : 0xbfe6ff,
      opts.width !== undefined ? opts.width : 0.15);
    // Spark burst + scorch decal at the strike point (SPEC2).
    this.sparks(to, opts.color !== undefined ? opts.color : 0xbfe6ff, 22, 9);
    this.groundDecal(to, 1.1 + (opts.width !== undefined ? opts.width : 0.15) * 3,
      0x1a1410, 5);
    // Bloom pulse on the strike (SPEC2).
    this._pulseBloom(0.6);
  }

  _impactFlash(pos, color, width) {
    const f = this.impactFlashes.find(s => !s.active) || this.impactFlashes[0];
    f.active = true;
    f.age = 0;
    f.duration = 0.12 + Math.random() * 0.06; // <= 0.18 s
    f.radius = Math.min(2.2, 1.6 + width * 3 + Math.random() * 0.5); // <= 2.2 m
    f.mesh.position.set(pos.x, this._groundFn(pos.x, pos.z) + 0.08, pos.z);
    f.mesh.rotation.y = Math.random() * Math.PI * 2;
    f.mesh.material.color.set(color).lerp(_tmpColor.set(0xffffff), 0.5)
      .multiplyScalar(HDR_CORE);
    f.mesh.visible = true;
  }

  // Small fast expanding ring for melee hits (SPEC2 addition).
  impactRing(pos, color = 0x9fd8ff) {
    const r = this.impactRings.find(s => !s.active) || this.impactRings[0];
    r.active = true;
    r.age = 0;
    r.duration = 0.24 + Math.random() * 0.08;
    r.radius = 1.4 + Math.random() * 0.5;
    r.mesh.position.set(pos.x, this._groundFn(pos.x, pos.z) + 0.07, pos.z);
    r.mesh.rotation.y = Math.random() * Math.PI * 2;
    r.mesh.material.color.set(color).multiplyScalar(HDR_RING);
    r.mesh.visible = true;
  }

  // Bump the bloom pass strength (decays back in update()).
  _pulseBloom(amount) {
    // Capped so rapid strikes (Wrath of Asgard) never blow the frame out to white.
    const add = this._bloomBoost > 0.15 ? amount * 0.25 : amount * 0.6;
    this._bloomBoost = Math.min(0.45, this._bloomBoost + add);
  }

  shockwave(pos, radius = 8, color = 0x88ccff, duration = 0.6) {
    const sw = this.shockwaves.find(s => !s.active) || this.shockwaves[0];
    sw.active = true;
    sw.age = 0;
    sw.duration = duration;
    sw.radius = radius;
    sw.ring.position.copy(pos);
    sw.ring.position.y += 0.15;
    sw.ring.material.color.set(color);
    sw.ring.visible = true;
    sw.dome.position.copy(pos);
    sw.dome.material.color.set(color);
    sw.dome.visible = true;
  }

  damageNumber(pos, amount, opts = {}) {
    const crit = !!opts.crit;
    const heal = !!opts.heal;
    const el = document.createElement('div');
    const cls = 'dmg' + (crit ? ' crit' : '') + (heal ? ' heal' : '');
    el.className = cls;
    el.textContent = (heal ? '+' : '') + Math.round(amount);
    if (heal) {
      el.style.color = '#7dff9a';
    } else if (crit) {
      el.style.color = '#ffd24a';
      el.style.fontSize = '2.2em';
      el.style.textShadow = '0 0 10px rgba(255,180,40,0.9)';
    } else {
      el.style.color = opts.color || '#ffffff';
    }
    el.style.position = 'absolute';
    el.style.fontWeight = 'bold';
    el.style.fontFamily = 'Georgia, serif';
    el.style.pointerEvents = 'none';
    el.style.transform = 'translate(-50%, -50%)';
    el.style.willChange = 'transform, opacity';
    this.damageLayer.appendChild(el);
    this.damageNumbers.push({
      el,
      pos: new THREE.Vector3(pos.x, pos.y + 0.4, pos.z),
      age: 0,
      life: crit ? 1.3 : 0.9,
      drift: (Math.random() - 0.5) * 40, // px horizontal drift
    });
  }

  flash(color = '#cfe8ff', intensity = 0.6, duration = 0.25) {
    // Rate-limit + cap: back-to-back flashes are heavily damped so the screen
    // never stays white; a single big strike still reads as a flash.
    const now = performance.now();
    const sinceLast = (now - (this._lastFlashAt || 0)) / 1000;
    this._lastFlashAt = now;
    if (sinceLast < 0.6) intensity *= 0.3;
    intensity = Math.min(intensity, 0.42);
    duration = Math.min(duration, 0.3);
    this.flashEl.style.background = color;
    // stack: keep the stronger flash
    if (intensity >= this.flashState.intensity || this.flashState.age >= this.flashState.duration) {
      this.flashState.age = 0;
      this.flashState.duration = duration;
      this.flashState.intensity = intensity;
    }
  }

  shake(intensity = 0.3, duration = 0.3) {
    // stack: strongest wins, durations add a bit
    if (intensity >= this.shakeIntensity) {
      this.shakeIntensity = intensity;
      this.shakeDuration = Math.max(this.shakeDuration, duration) + duration * 0.3;
    } else {
      this.shakeDuration += duration * 0.5;
    }
    this.shakeTime = 0;
  }

  getShakeOffset() {
    return this._shakeOffset;
  }

  dust(pos, count = 12) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.5 + Math.random() * 2.5;
      const shade = 0.45 + Math.random() * 0.2;
      this.dustPool.spawn(
        pos.x + (Math.random() - 0.5) * 0.5,
        pos.y + 0.15 + Math.random() * 0.3,
        pos.z + (Math.random() - 0.5) * 0.5,
        Math.cos(a) * sp, 0.8 + Math.random() * 1.6, Math.sin(a) * sp,
        shade, shade * 0.85, shade * 0.65,
        0.5 + Math.random() * 0.7,
        0.7 + Math.random() * 0.6,
        1.2, 0.8, 2.2); // grows as it fades
    }
  }

  iceShatter(pos, count = 25) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 3 + Math.random() * 7;
      const tint = 0.75 + Math.random() * 0.25;
      this.icePool.spawn(
        pos.x + (Math.random() - 0.5) * 0.6,
        pos.y + 0.3 + Math.random() * 1.2,
        pos.z + (Math.random() - 0.5) * 0.6,
        Math.cos(a) * sp, 3 + Math.random() * 6, Math.sin(a) * sp,
        0.65 * tint, 0.85 * tint, 1.0 * tint,
        0.5 + Math.random() * 0.9,
        1.2 + Math.random() * 0.8,
        18, 0, 10);
    }
    // icy sparkle mist
    this.sparks(pos, 0xcfeeff, Math.min(18, count >> 1), 5);
  }

  rockDebris(pos, count = 20) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2.5 + Math.random() * 6;
      const shade = 0.4 + Math.random() * 0.3;
      this.rockPool.spawn(
        pos.x + (Math.random() - 0.5) * 0.8,
        pos.y + 0.2 + Math.random() * 0.8,
        pos.z + (Math.random() - 0.5) * 0.8,
        Math.cos(a) * sp, 4 + Math.random() * 7, Math.sin(a) * sp,
        shade, shade * 0.97, shade * 0.92,
        0.5 + Math.random() * 1.1,
        1.4 + Math.random() * 0.9,
        20, 0, 8);
    }
    this.dust(pos, Math.min(10, count >> 1));
  }

  electricAura(object3D, duration = 0.5) {
    // schedule short crackling arcs around the object for `duration`
    if (!this._auras) this._auras = [];
    this._auras.push({ target: object3D, age: 0, duration, tick: 0 });
  }

  setRain(intensity) {
    this.rainIntensity = Math.max(0, Math.min(1, intensity));
    this.rain.visible = this.rainIntensity > 0.01;
    this.rainMat.opacity = 0.12 + this.rainIntensity * 0.35;
  }

  groundDecal(pos, radius, color, duration) {
    const mat = new THREE.MeshBasicMaterial({
      map: this.decalTexture,
      color: color,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    const mesh = new THREE.Mesh(this.decalGeo, mat);
    mesh.position.set(pos.x, this._groundFn(pos.x, pos.z) + 0.06, pos.z);
    mesh.scale.set(radius, 1, radius);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    this.scene.add(mesh);
    this.decals.push({ mesh, age: 0, duration: duration || 6 });
  }

  clear() {
    this.sparkPool.clear();
    this.emberPool.clear();
    this.icePool.clear();
    this.rockPool.clear();
    this.dustPool.clear();
    for (const b of this.bolts) b.hide();
    for (const s of this.shockwaves) {
      s.active = false; s.ring.visible = false; s.dome.visible = false;
    }
    for (const f of this.impactFlashes) {
      f.active = false; f.mesh.visible = false;
    }
    for (const r of this.impactRings) {
      r.active = false; r.mesh.visible = false;
    }
    for (const slot of this.boltLights) {
      slot.age = slot.duration; slot.light.visible = false; slot.light.intensity = 0;
    }
    for (const d of this.decals) {
      this.scene.remove(d.mesh);
      d.mesh.material.dispose();
    }
    this.decals.length = 0;
    for (const dn of this.damageNumbers) dn.el.remove();
    this.damageNumbers.length = 0;
    if (this._auras) this._auras.length = 0;
    this.flashState.age = this.flashState.duration;
    this.flashEl.style.opacity = '0';
    this.shakeIntensity = 0;
    this.shakeDuration = 0;
    this._shakeOffset.set(0, 0, 0);
    this._bloomBoost = 0;
    if (this._baseBloom !== null && this.ctx.bloomPass) {
      this.ctx.bloomPass.strength = this._baseBloom;
    }
    this._baseBloom = null;
  }

  // ------------------------------------------------------------------
  // Per-frame update
  // ------------------------------------------------------------------
  update(dt) {
    const groundFn = this._groundFn;

    // particles
    this.sparkPool.update(dt, groundFn);
    this.emberPool.update(dt, null);

    // chunks
    this.icePool.update(dt, groundFn);
    this.rockPool.update(dt, groundFn);
    this.dustPool.update(dt, null);

    // lightning bolts
    for (const b of this.bolts) b.update(dt, this.camera);

    // bloom pulse decay (SPEC2: ctx.bloomPass.strength bump on strikes)
    if (this._bloomBoost > 0) {
      this._bloomBoost = Math.max(0, this._bloomBoost - dt * 2.2);
      const bp = this.ctx.bloomPass;
      if (bp) {
        if (this._baseBloom === null) this._baseBloom = bp.strength;
        bp.strength = this._baseBloom + this._bloomBoost;
      }
    } else if (this._baseBloom !== null) {
      const bp = this.ctx.bloomPass;
      if (bp) bp.strength = this._baseBloom;
      this._baseBloom = null;
    }

    // lightning ground impact flashes
    for (const f of this.impactFlashes) {
      if (!f.active) continue;
      f.age += dt;
      const t = f.age / f.duration;
      if (t >= 1) {
        f.active = false;
        f.mesh.visible = false;
        continue;
      }
      const ease = 1 - Math.pow(1 - t, 2.2);
      const r = f.radius * (0.5 + 0.5 * ease);
      f.mesh.scale.set(r, 1, r);
      // bright pop then fast decay with a tiny flicker
      f.mesh.material.opacity = Math.max(0, (1 - t)) * (0.85 + 0.15 * Math.random());
    }

    // small melee impact rings
    for (const r of this.impactRings) {
      if (!r.active) continue;
      r.age += dt;
      const t = r.age / r.duration;
      if (t >= 1) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const ease = 1 - Math.pow(1 - t, 3);
      const rad = Math.max(0.01, r.radius * (0.3 + 0.7 * ease));
      r.mesh.scale.set(rad, 1, rad);
      r.mesh.material.opacity = 0.9 * (1 - t);
    }

    // bolt lights
    for (const slot of this.boltLights) {
      if (slot.age < slot.duration) {
        slot.age += dt;
        const t = Math.min(1, slot.age / slot.duration);
        const flicker = 0.6 + 0.4 * Math.random();
        slot.light.intensity = slot.peak * (1 - t) * flicker;
        if (slot.age >= slot.duration) {
          slot.light.visible = false;
          slot.light.intensity = 0;
        }
      }
    }

    // shockwaves
    for (const sw of this.shockwaves) {
      if (!sw.active) continue;
      sw.age += dt;
      const t = sw.age / sw.duration;
      if (t >= 1) {
        sw.active = false;
        sw.ring.visible = false;
        sw.dome.visible = false;
        continue;
      }
      const ease = 1 - Math.pow(1 - t, 3); // easeOutCubic
      const r = Math.max(0.01, sw.radius * ease);
      sw.ring.scale.set(r, 1, r);
      sw.ring.material.opacity = 0.9 * (1 - t);
      const dr = r * 0.7;
      sw.dome.scale.set(dr, dr * 0.55, dr);
      sw.dome.material.opacity = 0.18 * (1 - t);
    }

    // decals fade
    for (let i = this.decals.length - 1; i >= 0; i--) {
      const d = this.decals[i];
      d.age += dt;
      const t = d.age / d.duration;
      if (t >= 1) {
        this.scene.remove(d.mesh);
        d.mesh.material.dispose();
        this.decals.splice(i, 1);
      } else {
        d.mesh.material.opacity = 0.85 * (t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3);
      }
    }

    // electric auras
    if (this._auras) {
      for (let i = this._auras.length - 1; i >= 0; i--) {
        const aura = this._auras[i];
        aura.age += dt;
        aura.tick -= dt;
        if (aura.age >= aura.duration) {
          this._auras.splice(i, 1);
          continue;
        }
        if (aura.tick <= 0 && aura.target) {
          aura.tick = 0.06 + Math.random() * 0.08;
          aura.target.getWorldPosition(_tmpV1);
          const a = Math.random() * Math.PI * 2;
          const rr = 0.8 + Math.random() * 0.7;
          _tmpV2.set(
            _tmpV1.x + Math.cos(a) * rr,
            _tmpV1.y + 0.4 + Math.random() * 1.6,
            _tmpV1.z + Math.sin(a) * rr);
          _tmpV3.set(
            _tmpV1.x + Math.cos(a + 2.2) * rr,
            _tmpV1.y + 0.3 + Math.random() * 1.8,
            _tmpV1.z + Math.sin(a + 2.2) * rr);
          const bolt = this.bolts.find(b => !b.active);
          if (bolt) {
            bolt.show(_tmpV2, _tmpV3, {
              color: 0x9fd8ff, width: 0.05, duration: 0.12, branches: 0, light: false,
            });
          }
        }
      }
    }

    // damage numbers: project to screen
    this._updateDamageNumbers(dt);

    // flash overlay
    this._updateFlash(dt);

    // camera shake
    this._updateShake(dt);

    // rain
    this._updateRain(dt);
  }

  _updateDamageNumbers(dt) {
    const cam = this.camera;
    const w = window.innerWidth, h = window.innerHeight;
    for (let i = this.damageNumbers.length - 1; i >= 0; i--) {
      const dn = this.damageNumbers[i];
      dn.age += dt;
      const t = dn.age / dn.life;
      if (t >= 1) {
        dn.el.remove();
        this.damageNumbers.splice(i, 1);
        continue;
      }
      _tmpV1.copy(dn.pos);
      _tmpV1.y += t * 1.4; // float up in world space
      _tmpV1.project(cam);
      // hide when behind camera (w < 0 after projection shows as z > 1)
      if (_tmpV1.z > 1 || _tmpV1.z < -1) {
        dn.el.style.display = 'none';
        continue;
      }
      dn.el.style.display = 'block';
      const sx = (_tmpV1.x * 0.5 + 0.5) * w + dn.drift * t;
      const sy = (-_tmpV1.y * 0.5 + 0.5) * h;
      const scale = t < 0.15 ? 0.5 + (t / 0.15) * 0.7 : 1.2 - t * 0.2;
      dn.el.style.transform =
        `translate(-50%, -50%) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) scale(${scale.toFixed(2)})`;
      dn.el.style.opacity = t < 0.6 ? '1' : String(1 - (t - 0.6) / 0.4);
    }
  }

  _updateFlash(dt) {
    const fs = this.flashState;
    if (fs.age < fs.duration) {
      fs.age += dt;
      const t = Math.min(1, fs.age / fs.duration);
      this.flashEl.style.opacity = String(fs.intensity * (1 - t));
    } else if (this.flashEl.style.opacity !== '0') {
      this.flashEl.style.opacity = '0';
    }
  }

  _updateShake(dt) {
    if (this.shakeDuration > 0) {
      this.shakeTime += dt;
      this.shakeDuration -= dt;
      const t = Math.max(0, 1 - this.shakeTime / Math.max(0.001, this.shakeTime + this.shakeDuration));
      const amp = this.shakeIntensity * t;
      const time = performance.now() * 0.001;
      this._shakeOffset.set(
        (Math.sin(time * 47.3) + Math.sin(time * 31.7) * 0.5) * amp * 0.35,
        (Math.sin(time * 53.1 + 1.7) + Math.sin(time * 27.9 + 0.6) * 0.5) * amp * 0.3,
        (Math.sin(time * 41.9 + 3.1)) * amp * 0.25);
      if (this.shakeDuration <= 0) {
        this.shakeIntensity = 0;
        this._shakeOffset.set(0, 0, 0);
      }
    } else {
      this._shakeOffset.set(0, 0, 0);
    }
  }

  _updateRain(dt) {
    if (!this.rain.visible) return;
    const cam = this.camera.position;
    const center = this.rainBoxCenter;
    // box follows camera, snapped so drops don't visibly slide with the camera
    center.set(Math.round(cam.x / 60) * 60, 0, Math.round(cam.z / 60) * 60);
    const drops = this.rainDrops;
    const pos = this.rainGeo.attributes.position.array;
    const active = Math.floor(this.rainCount * this.rainIntensity);
    const fall = this.rainSpeed * dt;
    const slantX = fall * 0.12;
    for (let i = 0; i < active; i++) {
      const i3 = i * 3;
      drops[i3 + 1] -= fall;
      if (drops[i3 + 1] < -2) {
        drops[i3] = (Math.random() - 0.5) * 60;
        drops[i3 + 1] = 38 + Math.random() * 4;
        drops[i3 + 2] = (Math.random() - 0.5) * 60;
      }
      const o = i * 6;
      const wx = center.x + drops[i3];
      const wy = center.y + drops[i3 + 1];
      const wz = center.z + drops[i3 + 2];
      pos[o] = wx; pos[o + 1] = wy; pos[o + 2] = wz;
      pos[o + 3] = wx - slantX; pos[o + 4] = wy + 0.9; pos[o + 5] = wz;
    }
    this.rainGeo.setDrawRange(0, active * 2);
    this.rainGeo.attributes.position.needsUpdate = true;
  }

  dispose() {
    this.clear();
    this.sparkPool.dispose();
    this.emberPool.dispose();
    this.icePool.dispose();
    this.rockPool.dispose();
    this.dustPool.dispose();
    for (const b of this.bolts) b.dispose();
    for (const sw of this.shockwaves) {
      sw.ring.geometry.dispose(); sw.ring.material.dispose();
      sw.dome.geometry.dispose(); sw.dome.material.dispose();
      sw.ring.parent && sw.ring.parent.remove(sw.ring);
      sw.dome.parent && sw.dome.parent.remove(sw.dome);
    }
    for (const f of this.impactFlashes) {
      f.mesh.material.dispose();
      f.mesh.parent && f.mesh.parent.remove(f.mesh);
    }
    for (const r of this.impactRings) {
      r.mesh.geometry.dispose(); r.mesh.material.dispose();
      r.mesh.parent && r.mesh.parent.remove(r.mesh);
    }
    for (const slot of this.boltLights) {
      slot.light.parent && slot.light.parent.remove(slot.light);
    }
    this.decalGeo.dispose();
    this.decalTexture.dispose();
    this.impactFlashes[0] && this.impactFlashes[0].mesh.geometry.dispose();
    this.rainGeo.dispose();
    this.rainMat.dispose();
    this.rain.parent && this.rain.parent.remove(this.rain);
  }
}