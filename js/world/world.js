import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import {
  createNoise2D,
  fbm2D,
  mulberry32,
  smoothstep,
  clamp,
  lerp,
  rand,
  makeCanvasTexture
} from '../core/utils.js';
import { Q } from '../core/quality.js';

// ---------------------------------------------------------------------------
// THUNDERBORN — World module (v2 realism upgrade)
// Terrain (PBR splat), HDR sky + environment lighting, water, clouds, lights,
// Runestone Circle of Odin, stone fire pits, Bifröst, photo-scanned rocks /
// ferns / stumps / dead tree, procedural pines, ruins, colliders, storm.
// getHeight() is the single source of truth for terrain displacement.
// All placement uses a seeded PRNG so the world is identical every load.
// Every external asset is optional: loadAssets() never throws and build()
// falls back to the fully procedural look when a feature failed to load.
// ---------------------------------------------------------------------------

const WORLD_SEED = 1337;

// Two dirt paths radiating from the arena, used for splat masks and to
// keep trees/rocks off them. Each path is a ray from origin at a given angle.
const PATH_ANGLES = [0.65, 2.75];
const PATH_WIDTH = 3.2;

// Lake parameters (spec: basin centered (55, -45), radius 18, dips to -3).
const LAKE_X = 55;
const LAKE_Z = -45;
const LAKE_RADIUS = 18;

// Texture sets on disk: assets/tex/<name>/{diff,nor,rough}.jpg
const TEX_SETS = [
  'aerial_grass_rock',
  'forest_ground_04',
  'dark_rock',
  'dark_rock_02',
  'brown_mud_leaves_01',
  'bark_brown_02'
];

// GLTF models on disk: assets/models/<name>/<name>.gltf
const MODEL_NAMES = [
  'rock_07',
  'rock_moss_set_01',
  'dead_tree_trunk',
  'fern_02',
  'tree_stump_01',
  'stone_fire_pit'
];

export class World {
  constructor(ctx) {
    this.ctx = ctx;

    // Public contract values (spec).
    this.playRadius = 95;
    this.arenaRadius = 32;
    this.colliders = [];          // array of { x, z, r }
    this.spawnPoints = [];        // 12 Vector3 on ring radius ~70
    this.altarPosition = new THREE.Vector3(0, 0, 0);

    // Seeded noise + PRNG for deterministic world generation.
    this.noise = createNoise2D(WORLD_SEED);
    this.noiseB = createNoise2D(WORLD_SEED * 7 + 13);
    this.rng = mulberry32(WORLD_SEED);

    // Internal state.
    this.stormLevel = 0;
    this.skyFlash = 0;            // 0..1 brightening applied to sky/fog/lights
    this.time = 0;
    this._normal = new THREE.Vector3();
    this._thunderTimer = rand(4, 9);
    this._pendingThunder = -1;    // countdown for delayed thunder sound
    this._braziers = [];
    this._clouds = [];
    this._valknut = null;
    this._runeDisc = null;
    this._waterMat = null;
    this._skyMat = null;
    this._bifrostMat = null;
    this._grassUniforms = null;
    this._hemi = null;
    this._moon = null;
    this._ambient = null;
    this._fogBaseDensity = 0.008;

    // Loaded assets (populated by loadAssets(); all optional).
    this._tex = {};               // name -> { diff, nor, rough }
    this._gltf = {};              // name -> THREE.Group (cloned per use)
    this._hdr = null;             // equirect HDR texture or null
    this._pmrem = null;           // PMREMGenerator (kept for env map)
    this._bgIntensityBase = 0.35; // scene.backgroundIntensity at storm 0

    // Reusable temp objects (avoid per-frame allocation).
    this._tmpV1 = new THREE.Vector3();
    this._tmpV2 = new THREE.Vector3();
    this._tmpM = new THREE.Matrix4();
    this._tmpQ = new THREE.Quaternion();
    this._tmpS = new THREE.Vector3();
    this._tmpE = new THREE.Euler();
    this._tmpC = new THREE.Color();
  }

  // -------------------------------------------------------------------------
  // Deterministic terrain height — the single source of truth.
  // -------------------------------------------------------------------------
  getHeight(x, z) {
    const r = Math.hypot(x, z);

    // Gentle rolling hills, roughly ±4 units.
    let h = fbm2D(this.noise, x * 0.018, z * 0.018, 4) * 4.0;
    h += fbm2D(this.noiseB, x * 0.06, z * 0.06, 2) * 0.6;

    // Smoothly flatten to ~0.3 inside the arena (smoothstep between r 28..40).
    const arenaMix = smoothstep(28, 40, r);
    h = lerp(0.3, h, arenaMix);

    // Rising mountains beyond r 110.
    if (r > 110) {
      const t = (r - 110) / 40;
      const ridge = fbm2D(this.noiseB, x * 0.012 + 7.3, z * 0.012 - 3.1, 3);
      h += t * t * 25 + t * 8 * (ridge * 0.5 + 0.5);
    }

    // Lake basin centered (55, -45), radius 18, dipping to -3.
    const ld = Math.hypot(x - LAKE_X, z - LAKE_Z);
    if (ld < LAKE_RADIUS + 4) {
      const lakeMix = 1 - smoothstep(LAKE_RADIUS - 8, LAKE_RADIUS + 2, ld);
      h = lerp(h, -3.0, lakeMix);
    }

    return h;
  }

  // Approximate terrain normal via finite differences (reused Vector3).
  getNormal(x, z) {
    const e = 0.6;
    const hL = this.getHeight(x - e, z);
    const hR = this.getHeight(x + e, z);
    const hD = this.getHeight(x, z - e);
    const hU = this.getHeight(x, z + e);
    this._normal.set(hL - hR, 2 * e, hD - hU).normalize();
    return this._normal;
  }

  // Distance from point to the nearest dirt path ray (for coloring/avoidance).
  _pathDistance(x, z) {
    let best = Infinity;
    for (let i = 0; i < PATH_ANGLES.length; i++) {
      const a = PATH_ANGLES[i];
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      // Project (x,z) onto the ray; only consider r > 20 (outside arena).
      const t = x * dx + z * dz;
      if (t < 18) continue;
      const px = x - dx * t;
      const pz = z - dz * t;
      const d = Math.hypot(px, pz);
      if (d < best) best = d;
    }
    return best;
  }

  // True if (x,z) is inside the lake basin area (used to avoid vegetation).
  _inLake(x, z, margin = 4) {
    return Math.hypot(x - LAKE_X, z - LAKE_Z) < LAKE_RADIUS + margin;
  }

  // True if (x,z) collides with any registered collider (with padding).
  _hitsCollider(x, z, pad = 1.5) {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const dx = x - c.x;
      const dz = z - c.z;
      const rr = c.r + pad;
      if (dx * dx + dz * dz < rr * rr) return true;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Collision resolution: push out of circle colliders, clamp to play radius.
  // -------------------------------------------------------------------------
  resolveCollision(pos, radius) {
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const dx = pos.x - c.x;
      const dz = pos.z - c.z;
      const minDist = c.r + radius;
      const d2 = dx * dx + dz * dz;
      if (d2 < minDist * minDist && d2 > 1e-8) {
        const d = Math.sqrt(d2);
        const push = (minDist - d) / d;
        pos.x += dx * push;
        pos.z += dz * push;
      } else if (d2 <= 1e-8) {
        // Dead center: push out along +x deterministically.
        pos.x += minDist;
      }
    }
    // Clamp horizontal distance from origin to <= playRadius.
    const r = Math.hypot(pos.x, pos.z);
    if (r > this.playRadius) {
      const s = this.playRadius / r;
      pos.x *= s;
      pos.z *= s;
    }
  }

  // =========================================================================
  // ASSET LOADING (called by main.js before build(); never throws).
  // =========================================================================
  async loadAssets(onProgress) {
    const report = onProgress || (() => {});
    const tasks = [];
    let done = 0;
    const total = TEX_SETS.length + MODEL_NAMES.length + 1; // + HDR
    const tick = (label) => {
      done++;
      report(`${label} (${done}/${total})`);
    };

    const texLoader = new THREE.TextureLoader();
    const maxAniso = Math.min(8, this.ctx.renderer
      ? this.ctx.renderer.capabilities.getMaxAnisotropy()
      : 4);

    // --- PBR texture sets ---------------------------------------------------
    for (const name of TEX_SETS) {
      tasks.push(new Promise((resolve) => {
        const set = {};
        const jobs = [
          ['diff', texLoader.load(`assets/tex/${name}/diff.jpg`, undefined, undefined, () => { set.diff = null; }), true],
          ['nor', texLoader.load(`assets/tex/${name}/nor.jpg`, undefined, undefined, () => { set.nor = null; }), false],
          ['rough', texLoader.load(`assets/tex/${name}/rough.jpg`, undefined, undefined, () => { set.rough = null; }), false]
        ];
        Promise.all(jobs.map(([key, p]) => p.catch(() => { set[key] = null; }))).then(() => {
          for (const key of ['diff', 'nor', 'rough']) {
            const t = set[key];
            if (!t) continue;
            t.wrapS = THREE.RepeatWrapping;
            t.wrapT = THREE.RepeatWrapping;
            t.anisotropy = maxAniso;
            t.colorSpace = key === 'diff' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            t.needsUpdate = true;
          }
          this._tex[name] = set;
          resolve();
        });
      }).then(() => tick(`texture ${name}`)));
    }

    // --- GLTF models ----------------------------------------------------------
    const gltfLoader = new GLTFLoader();
    for (const name of MODEL_NAMES) {
      tasks.push(new Promise((resolve) => {
        gltfLoader.load(
          `assets/models/${name}/${name}.gltf`,
          (gltf) => {
            gltf.scene.traverse((o) => {
              if (o.isMesh) {
                o.castShadow = true;
                o.receiveShadow = true;
                if (o.material) o.material.envMapIntensity = 1.0;
              }
            });
            this._gltf[name] = gltf.scene;
            resolve();
          },
          undefined,
          () => resolve() // failure just disables the feature
        );
      }).then(() => tick(`model ${name}`)));
    }

    // --- HDR environment ------------------------------------------------------
    tasks.push(new Promise((resolve) => {
      new RGBELoader().load(
        `assets/env/sky_${Q.hdrRes}.hdr`,
        (tex) => {
          tex.mapping = THREE.EquirectangularReflectionMapping;
          this._hdr = tex;
          resolve();
        },
        undefined,
        () => resolve()
      );
    }).then(() => tick('environment HDR')));

    await Promise.allSettled(tasks);
    report('assets ready');
  }

  // =========================================================================
  // BUILD — creates everything.
  // =========================================================================
  build() {
    const scene = this.ctx.scene;
    this._buildFog(scene);
    this._buildEnvironment(scene);
    this._buildSky();
    this._buildLights();
    this._buildTerrain();
    this._buildWater();
    this._buildClouds();
    this._buildRunestoneCircle();
    this._buildBraziers();
    this._buildBifrost();
    this._buildVegetation();
    this._buildRuins();
    this._buildSpawnPoints();
    this.altarPosition.set(0, this.getHeight(0, 0), 0);
  }

  // ----------------------------------------------------------------- fog ---
  _buildFog(scene) {
    // Blue-grey horizon tone matching the overcast HDR; darkens with storm.
    const horizon = new THREE.Color(0x4a5566);
    scene.fog = new THREE.FogExp2(horizon.getHex(), this._fogBaseDensity);
    this._fog = scene.fog;
    this._fogHorizonBase = horizon.clone();
  }

  // ------------------------------------------------- HDR environment map ---
  _buildEnvironment(scene) {
    if (!this._hdr) return; // shader sky fallback stays visible
    try {
      this._pmrem = new THREE.PMREMGenerator(this.ctx.renderer);
      const envRT = this._pmrem.fromEquirectangular(this._hdr);
      scene.environment = envRT.texture;
      scene.background = this._hdr;
      scene.backgroundIntensity = this._bgIntensityBase;
      scene.backgroundBlurriness = 0.0;
    } catch (e) {
      // PMREM failed — keep the procedural sky dome.
      scene.environment = null;
      scene.background = null;
    }
  }

  // ----------------------------------------------------------------- sky ---
  // Procedural gradient sky dome. Used as the fallback when the HDR fails,
  // and kept (hidden) so storm tinting logic always has a target.
  _buildSky() {
    const geo = new THREE.SphereGeometry(900, 32, 20);
    this._skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color(0x0b1020) },
        uHorizon: { value: new THREE.Color(0x4a5566) },
        uFlash: { value: 0 },
        uStorm: { value: 0 },
        uTime: { value: 0 }
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform float uFlash;
        uniform float uStorm;
        uniform float uTime;
        varying vec3 vDir;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        void main() {
          float t = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
          // Vertical gradient: horizon slate -> deep indigo top.
          vec3 col = mix(uHorizon, uTop, pow(t, 0.75));

          // Faint procedural stars in the upper sky, dimmed by storm.
          vec2 sp = vDir.xz / max(vDir.y, 0.05) * 40.0;
          float star = hash(floor(sp));
          star = step(0.994, star) * smoothstep(0.15, 0.5, vDir.y);
          float twinkle = 0.6 + 0.4 * sin(uTime * 2.0 + star * 90.0);
          col += vec3(0.8, 0.85, 1.0) * star * twinkle * (1.0 - uStorm * 0.7);

          // Lightning flash brightens the whole dome, stronger near top.
          col += vec3(0.75, 0.82, 1.0) * uFlash * (0.55 + 0.45 * t);

          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const sky = new THREE.Mesh(geo, this._skyMat);
    sky.name = 'sky';
    sky.frustumCulled = false;
    // When the HDR environment loaded, the real sky is scene.background.
    sky.visible = !this._hdr;
    this.ctx.scene.add(sky);
    this._sky = sky;
  }

  // --------------------------------------------------------------- lights ---
  _buildLights() {
    const scene = this.ctx.scene;

    // The HDR environment provides most ambient; hemisphere is a small fill.
    const hemiBase = this._hdr ? 0.3 : 0.6;
    this._hemiBase = hemiBase;
    this._hemi = new THREE.HemisphereLight(0x8899bb, 0x2a2a1a, hemiBase);
    scene.add(this._hemi);

    const ambBase = this._hdr ? 0.12 : 0.25;
    this._ambBase = ambBase;
    this._ambient = new THREE.AmbientLight(0x223344, ambBase);
    scene.add(this._ambient);

    // "Moon" directional light with shadows (kept for dramatic key light).
    this._moonBase = 1.4;
    this._moon = new THREE.DirectionalLight(0xcfd8ff, this._moonBase);
    this._moon.position.set(40, 70, 25);
    this._moon.castShadow = Q.shadows;
    this._moon.shadow.mapSize.set(Q.shadowMapSize, Q.shadowMapSize);
    this._moon.shadow.camera.left = -50;
    this._moon.shadow.camera.right = 50;
    this._moon.shadow.camera.top = 50;
    this._moon.shadow.camera.bottom = -50;
    this._moon.shadow.camera.near = 1;
    this._moon.shadow.camera.far = 220;
    this._moon.shadow.bias = -0.0008;
    scene.add(this._moon);
    scene.add(this._moon.target);
  }

  // ------------------------------------------------------------- terrain ---
  _buildTerrain() {
    const SIZE = 500;
    const SEGS = Q.terrainSegments;
    const geo = new THREE.PlaneGeometry(SIZE, SIZE, SEGS, SEGS);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const count = pos.count;
    const colors = new Float32Array(count * 3);
    // Per-vertex splat masks: x=path, y=forest floor, z=steep rock, w=snow.
    const masks = new Float32Array(count * 4);

    const grassA = new THREE.Color(0x3d5a2e);
    const grassB = new THREE.Color(0x55743a);
    const grassDry = new THREE.Color(0x6b6b3a);
    const dirt = new THREE.Color(0x4a3b2a);
    const rock = new THREE.Color(0x5c5f66);
    const snow = new THREE.Color(0xe8eef5);
    const mud = new THREE.Color(0x2e3a33);

    // First pass: displace vertices using getHeight (single source of truth).
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, this.getHeight(x, z));
    }
    geo.computeVertexNormals();

    const nrm = geo.attributes.normal;
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ny = nrm.getY(i);

      // --- splat masks ------------------------------------------------------
      // Dirt paths radiating from the arena.
      const pd = this._pathDistance(x, z);
      const pathMask = pd < PATH_WIDTH * 2.2
        ? (1 - smoothstep(PATH_WIDTH * 0.6, PATH_WIDTH * 2.2, pd))
        : 0;
      // Forest floor: patchy noise, stronger away from the open arena.
      const forestNoise = fbm2D(this.noise, x * 0.03 + 11, z * 0.03 - 4, 3) * 0.5 + 0.5;
      const forestMask = smoothstep(0.55, 0.8, forestNoise) * smoothstep(34, 48, Math.hypot(x, z));
      // Steep slopes -> rock.
      const rockMask = 1 - smoothstep(0.62, 0.78, ny);
      // Snow caps above height 18 on non-steep ground.
      const snowMask = y > 18 ? smoothstep(18, 24, y) * smoothstep(0.5, 0.75, ny) : 0;

      masks[i * 4] = pathMask;
      masks[i * 4 + 1] = forestMask;
      masks[i * 4 + 2] = rockMask;
      masks[i * 4 + 3] = snowMask;

      // --- vertex colors (fallback tint + subtle variation) ------------------
      const g = fbm2D(this.noiseB, x * 0.05 + 31, z * 0.05 - 17, 3) * 0.5 + 0.5;
      this._tmpC.copy(grassA).lerp(grassB, g);
      const dry = fbm2D(this.noise, x * 0.02 - 5, z * 0.02 + 9, 2) * 0.5 + 0.5;
      if (dry > 0.72) this._tmpC.lerp(grassDry, (dry - 0.72) * 2.2);
      if (pathMask > 0) this._tmpC.lerp(dirt, pathMask * 0.85);
      if (rockMask > 0) this._tmpC.lerp(rock, rockMask);
      if (snowMask > 0) this._tmpC.lerp(snow, snowMask);
      const ld = Math.hypot(x - LAKE_X, z - LAKE_Z);
      if (ld < LAKE_RADIUS + 3 && y < 0.4) this._tmpC.lerp(mud, 0.7);

      colors[i * 3] = this._tmpC.r;
      colors[i * 3 + 1] = this._tmpC.g;
      colors[i * 3 + 2] = this._tmpC.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aMask', new THREE.BufferAttribute(masks, 4));

    const T = this._tex;
    const hasPBR = T.aerial_grass_rock && T.aerial_grass_rock.diff &&
      T.forest_ground_04 && T.forest_ground_04.diff &&
      T.dark_rock && T.dark_rock.diff &&
      T.brown_mud_leaves_01 && T.brown_mud_leaves_01.diff;

    let mat;
    if (hasPBR) {
      mat = this._makeTerrainPBRMaterial();
    } else {
      // Fallback: vertex-colored standard material (original look).
      mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.95,
        metalness: 0.0
      });
    }
    const terrain = new THREE.Mesh(geo, mat);
    terrain.receiveShadow = true;
    terrain.name = 'terrain';
    this.ctx.scene.add(terrain);
    this._terrain = terrain;
  }

  // PBR splat material: grass / forest floor / mud paths / rock / snow layers
  // blended per-vertex, world-space UVs (no visible tiling thanks to macro
  // variation + per-layer noise offsets), blended normals and roughness.
  _makeTerrainPBRMaterial() {
    const T = this._tex;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, // subtle tint variation on top of the textures
      roughness: 1.0,
      metalness: 0.0
    });

    const uniforms = {
      tGrassDiff: { value: T.aerial_grass_rock.diff },
      tGrassNor: { value: T.aerial_grass_rock.nor || T.aerial_grass_rock.diff },
      tGrassRough: { value: T.aerial_grass_rock.rough },
      tForestDiff: { value: T.forest_ground_04.diff },
      tForestNor: { value: T.forest_ground_04.nor || T.forest_ground_04.diff },
      tForestRough: { value: T.forest_ground_04.rough },
      tMudDiff: { value: T.brown_mud_leaves_01.diff },
      tMudNor: { value: T.brown_mud_leaves_01.nor || T.brown_mud_leaves_01.diff },
      tMudRough: { value: T.brown_mud_leaves_01.rough },
      tRockDiff: { value: T.dark_rock.diff },
      tRockNor: { value: T.dark_rock.nor || T.dark_rock.diff },
      tRockRough: { value: T.dark_rock.rough }
    };

    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);

      shader.vertexShader =
        'attribute vec4 aMask;\nvarying vec4 vMask;\nvarying vec3 vWorldPos;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vMask = aMask;
           vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );

      shader.fragmentShader =
        `uniform sampler2D tGrassDiff;
         uniform sampler2D tGrassNor;
         uniform sampler2D tGrassRough;
         uniform sampler2D tForestDiff;
         uniform sampler2D tForestNor;
         uniform sampler2D tForestRough;
         uniform sampler2D tMudDiff;
         uniform sampler2D tMudNor;
         uniform sampler2D tMudRough;
         uniform sampler2D tRockDiff;
         uniform sampler2D tRockNor;
         uniform sampler2D tRockRough;
         varying vec4 vMask;
         varying vec3 vWorldPos;

         float tHash(vec2 p) {
           return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
         }
         float tNoise(vec2 p) {
           vec2 i = floor(p);
           vec2 f = fract(p);
           f = f * f * (3.0 - 2.0 * f);
           float a = tHash(i);
           float b = tHash(i + vec2(1.0, 0.0));
           float c = tHash(i + vec2(0.0, 1.0));
           float d = tHash(i + vec2(1.0, 1.0));
           return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
         }
         float tFbm(vec2 p) {
           float v = 0.0;
           float amp = 0.5;
           for (int i = 0; i < 3; i++) {
             v += tNoise(p) * amp;
             p *= 2.13;
             amp *= 0.5;
           }
           return v;
         }
        ` +
        shader.fragmentShader;

      // Diffuse splat blend (replaces the standard map_fragment chunk).
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
        // World-space UVs: each layer tiles at its own physical scale.
        vec2 uvGrass  = vWorldPos.xz / 12.0;
        vec2 uvForest = vWorldPos.xz / 4.0;
        vec2 uvMud    = vWorldPos.xz / 6.0;
        vec2 uvRock   = vWorldPos.xz / 8.0;

        // Per-layer noise offsets kill any residual tiling alignment.
        vec2 offGrass  = vec2(tFbm(vWorldPos.xz * 0.021), tFbm(vWorldPos.xz * 0.021 + 37.0)) * 0.35;
        vec2 offForest = vec2(tFbm(vWorldPos.xz * 0.05 + 11.0), tFbm(vWorldPos.xz * 0.05 + 71.0)) * 0.2;
        vec2 offMud    = vec2(tFbm(vWorldPos.xz * 0.04 + 23.0), tFbm(vWorldPos.xz * 0.04 + 91.0)) * 0.25;
        vec2 offRock   = vec2(tFbm(vWorldPos.xz * 0.03 + 47.0), tFbm(vWorldPos.xz * 0.03 + 13.0)) * 0.3;

        vec3 dGrass  = texture2D(tGrassDiff,  uvGrass  + offGrass).rgb;
        vec3 dForest = texture2D(tForestDiff, uvForest + offForest).rgb;
        vec3 dMud    = texture2D(tMudDiff,    uvMud    + offMud).rgb;
        vec3 dRock   = texture2D(tRockDiff,   uvRock   + offRock).rgb;
        // Snow = rock texture tinted blue-white.
        vec3 dSnow   = clamp(dRock * vec3(2.4, 2.5, 2.8), 0.0, 1.0);

        // Layer weights from the CPU-computed masks.
        float wRock  = vMask.z;
        float wSnow  = vMask.w;
        float wPath  = vMask.x;
        float wForest = vMask.y * (1.0 - wPath) * (1.0 - wRock) * (1.0 - wSnow);
        float wMud   = 0.0; // lake shore handled by vertex color mud tint
        float wGrass = max(0.0, 1.0 - wRock - wSnow - wPath - wForest);
        float wSum = max(0.0001, wGrass + wForest + wPath + wRock + wSnow);

        vec3 splat = (dGrass * wGrass + dForest * wForest + dMud * wPath +
                      dRock * wRock + dSnow * wSnow) / wSum;

        // Macro variation: large-scale noise darkening/lightening kills tiling.
        float macro = tFbm(vWorldPos.xz * 0.008 + 5.0);
        splat *= mix(0.72, 1.18, macro);

        // Fine detail noise so repeated texels never read as identical.
        float micro = tNoise(vWorldPos.xz * 1.7);
        splat *= 0.94 + 0.12 * micro;

        diffuseColor.rgb *= splat;
        `
      );

      // Blended tangent-space normals (terrain is mostly flat: tangent = +X,
      // bitangent = +Z, so world normal = (n.x, n.z, n.y)).
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        `
        {
          vec3 nG = texture2D(tGrassNor,  uvGrass  + offGrass).rgb  * 2.0 - 1.0;
          vec3 nF = texture2D(tForestNor, uvForest + offForest).rgb * 2.0 - 1.0;
          vec3 nM = texture2D(tMudNor,    uvMud    + offMud).rgb    * 2.0 - 1.0;
          vec3 nR = texture2D(tRockNor,   uvRock   + offRock).rgb   * 2.0 - 1.0;
          vec3 tn = nG * wGrass + nF * wForest + nM * wPath + nR * (wRock + wSnow);
          tn.z += 1.0; // keep the normal pointing away from the surface
          normal = normalize(vec3(tn.x, tn.z, tn.y));
        }
        `
      );

      // Blended roughness (snow gets low roughness -> icy sheen).
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `
        float roughFactor =
          texture2D(tGrassRough,  uvGrass  + offGrass).r  * wGrass +
          texture2D(tForestRough, uvForest + offForest).r * wForest +
          texture2D(tMudRough,    uvMud    + offMud).r    * wPath +
          texture2D(tRockRough,   uvRock   + offRock).r    * wRock +
          0.35 * wSnow;
        roughnessFactor = clamp(roughFactor, 0.05, 1.0);
        `
      );
    };

    return mat;
  }

  // --------------------------------------------------------------- water ---
  _buildWater() {
    const geo = new THREE.PlaneGeometry(LAKE_RADIUS * 2.6, LAKE_RADIUS * 2.6, 48, 48);
    geo.rotateX(-Math.PI / 2);

    this._waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(0x0a2430) },
        uShallow: { value: new THREE.Color(0x1d4a52) },
        uSky: { value: new THREE.Color(0x4a5566) },
        uFlash: { value: 0 }
      },
      vertexShader: `
        uniform float uTime;
        varying vec2 vUv;
        varying float vWave;
        varying vec3 vWorld;
        void main() {
          vUv = uv;
          vec3 p = position;
          float w = sin(p.x * 0.8 + uTime * 1.4) * 0.06
                  + sin(p.y * 1.1 - uTime * 1.1) * 0.05
                  + sin((p.x + p.y) * 0.5 + uTime * 0.7) * 0.04;
          p.z += w;
          vWave = w;
          vec4 wp = modelMatrix * vec4(p, 1.0);
          vWorld = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uDeep;
        uniform vec3 uShallow;
        uniform vec3 uSky;
        uniform float uFlash;
        uniform float uTime;
        varying vec2 vUv;
        varying float vWave;
        varying vec3 vWorld;
        void main() {
          // Radial depth tint: darker toward lake center.
          vec2 c = vUv - 0.5;
          float edge = smoothstep(0.5, 0.28, length(c));
          vec3 col = mix(uShallow, uDeep, edge);

          // Fake specular glints from wave crests.
          float glint = smoothstep(0.08, 0.14, vWave);
          col += vec3(0.5, 0.65, 0.75) * glint * 0.6;

          // Sky reflection tint + lightning flash.
          col = mix(col, uSky, 0.25);
          col += vec3(0.7, 0.8, 1.0) * uFlash * 0.5;

          // Soft fade at the plane border so the lake edge blends into shore.
          float border = smoothstep(0.5, 0.42, max(abs(c.x), abs(c.y)));
          gl_FragColor = vec4(col, 0.85 * border);
        }
      `
    });

    const water = new THREE.Mesh(geo, this._waterMat);
    water.position.set(LAKE_X, -1.0, LAKE_Z);
    water.name = 'water';
    water.renderOrder = 1;
    this.ctx.scene.add(water);
    this._water = water;
  }

  // -------------------------------------------------------------- clouds ---
  _buildClouds() {
    const tex = makeCanvasTexture(256, 128, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      const rnd = mulberry32(WORLD_SEED + 55);
      // Cluster of soft radial blobs forming a cloud silhouette.
      for (let i = 0; i < 26; i++) {
        const cx = w * (0.15 + rnd() * 0.7);
        const cy = h * (0.35 + rnd() * 0.35);
        const r = 18 + rnd() * 34;
        const g = c.createRadialGradient(cx, cy, 0, cx, cy, r);
        const a = 0.10 + rnd() * 0.12;
        g.addColorStop(0, `rgba(70, 76, 92, ${a})`);
        g.addColorStop(1, 'rgba(70, 76, 92, 0)');
        c.fillStyle = g;
        c.beginPath();
        c.arc(cx, cy, r, 0, Math.PI * 2);
        c.fill();
      }
    });

    const rnd = this.rng;
    for (let i = 0; i < 40; i++) {
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        opacity: 0.55 + rnd() * 0.3,
        color: new THREE.Color().setHSL(0.62, 0.12, 0.32 + rnd() * 0.12)
      });
      const s = new THREE.Sprite(mat);
      const ang = rnd() * Math.PI * 2;
      const dist = 60 + rnd() * 320;
      s.position.set(Math.cos(ang) * dist, 90 + rnd() * 50, Math.sin(ang) * dist);
      const scale = 60 + rnd() * 90;
      s.scale.set(scale, scale * 0.45, 1);
      s.name = 'cloud';
      this.ctx.scene.add(s);
      this._clouds.push({
        sprite: s,
        speed: 0.6 + rnd() * 1.2,
        rotSpeed: (rnd() - 0.5) * 0.01,
        baseOpacity: mat.opacity
      });
    }
  }

  // ------------------------------------------------- runestone circle -----
  _makeStoneTexture(seedOffset, withRunes) {
    return makeCanvasTexture(256, 512, (c, w, h) => {
      const rnd = mulberry32(WORLD_SEED + seedOffset);
      // Base stone.
      c.fillStyle = '#6a6f78';
      c.fillRect(0, 0, w, h);
      // Speckles / weathering.
      for (let i = 0; i < 900; i++) {
        const v = 90 + rnd() * 60;
        c.fillStyle = `rgba(${v}, ${v + 4}, ${v + 10}, ${0.15 + rnd() * 0.2})`;
        const s = 1 + rnd() * 4;
        c.fillRect(rnd() * w, rnd() * h, s, s);
      }
      // Cracks.
      c.strokeStyle = 'rgba(40, 42, 48, 0.5)';
      c.lineWidth = 1.5;
      for (let i = 0; i < 7; i++) {
        c.beginPath();
        let x = rnd() * w;
        let y = rnd() * h;
        c.moveTo(x, y);
        for (let j = 0; j < 6; j++) {
          x += (rnd() - 0.5) * 40;
          y += rnd() * 40;
          c.lineTo(x, y);
        }
        c.stroke();
      }
      if (withRunes) {
        // Elder Futhark runes carved down the stone.
        const runes = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃ';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = '42px serif';
        const n = 6;
        for (let i = 0; i < n; i++) {
          const ch = runes[Math.floor(rnd() * runes.length)];
          const x = w * 0.5 + (rnd() - 0.5) * 30;
          const y = h * (0.12 + (i / n) * 0.78);
          // Carved shadow.
          c.fillStyle = 'rgba(20, 22, 30, 0.9)';
          c.fillText(ch, x + 2, y + 2);
          // Glowing rune (this canvas doubles as emissiveMap below).
          c.fillStyle = '#9fd8ff';
          c.fillText(ch, x, y);
        }
      }
    });
  }

  _makeRuneEmissiveTexture(seedOffset) {
    // Black background with only the glowing runes — used as emissiveMap.
    return makeCanvasTexture(256, 512, (c, w, h) => {
      const rnd = mulberry32(WORLD_SEED + seedOffset);
      c.fillStyle = '#000000';
      c.fillRect(0, 0, w, h);
      const runes = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃ';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = '42px serif';
      const n = 6;
      for (let i = 0; i < n; i++) {
        const ch = runes[Math.floor(rnd() * runes.length)];
        const x = w * 0.5 + (rnd() - 0.5) * 30;
        const y = h * (0.12 + (i / n) * 0.78);
        c.fillStyle = '#bfe6ff';
        c.fillText(ch, x, y);
      }
    });
  }

  _jitterBoxGeometry(w, hgt, d, amount, seed) {
    const geo = new THREE.BoxGeometry(w, hgt, d, 3, 5, 3);
    const pos = geo.attributes.position;
    const rnd = mulberry32(seed);
    for (let i = 0; i < pos.count; i++) {
      pos.setX(i, pos.getX(i) + (rnd() - 0.5) * amount);
      pos.setY(i, pos.getY(i) + (rnd() - 0.5) * amount * 0.6);
      pos.setZ(i, pos.getZ(i) + (rnd() - 0.5) * amount);
    }
    geo.computeVertexNormals();
    return geo;
  }

  // dark_rock_02 PBR maps for runestones/altar (optional — falls back to the
  // canvas stone texture tint).
  _stonePBRMaps() {
    const set = this._tex.dark_rock_02;
    if (!set || !set.diff) return null;
    return set;
  }

  _buildRunestoneCircle() {
    const scene = this.ctx.scene;
    const group = new THREE.Group();
    group.name = 'runestoneCircle';
    scene.add(group);

    const RING_R = 22;
    const STONE_COUNT = 12;
    const pbr = this._stonePBRMaps();

    for (let i = 0; i < STONE_COUNT; i++) {
      const ang = (i / STONE_COUNT) * Math.PI * 2;
      const x = Math.cos(ang) * RING_R;
      const z = Math.sin(ang) * RING_R;
      const groundY = this.getHeight(x, z);

      const stoneH = 3.6 + this.rng() * 0.9;
      const stoneW = 1.1 + this.rng() * 0.5;
      const stoneD = 0.6 + this.rng() * 0.25;
      const geo = this._jitterBoxGeometry(stoneW, stoneH, stoneD, 0.22, WORLD_SEED + 100 + i);

      const emTex = this._makeRuneEmissiveTexture(100 + i);
      const mat = new THREE.MeshStandardMaterial({
        emissiveMap: emTex,
        emissive: new THREE.Color(0x66aaff),
        // HDR-bright so bloom picks the runes up.
        emissiveIntensity: 3.5,
        roughness: 0.92,
        metalness: 0.05
      });
      if (pbr) {
        // Photo-scanned dark stone as the base; canvas runes still glow.
        const mk = (t) => {
          if (!t) return null;
          const c = t.clone();
          c.wrapS = THREE.RepeatWrapping;
          c.wrapT = THREE.RepeatWrapping;
          c.repeat.set(0.5, 1.2);
          c.needsUpdate = true;
          return c;
        };
        mat.map = mk(pbr.diff);
        mat.normalMap = mk(pbr.nor);
        mat.normalScale = new THREE.Vector2(0.8, 0.8);
        mat.roughnessMap = mk(pbr.rough);
        mat.color = new THREE.Color(0x9aa0ab); // tint the scan toward slate
      } else {
        mat.map = this._makeStoneTexture(100 + i, true);
      }
      const stone = new THREE.Mesh(geo, mat);
      stone.position.set(x, groundY + stoneH / 2 - 0.25, z);
      // Face the center, with slight random tilt for age.
      stone.rotation.y = -ang + Math.PI / 2;
      stone.rotation.z = (this.rng() - 0.5) * 0.08;
      stone.rotation.x = (this.rng() - 0.5) * 0.06;
      stone.castShadow = true;
      stone.receiveShadow = true;
      group.add(stone);

      this.colliders.push({ x, z, r: 1.1 });
    }

    // ---------------------------------------------------------- altar ----
    const altar = new THREE.Group();
    const altarY = this.getHeight(0, 0);
    altar.position.set(0, altarY, 0);
    group.add(altar);

    const slabMat = new THREE.MeshStandardMaterial({
      color: pbr ? 0x8b919c : 0x777c85,
      roughness: 0.9
    });
    if (pbr) {
      const mk = (t) => {
        if (!t) return null;
        const c = t.clone();
        c.wrapS = THREE.RepeatWrapping;
        c.wrapT = THREE.RepeatWrapping;
        c.repeat.set(1.5, 1.5);
        c.needsUpdate = true;
        return c;
      };
      slabMat.map = mk(pbr.diff);
      slabMat.normalMap = mk(pbr.nor);
      slabMat.normalScale = new THREE.Vector2(0.7, 0.7);
      slabMat.roughnessMap = mk(pbr.rough);
    }
    const slabSizes = [
      [5.2, 0.5, 5.2],
      [4.2, 0.45, 4.2],
      [3.2, 0.4, 3.2],
      [2.3, 0.55, 2.3]
    ];
    let sy = 0;
    for (let i = 0; i < slabSizes.length; i++) {
      const [sw, sh, sd] = slabSizes[i];
      const g = this._jitterBoxGeometry(sw, sh, sd, 0.1, WORLD_SEED + 200 + i);
      const m = new THREE.Mesh(g, slabMat);
      m.position.y = sy + sh / 2;
      m.rotation.y = i * 0.22;
      m.castShadow = true;
      m.receiveShadow = true;
      altar.add(m);
      sy += sh;
    }

    // Glowing rune disk on top of the altar (HDR-bright for bloom).
    const diskTex = makeCanvasTexture(256, 256, (c, w, h) => {
      c.fillStyle = '#0a0e18';
      c.fillRect(0, 0, w, h);
      const runes = 'ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛗᛚᛜᛞᛟ';
      c.strokeStyle = '#7fc4ff';
      c.lineWidth = 4;
      c.beginPath();
      c.arc(w / 2, h / 2, w * 0.42, 0, Math.PI * 2);
      c.stroke();
      c.beginPath();
      c.arc(w / 2, h / 2, w * 0.30, 0, Math.PI * 2);
      c.stroke();
      c.fillStyle = '#aee0ff';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.font = '22px serif';
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        const rx = w / 2 + Math.cos(a) * w * 0.36;
        const ry = h / 2 + Math.sin(a) * w * 0.36;
        c.save();
        c.translate(rx, ry);
        c.rotate(a + Math.PI / 2);
        c.fillText(runes[i % runes.length], 0, 0);
        c.restore();
      }
    });
    const diskMat = new THREE.MeshStandardMaterial({
      map: diskTex,
      emissiveMap: diskTex,
      emissive: new THREE.Color(0x66aaff),
      emissiveIntensity: 3.2,
      roughness: 0.6
    });
    const disk = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.0, 0.08, 32), diskMat);
    disk.position.y = sy + 0.04;
    altar.add(disk);
    this._runeDisc = disk;

    // Floating Valknut: three interlocked triangle frames, emissive gold HDR.
    const valknut = new THREE.Group();
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd4a945,
      emissive: new THREE.Color(0xffc94d),
      emissiveIntensity: 3.0,
      metalness: 0.8,
      roughness: 0.35
    });
    const barGeo = new THREE.BoxGeometry(0.9, 0.07, 0.07);
    for (let t = 0; t < 3; t++) {
      const tri = new THREE.Group();
      const size = 0.55;
      const off = t * 0.16;
      for (let e = 0; e < 3; e++) {
        const a0 = (e / 3) * Math.PI * 2 + Math.PI / 2;
        const a1 = ((e + 1) / 3) * Math.PI * 2 + Math.PI / 2;
        const x0 = Math.cos(a0) * size;
        const y0 = Math.sin(a0) * size;
        const x1 = Math.cos(a1) * size;
        const y1 = Math.sin(a1) * size;
        const bar = new THREE.Mesh(barGeo, goldMat);
        bar.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0);
        bar.rotation.z = Math.atan2(y1 - y0, x1 - x0);
        bar.scale.x = Math.hypot(x1 - x0, y1 - y0) / 0.9;
        tri.add(bar);
      }
      tri.position.set(Math.cos(t * 2.094) * off, Math.sin(t * 2.094) * off, 0);
      valknut.add(tri);
    }
    valknut.position.y = sy + 1.6;
    altar.add(valknut);
    this._valknut = valknut;

    // Altar point glow (counts toward Q.maxPointLights; braziers may drop one
    // on low tier — see _buildBraziers).
    const altarLight = new THREE.PointLight(0x66aaff, 1.2, 18, 2);
    altarLight.position.set(0, sy + 1.8, 0);
    altar.add(altarLight);
    this._altarLight = altarLight;

    this.colliders.push({ x: 0, z: 0, r: 3.0 });
  }

  // ------------------------------------------------------------ braziers ---
  // Stone fire pit model (scaled ×1.3) under the fire effect when available;
  // procedural iron tripod otherwise. Fire + flickering PointLight always.
  _buildBraziers() {
    const scene = this.ctx.scene;
    const fireTex = makeCanvasTexture(64, 128, (c, w, h) => {
      const g = c.createLinearGradient(0, h, 0, 0);
      g.addColorStop(0, 'rgba(255, 120, 20, 0.9)');
      g.addColorStop(0.5, 'rgba(255, 180, 60, 0.55)');
      g.addColorStop(1, 'rgba(255, 220, 120, 0)');
      c.fillStyle = g;
      c.beginPath();
      c.moveTo(w * 0.5, 0);
      c.bezierCurveTo(w, h * 0.45, w * 0.85, h, w * 0.5, h);
      c.bezierCurveTo(w * 0.15, h, 0, h * 0.45, w * 0.5, 0);
      c.fill();
    });

    // How many fire lights can we afford? Braziers want 4, altar uses 1.
    const maxLights = Q.maxPointLights;
    const fireLightCount = Math.max(1, Math.min(4, maxLights - 1));

    const angles = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];
    for (let i = 0; i < angles.length; i++) {
      const a = angles[i];
      const x = Math.cos(a) * 26;
      const z = Math.sin(a) * 26;
      const gy = this.getHeight(x, z);

      const b = new THREE.Group();
      b.position.set(x, gy, z);
      scene.add(b);

      const pit = this._gltf.stone_fire_pit;
      let fireY;
      if (pit) {
        // Photo-scanned stone fire pit, scaled ×1.3 (~1.9 m wide, 0.5 m tall).
        const clone = pit.clone(true);
        clone.scale.setScalar(1.3);
        clone.position.y = 0.12; // sink slightly into the ground
        b.add(clone);
        fireY = 0.45;
      } else {
        // Fallback: iron tripod brazier.
        const ironMat = new THREE.MeshStandardMaterial({ color: 0x2e2e33, roughness: 0.55, metalness: 0.85 });
        for (let l = 0; l < 3; l++) {
          const la = (l / 3) * Math.PI * 2;
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 1.5, 6), ironMat);
          leg.position.set(Math.cos(la) * 0.35, 0.72, Math.sin(la) * 0.35);
          leg.rotation.z = Math.cos(la) * 0.28;
          leg.rotation.x = -Math.sin(la) * 0.28;
          leg.castShadow = true;
          b.add(leg);
        }
        const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.3, 0.45, 12, 1, true), ironMat);
        bowl.position.y = 1.55;
        bowl.castShadow = true;
        b.add(bowl);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.05, 8, 16), ironMat);
        rim.position.y = 1.78;
        rim.rotation.x = Math.PI / 2;
        b.add(rim);
        fireY = 1.62;
      }

      // Coal bed (emissive, flickers with the fire).
      const coals = new THREE.Mesh(
        new THREE.SphereGeometry(pit ? 0.5 : 0.42, 10, 6),
        new THREE.MeshStandardMaterial({ color: 0x1a0d05, emissive: 0xff5500, emissiveIntensity: 0.8, roughness: 1 })
      );
      coals.scale.y = 0.4;
      coals.position.y = fireY;
      b.add(coals);

      // Animated fire: additive cone sprites that flicker.
      const flames = [];
      for (let f = 0; f < 3; f++) {
        const fmat = new THREE.SpriteMaterial({
          map: fireTex,
          color: 0xffaa33,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const fl = new THREE.Sprite(fmat);
        fl.position.y = fireY + 0.5 + f * 0.18;
        fl.scale.set(0.7 - f * 0.15, 1.1 - f * 0.2, 1);
        b.add(fl);
        flames.push(fl);
      }

      // Point light (orange, flickering) — only on the first N braziers so the
      // total stays within Q.maxPointLights (altar light is the extra one).
      let light = null;
      if (i < fireLightCount) {
        light = new THREE.PointLight(0xff8830, 2.2, 22, 2);
        light.position.set(0, fireY + 0.7, 0);
        b.add(light);
      }

      this.colliders.push({ x, z, r: pit ? 1.1 : 0.8 });
      this._braziers.push({ group: b, flames, light, coals, seed: this.rng() * 100, fireY });
    }
  }

  // ------------------------------------------------------------- Bifröst ---
  _buildBifrost() {
    // Huge translucent rainbow arc from the sky down near the circle edge.
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-260, 210, -420),
      new THREE.Vector3(-140, 160, -260),
      new THREE.Vector3(-40, 90, -120),
      new THREE.Vector3(10, 34, -55),
      new THREE.Vector3(0, 6, -30)
    ]);
    const geo = new THREE.TubeGeometry(curve, 96, 7, 12, false);

    this._bifrostMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.5 }
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        varying vec2 vUv;
        vec3 hue(float h) {
          vec3 p = abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0;
          return clamp(p, 0.0, 1.0);
        }
        void main() {
          // Flowing rainbow bands along the tube length.
          float band = fract(vUv.x * 2.0 - uTime * 0.05 + vUv.y);
          vec3 col = hue(band) * 0.85 + 0.15;
          // Fade at both ends and soft edges across the tube.
          float ends = smoothstep(0.0, 0.12, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
          float edge = sin(vUv.y * 3.14159);
          float a = uOpacity * ends * (0.35 + 0.65 * edge);
          // HDR-bright output so bloom makes the bridge glow.
          gl_FragColor = vec4(col * a * 2.2, a);
        }
      `
    });

    const bridge = new THREE.Mesh(geo, this._bifrostMat);
    bridge.name = 'bifrost';
    bridge.renderOrder = 2;
    this.ctx.scene.add(bridge);
  }

  // ---------------------------------------------------------- vegetation ---
  _buildVegetation() {
    this._buildTrees();
    this._buildRocks();
    this._buildFerns();
    this._buildStumps();
    this._buildGrass();
  }

  _barkMaps() {
    const set = this._tex.bark_brown_02;
    if (!set || !set.diff) return null;
    return set;
  }

  _cloneTex(t, rx, ry) {
    if (!t) return null;
    const c = t.clone();
    c.wrapS = THREE.RepeatWrapping;
    c.wrapT = THREE.RepeatWrapping;
    c.repeat.set(rx, ry);
    c.needsUpdate = true;
    return c;
  }

  _buildTrees() {
    const scene = this.ctx.scene;
    const COUNT = Q.treeCount;
    const rnd = this.rng;

    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.28, 2.2, 6);
    trunkGeo.translate(0, 1.1, 0);
    const cone1Geo = new THREE.ConeGeometry(1.5, 2.4, 7);
    cone1Geo.translate(0, 2.9, 0);
    const cone2Geo = new THREE.ConeGeometry(1.15, 2.1, 7);
    cone2Geo.translate(0, 4.2, 0);
    const cone3Geo = new THREE.ConeGeometry(0.75, 1.8, 7);
    cone3Geo.translate(0, 5.4, 0);

    // Bark PBR on trunks when available.
    const bark = this._barkMaps();
    const trunkMat = new THREE.MeshStandardMaterial({
      color: bark ? 0x8a7358 : 0x4a3524,
      roughness: 0.95
    });
    if (bark) {
      trunkMat.map = this._cloneTex(bark.diff, 1, 2);
      trunkMat.normalMap = this._cloneTex(bark.nor, 1, 2);
      trunkMat.normalScale = new THREE.Vector2(1.0, 1.0);
      trunkMat.roughnessMap = this._cloneTex(bark.rough, 1, 2);
    }
    // Darker, natural needle green with per-instance hue variance.
    const foliageMat = new THREE.MeshStandardMaterial({ color: 0x16301b, roughness: 0.9 });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, COUNT);
    const c1 = new THREE.InstancedMesh(cone1Geo, foliageMat, COUNT);
    const c2 = new THREE.InstancedMesh(cone2Geo, foliageMat, COUNT);
    const c3 = new THREE.InstancedMesh(cone3Geo, foliageMat, COUNT);
    trunks.castShadow = true;
    c1.castShadow = true;
    c2.castShadow = true;
    c3.castShadow = true;
    trunks.name = 'treeTrunks';
    c1.name = 'treeFoliage1';
    c2.name = 'treeFoliage2';
    c3.name = 'treeFoliage3';

    const foliageColor = new THREE.Color();
    let placed = 0;
    let attempts = 0;
    while (placed < COUNT && attempts < COUNT * 20) {
      attempts++;
      const ang = rnd() * Math.PI * 2;
      const dist = 40 + rnd() * 65; // r 40..105
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      if (this._inLake(x, z, 6)) continue;
      if (this._pathDistance(x, z) < PATH_WIDTH + 2) continue;
      if (this._hitsCollider(x, z, 3)) continue;
      const y = this.getHeight(x, z);
      if (y > 16) continue; // no trees on high mountains

      const s = 0.8 + rnd() * 0.9;
      const rot = rnd() * Math.PI * 2;
      this._tmpE.set(0, rot, 0);
      this._tmpQ.setFromEuler(this._tmpE);
      this._tmpS.set(s, s * (0.85 + rnd() * 0.35), s);
      this._tmpV1.set(x, y - 0.1, z);
      this._tmpM.compose(this._tmpV1, this._tmpQ, this._tmpS);

      trunks.setMatrixAt(placed, this._tmpM);
      c1.setMatrixAt(placed, this._tmpM);
      c2.setMatrixAt(placed, this._tmpM);
      c3.setMatrixAt(placed, this._tmpM);

      // Slight per-tree hue/lightness variance in the needle green.
      foliageColor.setHSL(0.33 + rnd() * 0.05, 0.4 + rnd() * 0.18, 0.10 + rnd() * 0.07);
      c1.setColorAt(placed, foliageColor);
      c2.setColorAt(placed, foliageColor.clone().offsetHSL(0, 0, 0.02));
      c3.setColorAt(placed, foliageColor.clone().offsetHSL(0, 0, 0.045));

      // Collider for the trunk.
      this.colliders.push({ x, z, r: 0.45 * s });
      placed++;
    }
    trunks.count = placed;
    c1.count = placed;
    c2.count = placed;
    c3.count = placed;
    trunks.instanceMatrix.needsUpdate = true;
    c1.instanceMatrix.needsUpdate = true;
    c2.instanceMatrix.needsUpdate = true;
    c3.instanceMatrix.needsUpdate = true;
    if (c1.instanceColor) c1.instanceColor.needsUpdate = true;
    if (c2.instanceColor) c2.instanceColor.needsUpdate = true;
    if (c3.instanceColor) c3.instanceColor.needsUpdate = true;

    scene.add(trunks, c1, c2, c3);
    this._trees = { trunks, c1, c2, c3 };
  }

  // Photo-scanned rocks: one InstancedMesh per unique geometry (rock_07 +
  // the six mossy rocks), Q.rockModelCount total. Falls back to instanced
  // dodecahedrons when the models failed to load.
  _buildRocks() {
    const scene = this.ctx.scene;
    const TOTAL = Q.rockModelCount;
    const rnd = this.rng;

    // Collect unique rock geometries + their photo-scanned source materials.
    // The scan materials carry the real color (map/normal/roughness/AO), so
    // they must be kept and cloned per InstancedMesh — never replaced with a
    // blank white material.
    const geos = [];
    const rock07 = this._gltf.rock_07;
    if (rock07) {
      // rock_07 is exported in decimeters (bbox ~0.3 m); ×9 brings it to a
      // real-world ~2.7 m boulder before the per-instance scale variance.
      rock07.traverse((o) => {
        if (o.isMesh) geos.push({ geo: o.geometry, mat: o.material, baseScale: 9.0 });
      });
    }
    const mossSet = this._gltf.rock_moss_set_01;
    if (mossSet) {
      // Each child mesh is one mossy rock, already at real-world scale (~2 m).
      mossSet.traverse((o) => {
        if (o.isMesh) geos.push({ geo: o.geometry, mat: o.material, baseScale: 1.0 });
      });
    }

    if (geos.length === 0) {
      // Fallback: procedural dodecahedron rocks (original look).
      const COUNT = 180;
      const geo = new THREE.DodecahedronGeometry(1, 0);
      const mat = new THREE.MeshStandardMaterial({ color: 0x666a72, roughness: 0.95, flatShading: true });
      const rocks = new THREE.InstancedMesh(geo, mat, COUNT);
      rocks.castShadow = true;
      rocks.receiveShadow = true;
      rocks.name = 'rocks';
      const rockColor = new THREE.Color();
      let placed = 0;
      let attempts = 0;
      while (placed < COUNT && attempts < COUNT * 20) {
        attempts++;
        const ang = rnd() * Math.PI * 2;
        const dist = 8 + rnd() * 95;
        const x = Math.cos(ang) * dist;
        const z = Math.sin(ang) * dist;
        if (this._inLake(x, z, 1)) continue;
        if (this._hitsCollider(x, z, 2)) continue;
        const y = this.getHeight(x, z);
        const s = 0.3 + rnd() * rnd() * 2.2;
        this._tmpE.set(rnd() * 0.6, rnd() * Math.PI * 2, rnd() * 0.6);
        this._tmpQ.setFromEuler(this._tmpE);
        this._tmpS.set(s * (0.8 + rnd() * 0.5), s * (0.45 + rnd() * 0.3), s * (0.8 + rnd() * 0.5));
        this._tmpV1.set(x, y + s * 0.15, z);
        this._tmpM.compose(this._tmpV1, this._tmpQ, this._tmpS);
        rocks.setMatrixAt(placed, this._tmpM);
        const v = 0.35 + rnd() * 0.25;
        rockColor.setRGB(v, v * 1.02, v * 1.1);
        rocks.setColorAt(placed, rockColor);
        if (s > 1.1) this.colliders.push({ x, z, r: s * 0.85 });
        placed++;
      }
      rocks.count = placed;
      rocks.instanceMatrix.needsUpdate = true;
      if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
      scene.add(rocks);
      this._rocks = rocks;
      return;
    }

    // Distribute the budget across the unique geometries.
    const perGeo = Math.max(1, Math.floor(TOTAL / geos.length));
    const rockColor = new THREE.Color();
    const meshes = [];
    for (let gi = 0; gi < geos.length; gi++) {
      const { geo, mat: srcMat, baseScale } = geos[gi];
      // Real horizontal footprint of this rock geometry (model units), used to
      // size colliders to what is actually visible.
      if (!geo.boundingBox) geo.computeBoundingBox();
      const bb = geo.boundingBox;
      const footR = ((bb.max.x - bb.min.x) + (bb.max.z - bb.min.z)) * 0.25;
      const count = Math.min(perGeo, TOTAL - meshes.reduce((a, m) => a + m.count, 0));
      if (count <= 0) break;
      // Clone the photo-scanned material so its maps (base color, normal,
      // roughness/metalness ORM, AO) survive; only tune the env response.
      const mat = srcMat ? srcMat.clone() : new THREE.MeshStandardMaterial({ roughness: 0.95 });
      mat.envMapIntensity = 0.8;
      const inst = new THREE.InstancedMesh(geo, mat, count);
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.name = `rocks_${gi}`;
      let placed = 0;
      let attempts = 0;
      while (placed < count && attempts < count * 25) {
        attempts++;
        const ang = rnd() * Math.PI * 2;
        const dist = 8 + rnd() * 95;
        const x = Math.cos(ang) * dist;
        const z = Math.sin(ang) * dist;
        if (this._inLake(x, z, 1)) continue;
        if (this._hitsCollider(x, z, 2)) continue;
        const y = this.getHeight(x, z);

        // Random scale 0.6–2.5 relative to the model's real size — these are
        // real-world boulders, so keep them chunky (no squashed "snow pile"
        // proportions): only mild flattening, never below 0.85 in Y.
        const s = baseScale * (0.6 + rnd() * 1.9);
        this._tmpE.set((rnd() - 0.5) * 0.25, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.25);
        this._tmpQ.setFromEuler(this._tmpE);
        this._tmpS.set(s * (0.85 + rnd() * 0.3), s * (0.85 + rnd() * 0.25), s * (0.85 + rnd() * 0.3));
        // Sink slightly into the ground so rocks sit naturally.
        this._tmpV1.set(x, y - s * 0.12, z);
        this._tmpM.compose(this._tmpV1, this._tmpQ, this._tmpS);
        inst.setMatrixAt(placed, this._tmpM);

        // Near-neutral tint (0.8–1.0 grey with a tiny hue drift): the scan
        // texture carries the color, so the instance color must not repaint it.
        const v = 0.8 + rnd() * 0.2;
        rockColor.setRGB(v, v * (0.98 + rnd() * 0.02), v * (0.96 + rnd() * 0.04));
        inst.setColorAt(placed, rockColor);

        // Big rocks get colliders matching their visible footprint (the old
        // s*0.9 estimate made invisible walls up to 15 m wide on boulders).
        const worldR = s * footR * 0.85;
        if (worldR > 0.7) this.colliders.push({ x, z, r: worldR });
        placed++;
      }
      inst.count = placed;
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      scene.add(inst);
      meshes.push(inst);
    }
    this._rocks = meshes;
  }

  // Instanced photo-scanned ferns around tree bases and the arena edge.
  _buildFerns() {
    const fern = this._gltf.fern_02;
    if (!fern) return;
    const scene = this.ctx.scene;
    const COUNT = Q.fernCount;
    const rnd = this.rng;

    // The fern is a set of alpha-masked leaf planes sharing one scanned
    // material. Keep the source material (clone) so the leaf texture and its
    // alpha survive — merging into one geometry with a blank material made
    // the ferns render as solid pale shapes. One InstancedMesh per source
    // mesh, all sharing the same per-instance transforms.
    fern.updateMatrixWorld(true);
    const parts = [];
    fern.traverse((o) => {
      if (!o.isMesh) return;
      const g = o.geometry.clone();
      g.applyMatrix4(o.matrixWorld); // bake the leaf's placement into the geometry
      const mat = o.material ? o.material.clone() : new THREE.MeshStandardMaterial();
      mat.alphaTest = 0.5;
      mat.transparent = false;
      mat.side = THREE.DoubleSide;
      mat.envMapIntensity = 0.7;
      parts.push({ geo: g, mat });
    });
    if (parts.length === 0) return;
    const insts = [];
    for (let i = 0; i < parts.length; i++) {
      const inst = new THREE.InstancedMesh(parts[i].geo, parts[i].mat, COUNT);
      inst.castShadow = false; // ferns: shadows doubled their cost for little visual gain
      inst.name = `ferns_${i}`;
      insts.push(inst);
    }

    // Candidate spots: near tree colliders + a ring at the arena edge.
    const treeSpots = this.colliders.filter((c) => c.r > 0.3 && c.r < 0.6);
    const fernColor = new THREE.Color();
    let placed = 0;
    let attempts = 0;
    while (placed < COUNT && attempts < COUNT * 25) {
      attempts++;
      let x, z;
      if (treeSpots.length > 0 && rnd() < 0.7) {
        const c = treeSpots[Math.floor(rnd() * treeSpots.length)];
        const a = rnd() * Math.PI * 2;
        const d = c.r + 0.6 + rnd() * 2.2;
        x = c.x + Math.cos(a) * d;
        z = c.z + Math.sin(a) * d;
      } else {
        const a = rnd() * Math.PI * 2;
        const d = 24 + rnd() * 14; // arena edge band
        x = Math.cos(a) * d;
        z = Math.sin(a) * d;
      }
      if (this._inLake(x, z, 3)) continue;
      if (this._hitsCollider(x, z, 0.4)) continue;
      const y = this.getHeight(x, z);
      if (y > 14) continue;

      const s = 0.8 + rnd() * 1.4;
      this._tmpE.set(0, rnd() * Math.PI * 2, 0);
      this._tmpQ.setFromEuler(this._tmpE);
      this._tmpS.set(s, s * (0.8 + rnd() * 0.5), s);
      this._tmpV1.set(x, y - 0.03, z);
      this._tmpM.compose(this._tmpV1, this._tmpQ, this._tmpS);
      // Subtle green variance — the leaf texture carries the detail.
      fernColor.setHSL(0.28 + rnd() * 0.06, 0.25 + rnd() * 0.15, 0.5 + rnd() * 0.15);
      for (const inst of insts) {
        inst.setMatrixAt(placed, this._tmpM);
        inst.setColorAt(placed, fernColor);
      }
      placed++;
    }
    for (const inst of insts) {
      inst.count = placed;
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      scene.add(inst);
    }
    this._ferns = insts;
  }

  // Six photo-scanned tree stumps scattered in the forest band.
  _buildStumps() {
    const stump = this._gltf.tree_stump_01;
    if (!stump) return;
    const scene = this.ctx.scene;
    const rnd = this.rng;
    let placed = 0;
    let attempts = 0;
    while (placed < 6 && attempts < 200) {
      attempts++;
      const ang = rnd() * Math.PI * 2;
      const dist = 42 + rnd() * 55;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      if (this._inLake(x, z, 4)) continue;
      if (this._pathDistance(x, z) < PATH_WIDTH + 1.5) continue;
      if (this._hitsCollider(x, z, 2)) continue;
      const y = this.getHeight(x, z);
      if (y > 15) continue;

      const clone = stump.clone(true);
      const s = 0.9 + rnd() * 1.3;
      clone.scale.setScalar(s);
      clone.position.set(x, y - 0.12 * s, z);
      clone.rotation.y = rnd() * Math.PI * 2;
      scene.add(clone);
      this.colliders.push({ x, z, r: 0.7 * s });
      placed++;
    }
  }

  _buildGrass() {
    const scene = this.ctx.scene;
    const COUNT = Q.grassCount;
    const rnd = this.rng;

    // Grass clump: 3 vertical quads (0.55 wide × 0.6 tall) crossed at 60°,
    // base at y=0, all vertex normals (0,1,0) so the blades shade like the
    // terrain. Canvas-drawn blade texture with alpha between blades.
    const GW = 0.55;
    const GH = 0.6;
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    for (let q = 0; q < 3; q++) {
      const ang = (q * Math.PI) / 3; // 0°, 60°, 120°
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      const base = q * 4;
      // Quad corners in local XZ, rotated around Y; base at y=0.
      const corners = [
        [-GW / 2, 0], [GW / 2, 0], [GW / 2, GH], [-GW / 2, GH]
      ];
      for (const [cx, cy] of corners) {
        positions.push(cx * cos, cy, cx * sin);
        normals.push(0, 1, 0); // shade like the ground, never black
      }
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);

    // 512×512 canvas: ~40 thin tapered blades rising from the bottom edge,
    // dark green base → yellow-green tips, slight per-blade hue variance,
    // transparent elsewhere (alphaTest cuts the gaps).
    const grassTex = makeCanvasTexture(512, 512, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      const bladeRng = mulberry32(WORLD_SEED + 4242);
      for (let i = 0; i < 40; i++) {
        const bx = 8 + bladeRng() * (w - 16);
        const bh = h * (0.55 + bladeRng() * 0.42);
        const bw = 3 + bladeRng() * 4;
        const lean = (bladeRng() - 0.5) * 60;
        const hue = 82 + bladeRng() * 26;          // green → yellow-green
        const sat = 42 + bladeRng() * 22;
        const grad = c.createLinearGradient(0, h, 0, h - bh);
        grad.addColorStop(0, `hsl(${hue - 14}, ${sat}%, 16%)`);   // dark base
        grad.addColorStop(0.55, `hsl(${hue - 6}, ${sat}%, 30%)`);
        grad.addColorStop(1, `hsl(${hue + 8}, ${sat + 8}%, 46%)`); // light tip
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(bx - bw / 2, h);
        c.quadraticCurveTo(bx - bw * 0.3 + lean * 0.4, h - bh * 0.55, bx + lean, h - bh);
        c.quadraticCurveTo(bx + bw * 0.3 + lean * 0.4, h - bh * 0.55, bx + bw / 2, h);
        c.closePath();
        c.fill();
      }
    });
    grassTex.wrapS = THREE.ClampToEdgeWrapping;
    grassTex.wrapT = THREE.ClampToEdgeWrapping;

    const mat = new THREE.MeshStandardMaterial({
      map: grassTex,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.9,
      metalness: 0.0,
      envMapIntensity: 1.0
    });

    const uniforms = { uTime: { value: 0 }, uWind: { value: 1 } };
    this._grassUniforms = uniforms;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uniforms.uTime;
      shader.uniforms.uWind = uniforms.uWind;
      shader.vertexShader =
        'uniform float uTime;\nuniform float uWind;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           #ifdef USE_INSTANCING
             vec3 iOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
           #else
             vec3 iOrigin = vec3(0.0);
           #endif
           float phase = iOrigin.x * 0.45 + iOrigin.z * 0.6;
           float sway = (sin(uTime * 2.1 + phase) * 0.6 + sin(uTime * 3.9 + phase * 1.7) * 0.25) * uWind;
           transformed.x += sway * 0.22 * transformed.y;
           transformed.z += sway * 0.14 * transformed.y;`
        );
    };

    const grass = new THREE.InstancedMesh(geo, mat, COUNT);
    grass.name = 'grass';
    const gColor = new THREE.Color();
    let placed = 0;
    let attempts = 0;
    while (placed < COUNT && attempts < COUNT * 8) {
      attempts++;
      const ang = rnd() * Math.PI * 2;
      const dist = 5 + Math.sqrt(rnd()) * 55; // r 5..60, area-weighted
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      if (this._inLake(x, z, 2)) continue;
      if (this._pathDistance(x, z) < PATH_WIDTH * 0.8) continue;
      const y = this.getHeight(x, z);
      if (y > 14) continue;

      const s = 0.7 + rnd() * 0.9;
      this._tmpE.set(0, rnd() * Math.PI * 2, 0); // keep clumps upright (quads are vertical)
      this._tmpQ.setFromEuler(this._tmpE);
      this._tmpS.set(s, s * (0.7 + rnd() * 0.8), s);
      this._tmpV1.set(x, y - 0.03, z);
      this._tmpM.compose(this._tmpV1, this._tmpQ, this._tmpS);
      grass.setMatrixAt(placed, this._tmpM);

      // Greens between 0x4a6a2e and 0x7a8f45 — never dark/black.
      gColor.setHSL(0.21 + rnd() * 0.07, 0.38 + rnd() * 0.2, 0.3 + rnd() * 0.14);
      grass.setColorAt(placed, gColor);
      placed++;
    }
    grass.count = placed;
    grass.instanceMatrix.needsUpdate = true;
    if (grass.instanceColor) grass.instanceColor.needsUpdate = true;
    scene.add(grass);
    this._grass = grass;
  }

  // --------------------------------------------------------------- ruins ---
  _buildRuins() {
    this._buildLonghouse(-45, 30);
    this._buildFallenPillars();
    this._buildDeadTree(-70, -60);
  }

  _buildLonghouse(x, z) {
    const scene = this.ctx.scene;
    const gy = this.getHeight(x, z);
    const house = new THREE.Group();
    house.position.set(x, gy, z);
    house.rotation.y = 0.7;
    scene.add(house);

    // Bark-textured wood when available, tinted dark for weathered beams.
    const bark = this._barkMaps();
    const woodMat = new THREE.MeshStandardMaterial({
      color: bark ? 0x7a6248 : 0x5a4327,
      roughness: 0.95
    });
    const darkWoodMat = new THREE.MeshStandardMaterial({
      color: bark ? 0x55432e : 0x40301c,
      roughness: 0.95
    });
    if (bark) {
      woodMat.map = this._cloneTex(bark.diff, 1, 1);
      woodMat.normalMap = this._cloneTex(bark.nor, 1, 1);
      darkWoodMat.map = this._cloneTex(bark.diff, 1, 1);
      darkWoodMat.normalMap = this._cloneTex(bark.nor, 1, 1);
    }
    const rnd = mulberry32(WORLD_SEED + 900);

    const L = 12; // length
    const W = 5;  // width
    const postH = 2.6;

    // Rows of posts along both long sides.
    const posts = [];
    for (let i = 0; i <= 4; i++) {
      const px = -L / 2 + (i / 4) * L;
      for (const side of [-1, 1]) {
        const pz = side * W / 2;
        const broken = rnd() < 0.3;
        const h = broken ? postH * (0.35 + rnd() * 0.4) : postH;
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, h, 6), woodMat);
        post.position.set(px, h / 2, pz);
        post.rotation.z = (rnd() - 0.5) * 0.12;
        post.castShadow = true;
        house.add(post);
        posts.push({ x: px, z: pz, h, broken });
        this.colliders.push({ x: x + px * Math.cos(0.7) + pz * Math.sin(0.7), z: z - px * Math.sin(0.7) + pz * Math.cos(0.7), r: 0.35 });
      }
    }

    // Crossbeams along the tops of the standing posts.
    for (const side of [-1, 1]) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, L, 6), darkWoodMat);
      beam.position.set(0, postH - 0.05, side * W / 2);
      beam.rotation.z = Math.PI / 2;
      beam.castShadow = true;
      house.add(beam);
    }

    // Ridge beam (higher, shorter — roof is partially collapsed).
    const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, L * 0.7, 6), darkWoodMat);
    ridge.position.set(-L * 0.12, postH + 1.6, 0);
    ridge.rotation.z = Math.PI / 2;
    ridge.castShadow = true;
    house.add(ridge);

    // Rafters from beams up to the ridge (only on the intact half).
    for (let i = 0; i < 5; i++) {
      const px = -L / 2 + (i / 4) * L * 0.65;
      for (const side of [-1, 1]) {
        const rafter = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 2.3, 5), woodMat);
        rafter.position.set(px, postH + 0.8, side * W * 0.25);
        rafter.rotation.x = side * 0.62;
        rafter.castShadow = true;
        house.add(rafter);
      }
    }

    // Partial roof planks on one side.
    for (let i = 0; i < 9; i++) {
      if (rnd() < 0.35) continue;
      const plank = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 2.6), woodMat);
      const px = -L / 2 + 0.6 + i * 0.75;
      plank.position.set(px, postH + 0.85, -W * 0.27);
      plank.rotation.x = -0.62;
      plank.rotation.z = (rnd() - 0.5) * 0.1;
      plank.castShadow = true;
      house.add(plank);
    }

    // Carved dragon head on the front beam end.
    const dragon = new THREE.Group();
    const headMat = new THREE.MeshStandardMaterial({ color: 0x4a3823, roughness: 0.85 });
    const skull = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.3, 0.7), headMat);
    dragon.add(skull);
    const snout = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.18, 0.45), headMat);
    snout.position.set(0, -0.06, 0.5);
    dragon.add(snout);
    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.08, 0.4), headMat);
    jaw.position.set(0, -0.18, 0.45);
    jaw.rotation.x = 0.35;
    dragon.add(jaw);
    // Horns / crest.
    for (const side of [-1, 1]) {
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.35, 5), headMat);
      horn.position.set(side * 0.14, 0.22, -0.15);
      horn.rotation.z = side * -0.5;
      horn.rotation.x = -0.4;
      dragon.add(horn);
    }
    // Glowing amber eyes.
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0x201000,
      emissive: 0xffaa22,
      emissiveIntensity: 1.6
    });
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.045, 6, 6), eyeMat);
      eye.position.set(side * 0.14, 0.05, 0.32);
      dragon.add(eye);
    }
    dragon.position.set(L / 2 + 0.2, postH + 0.25, W / 2);
    dragon.rotation.y = Math.PI / 2;
    dragon.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    house.add(dragon);

    // Hearth stones inside.
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const st = new THREE.Mesh(
        new THREE.DodecahedronGeometry(0.22, 0),
        new THREE.MeshStandardMaterial({ color: 0x555a60, roughness: 1, flatShading: true })
      );
      st.position.set(Math.cos(a) * 0.7, 0.1, Math.sin(a) * 0.7);
      st.scale.y = 0.6;
      house.add(st);
    }
    // Cold ashes + a few charred beams on the floor.
    const ashes = new THREE.Mesh(
      new THREE.CircleGeometry(0.6, 12),
      new THREE.MeshStandardMaterial({ color: 0x1c1a17, roughness: 1 })
    );
    ashes.rotation.x = -Math.PI / 2;
    ashes.position.y = 0.02;
    house.add(ashes);
    for (let i = 0; i < 3; i++) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.6 + rnd(), 5), darkWoodMat);
      beam.position.set((rnd() - 0.5) * 6, 0.1, (rnd() - 0.5) * 3);
      beam.rotation.z = Math.PI / 2;
      beam.rotation.y = rnd() * Math.PI;
      house.add(beam);
    }

    this.colliders.push({ x, z, r: 3.2 });
  }

  _buildFallenPillars() {
    const scene = this.ctx.scene;
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x6d727b, roughness: 0.95, flatShading: true });
    const rnd = mulberry32(WORLD_SEED + 950);
    const spots = [
      [30, 42], [-20, -50], [48, 18]
    ];
    for (const [sx, sz] of spots) {
      const gy = this.getHeight(sx, sz);
      const g = new THREE.Group();
      g.position.set(sx, gy, sz);
      scene.add(g);
      const segs = 2 + Math.floor(rnd() * 2);
      let px = 0;
      let ang = rnd() * Math.PI * 2;
      for (let i = 0; i < segs; i++) {
        const len = 1.2 + rnd() * 1.2;
        const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.5, len, 7), stoneMat);
        const dirx = Math.cos(ang);
        const dirz = Math.sin(ang);
        seg.position.set(px + dirx * len / 2, 0.42, dirz * len / 2);
        seg.rotation.z = Math.PI / 2;
        seg.rotation.y = -ang;
        seg.castShadow = true;
        seg.receiveShadow = true;
        g.add(seg);
        px += dirx * (len + 0.3);
        ang += (rnd() - 0.5) * 0.8;
        this.colliders.push({ x: sx + px * 0.5, z: sz + dirz * len * 0.5, r: 0.7 });
      }
    }
  }

  _buildDeadTree(x, z) {
    // Giant dead tree — a root of Yggdrasil watching over the field.
    // Uses the photo-scanned dead_tree_trunk (scaled ×3–5) when available,
    // otherwise builds a procedural gnarled silhouette.
    const scene = this.ctx.scene;
    const gy = this.getHeight(x, z);
    const tree = new THREE.Group();
    tree.position.set(x, gy, z);
    scene.add(tree);

    const scanned = this._gltf.dead_tree_trunk;
    if (scanned) {
      const rnd = mulberry32(WORLD_SEED + 980);
      // The scan is a ~3 m trunk section lying along X; stand it up and scale.
      const clone = scanned.clone(true);
      const s = 3.0 + rnd() * 2.0; // ×3–5
      clone.scale.setScalar(s);
      clone.rotation.z = Math.PI / 2 - 0.18; // stand upright, slight lean
      clone.rotation.y = rnd() * Math.PI * 2;
      clone.position.y = 1.2 * s;
      tree.add(clone);
      // A second smaller section leaning against the first for silhouette.
      const clone2 = scanned.clone(true);
      const s2 = 1.8 + rnd() * 1.0;
      clone2.scale.setScalar(s2);
      clone2.rotation.z = Math.PI / 2 - 0.55;
      clone2.rotation.y = rnd() * Math.PI * 2;
      clone2.position.set(Math.cos(rnd() * 6.28) * 1.5, 0.9 * s2, Math.sin(rnd() * 6.28) * 1.5);
      tree.add(clone2);
      this.colliders.push({ x, z, r: 1.6 });
      return;
    }

    // Procedural fallback: twisted trunk of stacked, offset segments.
    const barkMat = new THREE.MeshStandardMaterial({ color: 0x2e2620, roughness: 1 });
    const rnd = mulberry32(WORLD_SEED + 980);

    let px = 0;
    let py = 0;
    let pz = 0;
    let lean = 0.12;
    let leanDir = rnd() * Math.PI * 2;
    const segs = 7;
    for (let i = 0; i < segs; i++) {
      const len = 2.4 - i * 0.18;
      const r0 = 0.85 - i * 0.09;
      const r1 = r0 - 0.1;
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, len, 7), barkMat);
      leanDir += (rnd() - 0.5) * 0.9;
      px += Math.cos(leanDir) * lean * len;
      pz += Math.sin(leanDir) * lean * len;
      py += len * 0.92;
      seg.position.set(px, py, pz);
      seg.rotation.z = Math.cos(leanDir) * lean;
      seg.rotation.x = -Math.sin(leanDir) * lean;
      seg.castShadow = true;
      tree.add(seg);
      lean *= 0.8;
    }

    // Gnarled branches.
    const branchCount = 9;
    for (let i = 0; i < branchCount; i++) {
      const t = 0.45 + rnd() * 0.5;
      const by = py * t;
      const ba = rnd() * Math.PI * 2;
      const blen = 2.5 + rnd() * 3.5;
      const br = 0.16 - i * 0.008;
      const branch = new THREE.Mesh(new THREE.CylinderGeometry(br * 0.4, br, blen, 5), barkMat);
      branch.position.set(
        px * t + Math.cos(ba) * blen * 0.4,
        by + blen * 0.25,
        pz * t + Math.sin(ba) * blen * 0.4
      );
      branch.rotation.z = Math.cos(ba) * (1.1 + rnd() * 0.4);
      branch.rotation.x = -Math.sin(ba) * (1.1 + rnd() * 0.4);
      branch.castShadow = true;
      tree.add(branch);

      // Sub-branch twig.
      if (rnd() < 0.7) {
        const tl = 1.2 + rnd() * 1.5;
        const twig = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.07, tl, 4), barkMat);
        twig.position.set(
          branch.position.x + Math.cos(ba + 0.6) * tl * 0.4,
          branch.position.y + tl * 0.4,
          branch.position.z + Math.sin(ba + 0.6) * tl * 0.4
        );
        twig.rotation.z = Math.cos(ba + 0.6) * 1.3;
        twig.rotation.x = -Math.sin(ba + 0.6) * 1.3;
        tree.add(twig);
      }
    }

    // Exposed roots.
    for (let i = 0; i < 7; i++) {
      const ra = (i / 7) * Math.PI * 2 + rnd() * 0.4;
      const rl = 2.2 + rnd() * 2.0;
      const root = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.3, rl, 5), barkMat);
      root.position.set(Math.cos(ra) * rl * 0.4, 0.25, Math.sin(ra) * rl * 0.4);
      root.rotation.z = Math.cos(ra) * 1.25;
      root.rotation.x = -Math.sin(ra) * 1.25;
      root.castShadow = true;
      tree.add(root);
    }

    this.colliders.push({ x, z, r: 1.4 });
  }

  // -------------------------------------------------------- spawn points ---
  _buildSpawnPoints() {
    const rnd = this.rng;
    const R = 70;
    for (let i = 0; i < 12; i++) {
      let best = null;
      // Try a few angles near the ideal slot to dodge colliders / the lake.
      for (let attempt = 0; attempt < 12; attempt++) {
        const ang = (i / 12) * Math.PI * 2 + (attempt === 0 ? 0 : (rnd() - 0.5) * 0.5);
        const x = Math.cos(ang) * R;
        const z = Math.sin(ang) * R;
        if (this._inLake(x, z, 6)) continue;
        if (this._hitsCollider(x, z, 2.5)) continue;
        best = new THREE.Vector3(x, this.getHeight(x, z), z);
        break;
      }
      if (!best) {
        // Fallback: spiral outward until a clear spot is found.
        const ang = (i / 12) * Math.PI * 2;
        for (let d = R; d < R + 25; d += 2) {
          const x = Math.cos(ang) * d;
          const z = Math.sin(ang) * d;
          if (this._inLake(x, z, 6)) continue;
          if (this._hitsCollider(x, z, 2.5)) continue;
          best = new THREE.Vector3(x, this.getHeight(x, z), z);
          break;
        }
      }
      if (!best) {
        const ang = (i / 12) * Math.PI * 2;
        const x = Math.cos(ang) * R;
        const z = Math.sin(ang) * R;
        best = new THREE.Vector3(x, this.getHeight(x, z), z);
      }
      this.spawnPoints.push(best);
    }
  }

  // ---------------------------------------------------------------- storm ---
  setStorm(level) {
    this.stormLevel = clamp(level, 0, 1);
    const s = this.stormLevel;

    // Darker sky top and horizon (fallback dome + water tint).
    if (this._skyMat) {
      this._skyMat.uniforms.uStorm.value = s;
      this._tmpC.set(0x0b1020).lerp(new THREE.Color(0x05070f), s);
      this._skyMat.uniforms.uTop.value.copy(this._tmpC);
      this._tmpC.set(0x4a5566).lerp(new THREE.Color(0x1a2030), s);
      this._skyMat.uniforms.uHorizon.value.copy(this._tmpC);
      if (this._waterMat) {
        this._waterMat.uniforms.uSky.value.copy(this._tmpC);
      }
    }

    // HDR background darkens with the storm (0.35 -> 0.15).
    if (this._hdr && this.ctx.scene) {
      this.ctx.scene.backgroundIntensity = lerp(this._bgIntensityBase, 0.15, s);
    }

    // Denser fog matching the horizon color (blue-grey, darker with storm).
    if (this._fog) {
      this._fog.density = this._fogBaseDensity + s * 0.006;
      if (this._fogHorizonBase) {
        this._fog.color.copy(this._fogHorizonBase).multiplyScalar(lerp(1.0, 0.45, s));
      } else if (this._skyMat) {
        this._fog.color.copy(this._skyMat.uniforms.uHorizon.value);
      }
    }

    // Dimmer ambient / hemisphere light in heavy storm.
    if (this._hemi) this._hemi.intensity = lerp(this._hemiBase, this._hemiBase * 0.55, s);
    if (this._ambient) this._ambient.intensity = lerp(this._ambBase, this._ambBase * 0.5, s);
    if (this._moon) this._moon.intensity = lerp(this._moonBase, this._moonBase * 0.65, s);

    // Clouds darken and thicken.
    for (const c of this._clouds) {
      c.sprite.material.opacity = c.baseOpacity * (0.8 + s * 0.6);
    }

    // Grass sways harder in the storm.
    if (this._grassUniforms) this._grassUniforms.uWind.value = 1 + s * 1.6;

    // Rain + audio storm bed (lazy — effects/audio exist by the time waves run).
    if (this.ctx.effects && this.ctx.effects.setRain) {
      this.ctx.effects.setRain(s);
    }
    if (this.ctx.audio && this.ctx.audio.setStorm) {
      this.ctx.audio.setStorm(s);
    }
  }

  stormFlash() {
    // Distant sky lightning: bolt from the sky down to a far point, brief
    // brightening of sky/background/lights, delayed thunder.
    const rnd = Math.random;
    const ang = rnd() * Math.PI * 2;
    const dist = 120 + rnd() * 160;
    const tx = Math.cos(ang) * dist;
    const tz = Math.sin(ang) * dist;
    const ty = this.getHeight(clamp(tx, -240, 240), clamp(tz, -240, 240));

    this._tmpV1.set(tx + (rnd() - 0.5) * 60, 180 + rnd() * 80, tz + (rnd() - 0.5) * 60);
    this._tmpV2.set(tx, ty, tz);

    if (this.ctx.effects && this.ctx.effects.lightningBolt) {
      this.ctx.effects.lightningBolt(this._tmpV1, this._tmpV2, {
        color: 0xbfe6ff,
        width: 0.35,
        duration: 0.45,
        branches: 4,
        light: true
      });
    }

    // Sky + hemisphere + moon brighten briefly (skyFlash decays in update()).
    this.skyFlash = Math.min(1, this.skyFlash + 0.7 + rnd() * 0.3);
    if (this._hemi) this._hemi.intensity += 0.5;
    if (this._moon) this._moon.intensity += 0.8;

    // Delayed thunder rumble.
    this._pendingThunder = 0.6 + rnd() * 1.4;
  }

  // --------------------------------------------------------------- update ---
  update(dt) {
    this.time += dt;
    const t = this.time;

    // Water waves.
    if (this._waterMat) {
      this._waterMat.uniforms.uTime.value = t;
      this._waterMat.uniforms.uFlash.value = this.skyFlash;
    }

    // Sky animation + flash decay.
    if (this._skyMat) {
      this._skyMat.uniforms.uTime.value = t;
      this._skyMat.uniforms.uFlash.value = this.skyFlash;
    }
    // HDR background brightens during a lightning flash.
    if (this._hdr && this.ctx.scene) {
      const base = lerp(this._bgIntensityBase, 0.15, this.stormLevel);
      this.ctx.scene.backgroundIntensity = base + this.skyFlash * 0.9;
    }
    this.skyFlash = Math.max(0, this.skyFlash - dt * 3.2);

    // Restore hemisphere / moon intensity toward their storm-adjusted baselines.
    if (this._hemi) {
      const base = lerp(this._hemiBase, this._hemiBase * 0.55, this.stormLevel);
      this._hemi.intensity += (base - this._hemi.intensity) * Math.min(1, dt * 4);
    }
    if (this._moon) {
      const base = lerp(this._moonBase, this._moonBase * 0.65, this.stormLevel);
      this._moon.intensity += (base - this._moon.intensity) * Math.min(1, dt * 4);
    }

    // Delayed thunder.
    if (this._pendingThunder > 0) {
      this._pendingThunder -= dt;
      if (this._pendingThunder <= 0) {
        this._pendingThunder = -1;
        if (this.ctx.audio) this.ctx.audio.play('thunder', { volume: 0.7 });
      }
    }

    // Random distant storm lightning, more frequent with storm level.
    this._thunderTimer -= dt * (0.3 + this.stormLevel * 2.2);
    if (this._thunderTimer <= 0) {
      this._thunderTimer = rand(5, 14) * (1 - this.stormLevel * 0.55);
      if (this.stormLevel > 0.05 || Math.random() < 0.35) this.stormFlash();
    }

    // Clouds drift and rotate.
    for (const c of this._clouds) {
      const s = c.sprite;
      s.position.x += c.speed * dt;
      if (s.position.x > 420) s.position.x = -420;
      s.material.rotation += c.rotSpeed * dt;
    }

    // Grass wind.
    if (this._grassUniforms) this._grassUniforms.uTime.value = t;

    // Bifröst flow.
    if (this._bifrostMat) {
      this._bifrostMat.uniforms.uTime.value = t;
      this._bifrostMat.uniforms.uOpacity.value = 0.35 + 0.2 * Math.sin(t * 0.4) + this.stormLevel * 0.15;
    }

    // Braziers: flickering flames + light.
    for (const b of this._braziers) {
      const f = t * 9 + b.seed * 13;
      const flick = 0.75 + 0.25 * Math.sin(f) * Math.sin(f * 1.7 + 1.3) + 0.12 * Math.sin(f * 3.1);
      if (b.light) b.light.intensity = 2.2 * flick;
      b.coals.material.emissiveIntensity = 0.6 + flick * 0.5;
      for (let i = 0; i < b.flames.length; i++) {
        const fl = b.flames[i];
        const ph = f + i * 2.1;
        const s = 0.85 + 0.25 * Math.sin(ph * 1.3 + i);
        fl.scale.set((0.7 - i * 0.15) * s, (1.1 - i * 0.2) * (0.8 + 0.3 * Math.sin(ph)), 1);
        fl.position.x = Math.sin(ph * 0.9) * 0.05;
        fl.position.z = Math.cos(ph * 1.1) * 0.05;
        fl.material.opacity = 0.7 + 0.3 * Math.sin(ph * 2.3);
      }
    }

    // Valknut rotation + bob, rune disk pulse (HDR-bright for bloom).
    if (this._valknut) {
      this._valknut.rotation.y = t * 0.5;
      this._valknut.rotation.z = Math.sin(t * 0.7) * 0.15;
      this._valknut.position.y += Math.sin(t * 1.3) * 0.0015;
      const pulse = 2.6 + Math.sin(t * 2.0) * 0.8;
      for (const child of this._valknut.children) {
        for (const bar of child.children) {
          bar.material.emissiveIntensity = pulse;
        }
      }
    }
    if (this._runeDisc) {
      this._runeDisc.rotation.y = t * 0.25;
      this._runeDisc.material.emissiveIntensity = 2.8 + Math.sin(t * 1.7) * 0.8;
    }
    if (this._altarLight) {
      this._altarLight.intensity = 1.1 + Math.sin(t * 1.7) * 0.35;
    }

    // Keep the shadow light centered on the player.
    const player = this.ctx.player;
    if (player && player.position && this._moon) {
      this._moon.position.set(player.position.x + 40, player.position.y + 70, player.position.z + 25);
      this._moon.target.position.copy(player.position);
      this._moon.target.updateMatrixWorld();
    }
  }
}