// js/entities/boss.js
// Hrungnir, the Stone-Hearted — final boss (SPEC3 "Boss (W8)").
//
// A gigantic stone giant built on the shared villain rig (rigFactory.js):
//   - stone skin via a triplanar dark_rock_02 shader hook + magma emissive
//     cracks (assets/villains/boss_cracks.png) that pulse with his heart,
//   - burning eyes, a jagged stone crown, rock_07 armor plates on shoulders /
//     forearms / knees / back, the glowing three-cornered heart in his chest,
//     a giant whetstone in his right hand, orbiting rock satellites and
//     continuous dark embers,
//   - the five original telegraphed attacks (Whetstone Smash, Ground Spikes,
//     Whetstone Hurl, Stone Stomp Wave, minion Summon at each phase
//     threshold) PLUS three new aggressive ones: Charge Rush (P2+),
//     Meteor Rain (P3) and Molten Breath (P2+),
//   - a P3 enrage (<33% hp): red-hot cracks, triple embers, faster windups,
//     faster movement, flaring eyes,
//   - a 4.5 s cinematic intro on spawn (ctx.game.cinematic = true; the boss
//     drives ctx.camera directly while it plays),
//   - a death sequence: Death01 animation, then the dramatic collapse into
//     flying rock chunks (~3 s) before the base class disposes everything.
//
// Public API kept: class Hrungnir, constructor(ctx), all attacks/phases,
// plus the new exported async loadBossAssets() (call it right after
// loadRigAssets in main.js).

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { EnemyBase, makeTelegraph, enemyMaterial } from './enemyBase.js';
import { createRig, rigAssetsReady } from './rigFactory.js';
import { clamp, lerp, rand, randInt, easeOutCubic, easeInCubic } from '../core/utils.js';

// ---------------------------------------------------------------------------
// Shared assets (module-level, loaded once by loadBossAssets)
// ---------------------------------------------------------------------------

let _rockGeometries = null;   // array of BufferGeometry from rock_07.gltf
let _crackTexture = null;     // grayscale crack network (magma emissive map)
let _rockTextures = null;     // { map, normalMap, roughnessMap } for dark_rock_02
let _assetsLoaded = false;

/**
 * Loads the boss's extra assets (rock_07 armor geometry, magma crack texture,
 * dark_rock_02 PBR maps). Never throws — on failure the boss falls back to
 * procedural rock chunks / plain stone skin.
 * @param {(msg: string) => void} [onProgress]
 */
// One persistent heart light shared by every Hrungnir. Adding a NEW light to the
// scene changes three.js's light count and forces EVERY material to recompile
// (a >1 s freeze on boss spawn), so the light lives in the scene from load time
// and is only re-parented / dimmed.
let _sharedHeartLight = null;
export function getBossHeartLight(scene) {
  if (!_sharedHeartLight) _sharedHeartLight = new THREE.PointLight(0xff5a1f, 0, 16, 2);
  if (scene) { scene.add(_sharedHeartLight); _sharedHeartLight.position.set(0, -200, 0); _sharedHeartLight.intensity = 0; }
  return _sharedHeartLight;
}

export async function loadBossAssets(onProgress) {
  if (_assetsLoaded) return;
  const report = typeof onProgress === 'function' ? onProgress : () => {};
  report('Loading Hrungnir…');

  const gltfLoader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();

  const [rockRes, crackRes, diffRes, norRes, roughRes] = await Promise.allSettled([
    gltfLoader.loadAsync('assets/models/rock_07/rock_07.gltf'),
    texLoader.loadAsync('assets/villains/boss_cracks.png'),
    texLoader.loadAsync('assets/tex/dark_rock_02/diff.jpg'),
    texLoader.loadAsync('assets/tex/dark_rock_02/nor.jpg'),
    texLoader.loadAsync('assets/tex/dark_rock_02/rough.jpg'),
  ]);

  // --- rock_07 armor plates ---
  if (rockRes.status === 'fulfilled' && rockRes.value) {
    const geos = [];
    rockRes.value.scene.traverse((o) => {
      if (o.isMesh && o.geometry) geos.push(o.geometry);
    });
    if (geos.length > 0) _rockGeometries = geos;
  } else {
    console.warn('[boss] rock_07.gltf failed to load — using procedural armor chunks.', rockRes.reason || '');
  }

  // --- magma crack emissive texture ---
  if (crackRes.status === 'fulfilled' && crackRes.value) {
    _crackTexture = crackRes.value;
    _crackTexture.wrapS = _crackTexture.wrapT = THREE.RepeatWrapping;
  } else {
    console.warn('[boss] boss_cracks.png failed to load.', crackRes.reason || '');
  }

  // --- dark_rock_02 PBR maps (triplanar stone skin) ---
  if (diffRes.status === 'fulfilled' && diffRes.value &&
      norRes.status === 'fulfilled' && norRes.value &&
      roughRes.status === 'fulfilled' && roughRes.value) {
    const map = diffRes.value;
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    const normalMap = norRes.value;
    normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
    const roughnessMap = roughRes.value;
    roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
    _rockTextures = { map, normalMap, roughnessMap };
  } else {
    console.warn('[boss] dark_rock_02 textures failed to load — plain stone skin.');
  }

  _assetsLoaded = true;
  report('Hrungnir ready.');
}

// ---------------------------------------------------------------------------
// Shared geometries (module-level, created lazily, never disposed per-boss).
// ---------------------------------------------------------------------------
let _spikeGeometry = null;
let _ringGeometry = null;
let _meteorGeometry = null;
let _crownSpikeGeometry = null;

function getSpikeGeometry() {
  if (!_spikeGeometry) {
    _spikeGeometry = new THREE.ConeGeometry(0.9, 4.2, 6, 1);
    _spikeGeometry.translate(0, 2.1, 0); // base at y = 0
  }
  return _spikeGeometry;
}

function getRingGeometry() {
  if (!_ringGeometry) {
    // Unit torus lying flat in the XZ plane (scaled per ring instance).
    _ringGeometry = new THREE.TorusGeometry(1, 0.06, 8, 64);
    _ringGeometry.rotateX(-Math.PI / 2);
  }
  return _ringGeometry;
}

function getMeteorGeometry() {
  if (!_meteorGeometry) {
    _meteorGeometry = new THREE.DodecahedronGeometry(0.8, 0);
  }
  return _meteorGeometry;
}

function getCrownSpikeGeometry() {
  if (!_crownSpikeGeometry) {
    _crownSpikeGeometry = new THREE.ConeGeometry(0.16, 0.85, 5, 1);
    _crownSpikeGeometry.translate(0, 0.425, 0); // base at y = 0
  }
  return _crownSpikeGeometry;
}

// Reused temporaries (avoid per-frame allocations).
const _tmpVecA = new THREE.Vector3();
const _tmpVecB = new THREE.Vector3();
const _tmpVecC = new THREE.Vector3();
const _tmpColor = new THREE.Color();

// ---------------------------------------------------------------------------
// Stone skin shader hook (triplanar dark_rock_02 + magma crack emissive).
// Injected into the rig's skin material via def.skinOnBeforeCompile.
// ---------------------------------------------------------------------------

const STONE_SCALE = 1.5; // meters per texture tile

function makeStoneSkinHook() {
  const uniforms = { // exposed on the returned function as fn.uniforms
    uTime: { value: 0 },
    uPulse: { value: 0 },
    uMagmaIntensity: { value: 1.5 },
    uCrackWidth: { value: 0.5 },
    uMagmaColor: { value: new THREE.Color(0xff4a10) },
    uStoneScale: { value: STONE_SCALE },
    tRockDiff: { value: _rockTextures ? _rockTextures.map : null },
    tRockNor: { value: _rockTextures ? _rockTextures.normalMap : null },
    tRockRough: { value: _rockTextures ? _rockTextures.roughnessMap : null },
    tCracks: { value: _crackTexture },
  };

  return function onBeforeCompile(shader) {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vObjPos;
varying vec3 vObjNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vObjPos = position;
vObjNormal = normal;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vObjPos;
varying vec3 vObjNormal;
uniform float uTime;
uniform float uPulse;
uniform float uMagmaIntensity;
uniform float uCrackWidth;
uniform vec3 uMagmaColor;
uniform float uStoneScale;
uniform sampler2D tRockDiff;
uniform sampler2D tRockNor;
uniform sampler2D tRockRough;
uniform sampler2D tCracks;

vec3 bossTriplanar(sampler2D tex, vec3 p, vec3 n, float scale) {
  vec3 blend = pow(abs(n), vec3(4.0));
  blend /= max(blend.x + blend.y + blend.z, 0.0001);
  vec2 uvX = p.zy * scale;
  vec2 uvY = p.xz * scale;
  vec2 uvZ = p.xy * scale;
  return texture2D(tex, uvX).rgb * blend.x
       + texture2D(tex, uvY).rgb * blend.y
       + texture2D(tex, uvZ).rgb * blend.z;
}

float bossTriplanarG(sampler2D tex, vec3 p, vec3 n, float scale) {
  vec3 blend = pow(abs(n), vec3(4.0));
  blend /= max(blend.x + blend.y + blend.z, 0.0001);
  vec2 uvX = p.zy * scale;
  vec2 uvY = p.xz * scale;
  vec2 uvZ = p.xy * scale;
  return texture2D(tex, uvX).r * blend.x
       + texture2D(tex, uvY).r * blend.y
       + texture2D(tex, uvZ).r * blend.z;
}`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec4 texelColor = vec4(bossTriplanar(tRockDiff, vObjPos, vObjNormal, 1.0 / uStoneScale), 1.0);
  texelColor = mapTexelToLinear(texelColor);
  diffuseColor *= texelColor;
#endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  float rockRough = bossTriplanarG(tRockRough, vObjPos, vObjNormal, 1.0 / uStoneScale);
  roughnessFactor *= rockRough;
#endif`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#ifdef USE_EMISSIVEMAP
  // Magma cracks: threshold widens with uCrackWidth (enrage), brightness
  // pulses with the heart (uPulse) and scales with uMagmaIntensity.
  float crack = bossTriplanarG(tCracks, vObjPos, vObjNormal, 1.0 / (uStoneScale * 0.7));
  float mask = smoothstep(1.0 - uCrackWidth, 1.0 - uCrackWidth * 0.35, crack);
  float flicker = 0.85 + 0.15 * sin(uTime * 9.0 + vObjPos.x * 3.0 + vObjPos.z * 2.0);
  vec3 magma = uMagmaColor * mask * uMagmaIntensity * (0.45 + uPulse) * flicker;
  totalEmissiveRadiance += magma;
#endif`
      );
  };

  // Expose the uniforms so animate() can drive pulse/enrage values.
  onBeforeCompile.uniforms = uniforms;
  return onBeforeCompile;
}

// ---------------------------------------------------------------------------
// Hrungnir
// ---------------------------------------------------------------------------

export class Hrungnir extends EnemyBase {
  /**
   * @param {Object} ctx - shared game context
   */
  constructor(ctx) {
    super(ctx, {
      type: 'boss',
      maxHp: 2600,
      radius: 2.6,
      height: 9,
      speed: 2.8,
      damage: 30,
      score: 5000,
      isBoss: true,
    });

    this.name = 'Hrungnir, the Stone-Hearted';

    // --- Attack cooldowns (seconds remaining) ---
    this.smashCd = 3.0;
    this.spikesCd = 6.0;
    this.hurlCd = 8.0;
    this.stompCd = 10.0;
    this.chargeCd = 9.0;
    this.meteorCd = 12.0;
    this.breathCd = 8.0;

    // --- Phase / summon bookkeeping ---
    this.phase = 1;                 // 1, 2 or 3
    this.summoned66 = false;        // summon triggered at 66% hp (set at trigger time)
    this.summoned33 = false;        // summon triggered at 33% hp (set at trigger time)
    this.summonSpawned = false;     // minions spawned once per summon state
    this.summonRoared = false;      // roar fired once per summon state
    this.summonPending = false;     // second threshold crossed while summoning

    // --- Enrage (P3 <33%) ---
    this.enraged = false;

    // --- Spawn rise + cinematic intro ---
    this.spawnDuration = 2.6;
    this.spawnElapsed = 0;
    this.state = 'spawn';
    this.stateTime = 0;
    this.cinematic = false;
    this.cinematicTimer = 0;
    this.cinematicDuration = 4.5;
    this.cinematicRoared = false;
    this._savedCamPos = new THREE.Vector3();
    this._savedCamQuat = new THREE.Quaternion();
    this._savedFov = 60;

    // --- Collapse death ---
    this.collapseTimer = 0;
    this.collapseDuration = 3.0;
    this.collapsePieces = [];       // { mesh, vel:Vector3, spin:Vector3 }
    this.heartCracked = false;
    this.deathAnimPlayed = false;

    // --- Ground spikes bookkeeping ---
    this.spikePoints = [];          // { x, z, telegraph, spike, hitPlayer }
    this.spikePhase = 'none';       // 'none' | 'telegraph' | 'erupting' | 'standing' | 'sinking'
    this.spikeTimer = 0;

    // --- Stomp wave rings ---
    this.stompRings = [];           // { mesh, material, radius, maxRadius, speed, hitPlayer }
    this.wasAirborne = false;

    // --- Charge Rush bookkeeping ---
    this.chargeDir = new THREE.Vector3(0, 0, 1);
    this.chargeDistance = 0;
    this.chargeHitDone = false;
    this.chargeTelegraph = null;

    // --- Meteor Rain bookkeeping ---
    this.meteorSpots = [];          // { x, z, telegraph, meteor, delay, exploded }
    this.meteorTimer = 0;
    this.meteorSpawned = 0;
    this.meteorTotal = 0;
    this.meteorExploded = 0;

    // --- Molten Breath bookkeeping ---
    this.breathTick = 0;
    this.breathEmberTimer = 0;

    // --- Model ---
    this._buildModel();

    // Start sunk below the terrain; the manager's spawn effect plays with us.
    const groundY = ctx.world ? ctx.world.getHeight(this.position.x, this.position.z) : 0;
    this.position.y = groundY - 12;
    this._groundY = groundY;

    // --- Cinematic intro (SPEC3): starts once the manager's short rise is
    //     done (enemy.rising === false). The boss then drives ctx.camera
    //     directly for 4.5 s while main.js skips player input/camera.
    this._cinematicArmed = true;
  }

  // -------------------------------------------------------------------------
  // Model construction (rig + props)
  // -------------------------------------------------------------------------

  _buildModel() {
    const g = this.group;
    const H = this.height; // 9

    // --- The rig (real rigged character). Falls back to procedural chunks if
    //     the rig assets failed to load. ---
    this.rig = null;
    this.rigOk = false;
    // The stone-skin shader hook is created per boss instance (its uniforms
    // are driven per-frame in animate()).
    const stoneHook = makeStoneSkinHook();
    if (rigAssetsReady()) {
      try {
        this.rig = createRig({
          key: 'boss',
          height: H,
          parts: ['outfit/Male_Peasant_Legs.gltf', 'hair/Hair_Beard.gltf'],
          skinMap: null,
          skinColor: 0x8a8578,
          skinRoughness: 0.95,
          skinEmissiveMap: _crackTexture ? 'assets/villains/boss_cracks.png' : null,
          skinEmissive: 0xff4a10,
          skinEmissiveIntensity: 1.5,
          skinOnBeforeCompile: stoneHook,
          hairColor: 0x3a3a3a,
          clothColor: 0x4a463e,
          eyeGlow: { color: 0xff5a1a, intensity: 14, size: 0.05 },
          hideEyes: true,
          boneScale: {
            // Gaunt, hunched giant: broad chest, heavy arms, thick legs.
            spine_03: [1.12, 1.0, 1.12],
            clavicle_l: [1.1, 1.1, 1.1],
            clavicle_r: [1.1, 1.1, 1.1],
            upperarm_l: [1.25, 1.0, 1.25],
            upperarm_r: [1.25, 1.0, 1.25],
            lowerarm_l: [1.2, 1.0, 1.2],
            lowerarm_r: [1.2, 1.0, 1.2],
            thigh_l: [1.2, 1.0, 1.2],
            thigh_r: [1.2, 1.0, 1.2],
            calf_l: [1.15, 1.0, 1.15],
            calf_r: [1.15, 1.0, 1.15],
          },
          boneRot: {
            spine_02: [0.14, 0, 0],   // slight hunch
            neck_01: [0.1, 0, 0],     // head tilted forward, menacing
          },
        });
        g.add(this.rig.group);
        this.rigOk = true;
        // Expose the magma/stone shader uniforms on the per-instance skin
        // material clone so animate() can drive them.
        const skinMat = this.rig.materials.skin;
        if (skinMat && typeof skinMat.onBeforeCompile === 'function' &&
            skinMat.onBeforeCompile.uniforms) {
          skinMat.userData._bossUniforms = skinMat.onBeforeCompile.uniforms;
        }
      } catch (err) {
        console.warn('[boss] createRig failed — falling back to procedural body:', err);
        this.rig = null;
        this.rigOk = false;
      }
    } else {
      console.warn('[boss] rig assets not ready — falling back to procedural body.');
    }

    // --- Materials for props ---
    const rockMat = enemyMaterial(0x6f6a5e, { roughness: 0.95, flatShading: true });
    const darkRockMat = enemyMaterial(0x55514a, { roughness: 0.98, flatShading: true });
    const stoneMat = enemyMaterial(0x7d7a72, { roughness: 0.9, flatShading: true });

    // Apply the dark_rock_02 PBR maps to the armor-plate materials so the
    // photo-scanned rock geometry reads as real stone (shared per boss).
    if (_rockTextures) {
      for (const m of [rockMat, darkRockMat]) {
        m.map = _rockTextures.map;
        m.normalMap = _rockTextures.normalMap;
        m.normalScale.set(0.8, 0.8);
        m.roughnessMap = _rockTextures.roughnessMap;
        m.roughness = 1.0;
        m.color.set(0x9a958a);
      }
    }

    // Ember-orange glowing heart material (pulsed in animate()).
    const heartMat = new THREE.MeshStandardMaterial({
      color: 0x331100,
      emissive: 0xff5a1f,
      emissiveIntensity: 1.6,
      roughness: 0.4,
      flatShading: true,
    });
    heartMat.userData.baseEmissive = new THREE.Color(0xff5a1f);
    this.heartMaterial = heartMat;

    // Jitter helper: displace vertices of a geometry a little for a rocky look.
    const jitter = (geo, amount) => {
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        pos.setXYZ(
          i,
          pos.getX(i) + rand(-amount, amount),
          pos.getY(i) + rand(-amount, amount),
          pos.getZ(i) + rand(-amount, amount)
        );
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
      return geo;
    };
    this._jitter = jitter;

    // Root group for props (feet at y = 0, facing +Z).
    const root = new THREE.Group();
    g.add(root);
    this.parts = { root };

    if (this.rigOk) {
      const rig = this.rig;
      const S = H / 2.2; // model-space meters per rig-local unit (attach counter-scales)

      // --- Stone crown: jagged dark spikes around the Head bone ---
      const crown = new THREE.Group();
      const crownMat = enemyMaterial(0x2e2b26, { roughness: 0.98, flatShading: true });
      const spikeCount = 7;
      for (let i = 0; i < spikeCount; i++) {
        const a = (i / spikeCount) * Math.PI * 2;
        const spike = new THREE.Mesh(getCrownSpikeGeometry(), crownMat);
        spike.position.set(Math.cos(a) * 0.34 * S, 0.42 * S, Math.sin(a) * 0.34 * S);
        spike.rotation.set(rand(-0.35, 0.35), 0, rand(-0.35, 0.35));
        spike.scale.setScalar(rand(0.8, 1.35) * S);
        spike.castShadow = true;
        crown.add(spike);
      }
      rig.attach('Head', crown, [0, 0.36, -0.02]);
      this.parts.crown = crown;

      // --- Rock armor plates (rock_07 geometry, scaled) ---
      this.armorPlates = [];
      const plateSpots = [
        // [bone, modelPos, scale, rotY]
        ['clavicle_l', [-0.5, 0.18, 0.05], 1.15, 0.4],
        ['clavicle_r', [0.5, 0.18, 0.05], 1.15, -0.7],
        ['lowerarm_l', [-0.12, -0.05, 0.1], 0.7, 1.2],
        ['lowerarm_r', [0.12, -0.05, 0.1], 0.7, 2.1],
        ['calf_l', [-0.05, -0.1, 0.12], 0.75, 0.9],
        ['calf_r', [0.05, -0.1, 0.12], 0.75, 2.6],
        ['spine_03', [0, 0.1, -0.42], 1.3, 1.7],
      ];
      for (let i = 0; i < plateSpots.length; i++) {
        const [bone, pos, scale, rotY] = plateSpots[i];
        const plate = this._makeArmorPlate(rockMat, darkRockMat, i % 2 === 0);
        rig.attach(bone, plate, pos, [rand(-0.3, 0.3), rotY, rand(-0.3, 0.3)]);
        plate.scale.multiplyScalar(scale);
        this.armorPlates.push(plate);
      }

      // --- The three-cornered heart: glowing triangular prism in the chest ---
      const heartGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 3, 1);
      heartGeo.rotateX(Math.PI / 2); // point the triangle out of the chest (+Z)
      const heart = new THREE.Mesh(heartGeo, heartMat);
      heart.castShadow = false;
      rig.attach('spine_03', heart, [0, 0.05, 0.42]);
      this.parts.heart = heart;

      // Inner glow light for the heart (one of the scene's few point lights).
      const heartLight = getBossHeartLight(); heartLight.color.setHex(0xff5a1f); heartLight.intensity = 1.4; heartLight.distance = 16;
      rig.attach('spine_03', heartLight, [0, 0.05, 0.7]);
      this.heartLight = heartLight;

      // --- Giant whetstone (long grey hone stone, ~3.5 m) in the right hand ---
      const whetstone = new THREE.Group();
      const stoneGeo = jitter(new THREE.BoxGeometry(0.85, 3.5, 0.85), 0.12);
      const whetstoneMesh = new THREE.Mesh(stoneGeo, stoneMat);
      whetstoneMesh.position.y = -1.2;
      whetstoneMesh.castShadow = true;
      whetstone.add(whetstoneMesh);
      // Worn bevel tip.
      const tip = new THREE.Mesh(jitter(new THREE.CylinderGeometry(0.12, 0.6, 0.8, 5), 0.07), stoneMat);
      tip.position.y = -3.2;
      tip.castShadow = true;
      whetstone.add(tip);
      rig.attach('hand_r', whetstone, [0, -0.15, 0.1], [0.35, 0, 0]);
      this.parts.whetstone = whetstone;
      this.whetstoneMesh = whetstoneMesh;

      // --- Procedural fallback body (only used when the rig is unavailable) ---
      this._buildFallbackBody(root, rockMat, darkRockMat, stoneMat);

      // --- Hit-flash meshes: rig skin + prop materials ---
      if (this.rig && this.rig.materials.skin) {
        this.hitFlashMeshes.push(this.rig.group);
      }
      this.hitFlashMeshes.push(whetstoneMesh);
    } else {
      // Full procedural fallback (old rock-chunk body).
      this._buildFallbackBody(root, rockMat, darkRockMat, stoneMat, true);
    }

    // --- Orbiting floating rock satellites ---
    this.orbitRocks = [];
    const orbitGeo = jitter(new THREE.DodecahedronGeometry(0.35, 0), 0.08);
    for (let i = 0; i < 6; i++) {
      const rock = new THREE.Mesh(orbitGeo, i % 2 === 0 ? rockMat : darkRockMat);
      rock.castShadow = true;
      g.add(rock);
      this.orbitRocks.push({
        mesh: rock,
        angle: (i / 6) * Math.PI * 2,
        radius: rand(4.2, 5.6),
        height: rand(4.5, 8.0),
        speed: rand(0.5, 0.9) * (i % 2 === 0 ? 1 : -1),
        bobPhase: rand(0, Math.PI * 2),
        spin: new THREE.Vector3(rand(-2, 2), rand(-2, 2), rand(-2, 2)),
      });
    }

    // Animation state.
    this.walkPhase = 0;
    this.idleTime = 0;
    this.stepTimer = 0;
    this._emberTimer = 0;
    this._eyeFlare = 0;

    // Initial clip.
    if (this.rig) this.rig.play('Idle_Loop', { fade: 0.2, timeScale: 0.5 });
  }

  /**
   * Builds one rock_07 armor plate mesh (falls back to a jittered chunk when
   * the model failed to load). Geometry is shared (module-level); the material
   * is per-boss so hit-flash and dispose stay safe.
   */
  _makeArmorPlate(rockMat, darkRockMat, useDark) {
    let mesh;
    if (_rockGeometries && _rockGeometries.length > 0) {
      // Cycle through the unique rock_07 geometries for variety.
      const idx = (this._plateGeoIndex = ((this._plateGeoIndex || 0) + 1) % _rockGeometries.length);
      mesh = new THREE.Mesh(_rockGeometries[idx], useDark ? darkRockMat : rockMat);
    } else {
      const geo = this._jitter(new THREE.DodecahedronGeometry(0.8, 0), 0.18);
      mesh = new THREE.Mesh(geo, useDark ? darkRockMat : rockMat);
    }
    mesh.scale.setScalar(1.4);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Procedural rock-chunk body (fallback when rigFactory assets are missing,
   * and the legs/torso when the rig IS available but we still want chunky
   * knees — here it is only the full fallback).
   */
  _buildFallbackBody(root, rockMat, darkRockMat, stoneMat, full = false) {
    const jitter = this._jitter;
    const H = this.height;

    // --- Legs (stubby stone pillars with knee blocks) ---
    const legGeo = jitter(new THREE.CylinderGeometry(0.85, 1.05, 3.4, 7), 0.12);
    const footGeo = jitter(new THREE.BoxGeometry(1.7, 0.8, 2.3), 0.1);
    for (const side of [-1, 1]) {
      const leg = new THREE.Group();
      leg.position.set(side * 1.15, 3.4, 0);
      const thigh = new THREE.Mesh(legGeo, side < 0 ? rockMat : darkRockMat);
      thigh.position.y = -1.7;
      thigh.castShadow = true;
      leg.add(thigh);
      const knee = new THREE.Mesh(jitter(new THREE.DodecahedronGeometry(0.75, 0), 0.1), rockMat);
      knee.position.y = -1.7;
      knee.castShadow = true;
      leg.add(knee);
      const foot = new THREE.Mesh(footGeo, darkRockMat);
      foot.position.set(0, -3.0, 0.35);
      foot.castShadow = true;
      leg.add(foot);
      root.add(leg);
      this.parts[side < 0 ? 'legL' : 'legR'] = leg;
    }

    // --- Torso: a big cluster of rock chunks ---
    const torso = new THREE.Group();
    torso.position.y = 3.4;
    root.add(torso);
    this.parts.torso = torso;

    const belly = new THREE.Mesh(jitter(new THREE.DodecahedronGeometry(2.1, 1), 0.22), rockMat);
    belly.position.y = 1.6;
    belly.scale.set(1.15, 1.0, 0.95);
    belly.castShadow = true;
    torso.add(belly);

    const chest = new THREE.Mesh(jitter(new THREE.DodecahedronGeometry(2.35, 1), 0.25), rockMat);
    chest.position.set(0, 3.6, 0.1);
    chest.scale.set(1.25, 1.05, 1.0);
    chest.castShadow = true;
    torso.add(chest);

    // --- Cracked chest cavity with the three-cornered stone heart ---
    const cavity = new THREE.Mesh(
      jitter(new THREE.CylinderGeometry(1.15, 1.15, 0.35, 6), 0.08),
      enemyMaterial(0x120a06, { roughness: 1.0, flatShading: true })
    );
    cavity.rotation.x = Math.PI / 2;
    cavity.position.set(0, 3.5, 1.95);
    torso.add(cavity);

    const heartGeo = new THREE.CylinderGeometry(0.72, 0.72, 0.55, 3, 1);
    heartGeo.rotateX(Math.PI / 2);
    const heart = new THREE.Mesh(heartGeo, this.heartMaterial);
    heart.position.set(0, 3.5, 2.1);
    torso.add(heart);
    this.parts.heart = heart;

    const heartLight = getBossHeartLight(); heartLight.color.setHex(0xff5a1f); heartLight.intensity = 1.4; heartLight.distance = 14;
    heartLight.position.set(0, 3.5, 2.8);
    torso.add(heartLight);
    this.heartLight = heartLight;

    // --- Shoulders + arms ---
    const shoulderGeo = jitter(new THREE.DodecahedronGeometry(1.15, 0), 0.18);
    const armGeo = jitter(new THREE.CylinderGeometry(0.62, 0.72, 3.2, 7), 0.1);
    const fistGeo = jitter(new THREE.DodecahedronGeometry(0.85, 0), 0.14);
    for (const side of [-1, 1]) {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 2.7, 4.9, 0);
      const shoulderMesh = new THREE.Mesh(shoulderGeo, rockMat);
      shoulderMesh.castShadow = true;
      shoulder.add(shoulderMesh);
      torso.add(shoulder);
      this.parts[side < 0 ? 'shoulderL' : 'shoulderR'] = shoulder;

      const arm = new THREE.Group();
      arm.position.y = -0.4;
      const armMesh = new THREE.Mesh(armGeo, darkRockMat);
      armMesh.position.y = -1.6;
      armMesh.castShadow = true;
      arm.add(armMesh);
      const fist = new THREE.Mesh(fistGeo, rockMat);
      fist.position.y = -3.3;
      fist.castShadow = true;
      arm.add(fist);
      shoulder.add(arm);
      this.parts[side < 0 ? 'armL' : 'armR'] = arm;
    }

    // --- Giant whetstone in the right fist ---
    const whetstone = new THREE.Group();
    const stoneGeo = jitter(new THREE.BoxGeometry(1.1, 4.6, 1.1), 0.14);
    const whetstoneMesh = new THREE.Mesh(stoneGeo, stoneMat);
    whetstoneMesh.position.y = -1.4;
    whetstoneMesh.castShadow = true;
    whetstone.add(whetstoneMesh);
    const tip = new THREE.Mesh(jitter(new THREE.CylinderGeometry(0.15, 0.75, 1.0, 5), 0.08), stoneMat);
    tip.position.y = -4.1;
    tip.castShadow = true;
    whetstone.add(tip);
    whetstone.position.set(0, -3.3, 0.4);
    whetstone.rotation.x = 0.35;
    this.parts.armR.add(whetstone);
    this.parts.whetstone = whetstone;
    this.whetstoneMesh = whetstoneMesh;

    // --- Head: stone block with ember eyes and a rock crest ---
    const head = new THREE.Group();
    head.position.y = 6.1;
    torso.add(head);
    this.parts.head = head;

    const skull = new THREE.Mesh(jitter(new THREE.BoxGeometry(2.0, 1.7, 1.9), 0.16), rockMat);
    skull.position.y = 0.9;
    skull.castShadow = true;
    head.add(skull);

    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0x1a0800,
      emissive: 0xff8c33,
      emissiveIntensity: 2.2,
      roughness: 0.3,
    });
    eyeMat.userData.baseEmissive = new THREE.Color(0xff8c33);
    this.eyeMaterial = eyeMat;
    const eyeGeo = new THREE.SphereGeometry(0.22, 10, 8);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(-0.5, 1.1, 0.95);
    head.add(eyeL);
    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(0.5, 1.1, 0.95);
    head.add(eyeR);

    // --- Stone crown (fallback) ---
    const crown = new THREE.Group();
    const crownMat = enemyMaterial(0x2e2b26, { roughness: 0.98, flatShading: true });
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      const spike = new THREE.Mesh(getCrownSpikeGeometry(), crownMat);
      spike.position.set(Math.cos(a) * 0.7, 1.7, Math.sin(a) * 0.7);
      spike.rotation.set(rand(-0.3, 0.3), 0, rand(-0.3, 0.3));
      spike.scale.setScalar(rand(1.2, 2.0));
      spike.castShadow = true;
      crown.add(spike);
    }
    head.add(crown);
    this.parts.crown = crown;

    if (full) {
      this.hitFlashMeshes.push(belly, chest, skull, whetstoneMesh);
    }
  }

  // -------------------------------------------------------------------------
  // Phase management
  // -------------------------------------------------------------------------

  _updatePhase() {
    const frac = this.hp / this.maxHp;
    let newPhase = this.phase;
    if (frac > 0.66) newPhase = 1;
    else if (frac > 0.33) newPhase = 2;
    else newPhase = 3;

    if (newPhase !== this.phase) {
      this.phase = newPhase;
      this._phaseTransition();
    }
  }

  _phaseTransition() {
    const ctx = this.ctx;
    if (ctx.audio) ctx.audio.play('bossRoar', { position: this.position });
    if (ctx.effects) {
      _tmpVecA.copy(this.position);
      _tmpVecA.y += this.height * 0.7;
      ctx.effects.rockDebris(_tmpVecA, 24);
      ctx.effects.shake(0.5, 0.5);
      ctx.effects.embers(_tmpVecA, 18);
    }
    if (this.phase === 3) {
      // ENRAGE: magma cracks red-hot, embers x3, faster windups/movement,
      // eyes flare.
      this.enraged = true;
      this._eyeFlare = 1.0;
      if (this.heartMaterial) {
        this.heartMaterial.emissive.setHex(0xff2a08);
        this.heartMaterial.userData.baseEmissive.setHex(0xff2a08);
      }
      if (this.heartLight) this.heartLight.color.setHex(0xff2a08);
      if (this.eyeMaterial) {
        this.eyeMaterial.emissive.setHex(0xff5a1a);
        this.eyeMaterial.userData.baseEmissive.setHex(0xff5a1a);
      }
      if (this.rig && this.rig.materials.eyeGlow) {
        this.rig.materials.eyeGlow.color.setHex(0xff5a1a).multiplyScalar(14 * 0.35);
      }
      if (ctx.hud && ctx.hud.message) {
        ctx.hud.message('Hrungnir\u2019s heart burns red with rage!', 3, true);
      }
    }
  }

  _attackSpeedMul() {
    // P3 enrage: attacks wind up / recover faster.
    return this.enraged ? 0.7 : 1.0;
  }

  _moveSpeedMul() {
    return this.enraged ? 1.3 : 1.0;
  }

  // -------------------------------------------------------------------------
  // State machine (AI)
  // -------------------------------------------------------------------------

  think(dt) {
    this._updatePhase();

    // One-time summons at the phase thresholds. The flags are set the moment
    // the summon is TRIGGERED (not when it completes), so each threshold can
    // only ever fire once. At most one summon per check: if both thresholds
    // are crossed at once, the second is deferred until the first finishes.
    const frac = this.hp / this.maxHp;
    if (this.state !== 'summon') {
      if (!this.summoned66 && frac <= 0.66) {
        this.summoned66 = true;
        this.summonSpawned = false;
        this.summonPending = !this.summoned33 && frac <= 0.33;
        this._enterState('summon');
        return;
      }
      if (!this.summoned33 && frac <= 0.33) {
        this.summoned33 = true;
        this.summonSpawned = false;
        this.summonPending = false;
        this._enterState('summon');
        return;
      }
    }

    const player = this.ctx.player;
    const dist = this.distanceToPlayer();

    switch (this.state) {
      case 'chase': {
        this._updateChase(dt, dist);
        break;
      }
      case 'smashWindup':
      case 'smash':
      case 'smashRecover':
        this._updateSmash(dt);
        break;
      case 'spikesCast':
        this._updateSpikesCast(dt);
        break;
      case 'hurlWindup':
      case 'hurl':
      case 'hurlRecover':
        this._updateHurl(dt);
        break;
      case 'stompCrouch':
      case 'stompAir':
      case 'stompLand':
        this._updateStomp(dt);
        break;
      case 'summon':
        this._updateSummon(dt);
        break;
      case 'chargeRoar':
      case 'chargeTelegraph':
      case 'chargeDash':
      case 'chargeEnd':
        this._updateCharge(dt);
        break;
      case 'meteorCast':
        this._updateMeteorRain(dt);
        break;
      case 'breathInhale':
      case 'breath':
      case 'breathRecover':
        this._updateBreath(dt);
        break;
      default:
        this._enterState('chase');
        break;
    }
  }

  _enterState(state) {
    this.state = state;
    this.stateTime = 0;
  }

  /** Maps the current state to a rig clip (cross-faded). */
  _playClip(name, opts) {
    if (this.rig && name) this.rig.play(name, opts);
  }

  /** Maps the current state to a one-shot rig clip; returns its duration. */
  _playClipOnce(name, opts) {
    if (this.rig && name) return this.rig.playOnce(name, opts);
    return 0;
  }

  // --- Chase + attack selection ---
  _updateChase(dt, dist) {
    const player = this.ctx.player;
    if (!player || !player.alive) {
      // Idle menace: slowly face the altar.
      this.faceTowards(_tmpVecA.set(0, this.position.y, 0), dt, 2);
      this._playClip('Idle_Loop', { timeScale: 0.5 });
      return;
    }

    // Face and close in on the player.
    const speed = this.speed * this._moveSpeedMul();
    if (dist > this.radius + player.radius + 1.2) {
      this.moveTowards(player.position, speed, dt);
      // Walk_Loop natural ~1.4 m/s; timeScale matched to actual speed.
      this._playClip('Walk_Loop', { timeScale: clamp(speed / 1.4, 0.6, 1.8) });
    } else {
      this.faceTowards(player.position, dt, 6);
      this._playClip('Idle_Loop', { timeScale: 0.5 });
    }

    // Attack selection (all attacks are cooldown-gated and telegraphed).
    if (this.attackCooldown > 0) return;

    // 6. Charge Rush — P2+, player 10–35 m away.
    if (this.phase >= 2 && dist >= 10 && dist <= 35 && this.chargeCd <= 0) {
      this._startCharge();
      return;
    }
    // 8. Molten Breath — P2+, player within 14 m in front.
    if (this.phase >= 2 && dist < 14 && this.breathCd <= 0 && this._playerInFrontCone()) {
      this._startBreath();
      return;
    }
    // 3. Whetstone Hurl — only at long range.
    if (dist > 12 && this.hurlCd <= 0) {
      this._startHurl();
      return;
    }
    // 4. Stone Stomp Wave — P2+, mid range.
    if (this.phase >= 2 && dist > 5 && dist < 26 && this.stompCd <= 0) {
      this._startStomp();
      return;
    }
    // 2. Ground Spikes — mid/long range, ring pattern around the player.
    if (dist > 4 && dist < 34 && this.spikesCd <= 0) {
      this._startSpikes();
      return;
    }
    // 1. Whetstone Smash — close range.
    if (dist < this.radius + 6.5 && this.smashCd <= 0) {
      this._startSmash();
      return;
    }
  }

  /** True when the player is inside the boss's front 45° cone within 14 m. */
  _playerInFrontCone() {
    const player = this.ctx.player;
    if (!player || !player.position) return false;
    const dx = player.position.x - this.position.x;
    const dz = player.position.z - this.position.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist > 14) return false;
    const yaw = this.group.rotation.y;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const dot = (dx * fx + dz * fz) / Math.max(dist, 0.001);
    // 45° full cone → half-angle 22.5° → cos ≈ 0.924.
    return dot >= 0.924;
  }

  // --- 1. Whetstone Smash ---
  _startSmash() {
    this.smashCd = rand(5.0, 7.0) * this._attackSpeedMul();
    this._enterState('smashWindup');
    this.smashHitDone = false;

    // Telegraph: circle of radius 5 centered in front of the boss.
    const yaw = this.group.rotation.y;
    _tmpVecA.set(
      this.position.x + Math.sin(yaw) * 5,
      this.position.y,
      this.position.z + Math.cos(yaw) * 5
    );
    this.smashCenter = _tmpVecA.clone();
    this.smashTelegraph = makeTelegraph(this.ctx, this.smashCenter, 5, 1.1 * this._attackSpeedMul());
    if (this.ctx.audio) this.ctx.audio.play('giantRoar', { position: this.position, pitch: 0.7 });
    this._playClipOnce('Sword_Heavy_Combo', { window: [0.1, 0.75], timeScale: 1 / this._attackSpeedMul() });
  }

  _updateSmash(dt) {
    const windup = 1.1 * this._attackSpeedMul();
    if (this.state === 'smashWindup') {
      // Keep facing the player during windup (slowly).
      if (this.ctx.player) this.faceTowards(this.ctx.player.position, dt, 3);
      if (this.stateTime >= windup) {
        this._enterState('smash');
        // Telegraph completes on its own; we simply stop tracking it.
        this.smashTelegraph = null;
      }
      return;
    }
    if (this.state === 'smash') {
      // Impact happens once, shortly into the smash animation.
      if (!this.smashHitDone && this.stateTime >= 0.18) {
        this.smashHitDone = true;
        this._smashImpact();
        this._enterState('smashRecover');
      }
      return;
    }
    // smashRecover
    if (this.stateTime >= 1.1 * this._attackSpeedMul()) {
      this._enterState('chase');
      this.attackCooldown = 0.4;
    }
  }

  _smashImpact() {
    const ctx = this.ctx;
    const player = ctx.player;
    const center = this.smashCenter;

    // Damage: player inside the telegraph circle.
    if (player && player.alive && center) {
      const dx = player.position.x - center.x;
      const dz = player.position.z - center.z;
      if (Math.sqrt(dx * dx + dz * dz) <= 5 + player.radius) {
        player.takeDamage(40, this.position);
      }
    }

    // Feedback.
    _tmpVecA.copy(center || this.position);
    _tmpVecA.y = (ctx.world ? ctx.world.getHeight(_tmpVecA.x, _tmpVecA.z) : 0) + 0.2;
    if (ctx.effects) {
      ctx.effects.shockwave(_tmpVecA, 7, 0xcc9966, 0.6);
      ctx.effects.rockDebris(_tmpVecA, 26);
      ctx.effects.dust(_tmpVecA, 16);
      ctx.effects.shake(0.8, 0.5);
      ctx.effects.groundDecal(_tmpVecA, 4.5, 0x3a3128, 6);
    }
    if (ctx.audio) {
      ctx.audio.play('slam', { position: this.position });
      ctx.audio.play('rockImpact', { position: this.position });
    }
  }

  // --- 2. Ground Spikes ---
  _startSpikes() {
    this.spikesCd = rand(8.0, 11.0) * this._attackSpeedMul();
    this._enterState('spikesCast');
    this.spikePoints = [];
    this.spikePhase = 'telegraph';
    this.spikeTimer = 0;
    this.spikeHitDone = false;

    const player = this.ctx.player;
    if (!player) return;

    // 6–10 circles of radius 2 around the player, arranged in rings.
    const count = randInt(6, 10);
    const ringCount = count <= 6 ? 1 : 2;
    const perRing = Math.ceil(count / ringCount);
    const ringRadii = ringCount === 1 ? [4.5] : [3.0, 6.0];
    let placed = 0;
    for (let r = 0; r < ringCount && placed < count; r++) {
      const n = Math.min(perRing, count - placed);
      const baseAngle = rand(0, Math.PI * 2);
      for (let i = 0; i < n; i++) {
        const a = baseAngle + (i / n) * Math.PI * 2;
        const x = player.position.x + Math.cos(a) * ringRadii[r];
        const z = player.position.z + Math.sin(a) * ringRadii[r];
        const pos = _tmpVecA.set(x, 0, z).clone();
        const telegraph = makeTelegraph(this.ctx, pos, 2, 1.2, 0xff6633);
        this.spikePoints.push({ x, z, telegraph, spike: null, hitPlayer: false });
        placed++;
      }
    }
    if (this.ctx.audio) this.ctx.audio.play('giantRoar', { position: this.position, pitch: 1.2 });
    this._playClipOnce('Spell_Simple_Shoot', { window: [0, 1], timeScale: 1 / this._attackSpeedMul() });
  }

  _updateSpikesCast(dt) {
    // The telegraphs run for 1.2 s (managed by enemyBase's telegraph system).
    // After that, spikes erupt.
    if (this.spikePhase === 'telegraph') {
      if (this.stateTime >= 1.2) {
        this.spikePhase = 'erupting';
        this.spikeTimer = 0;
        this._eruptSpikes();
      }
      // Boss stands menacingly while casting.
      if (this.ctx.player) this.faceTowards(this.ctx.player.position, dt, 4);
      return;
    }
    if (this.spikePhase === 'erupting') {
      this.spikeTimer += dt;
      const t = clamp(this.spikeTimer / 0.3, 0, 1);
      const eased = easeOutCubic(t);
      for (const p of this.spikePoints) {
        if (p.spike) p.spike.scale.y = Math.max(0.001, eased);
      }
      if (t >= 1) {
        this.spikePhase = 'standing';
        this.spikeTimer = 0;
        this._spikeDamageCheck();
      }
      return;
    }
    if (this.spikePhase === 'standing') {
      this.spikeTimer += dt;
      if (this.spikeTimer >= 1.4) {
        this.spikePhase = 'sinking';
        this.spikeTimer = 0;
      }
      return;
    }
    if (this.spikePhase === 'sinking') {
      this.spikeTimer += dt;
      const t = clamp(this.spikeTimer / 0.8, 0, 1);
      const s = Math.max(0.001, 1 - easeInCubic(t));
      for (const p of this.spikePoints) {
        if (p.spike) p.spike.scale.y = s;
      }
      if (t >= 1) {
        this._removeSpikes();
        this._enterState('chase');
        this.attackCooldown = 0.6;
      }
      return;
    }
    // Fallback safety (should not happen).
    this._removeSpikes();
    this._enterState('chase');
  }

  _eruptSpikes() {
    const ctx = this.ctx;
    for (const p of this.spikePoints) {
      const groundY = ctx.world ? ctx.world.getHeight(p.x, p.z) : 0;
      const mat = enemyMaterial(0x6b665c, { roughness: 0.95, flatShading: true });
      const spike = new THREE.Mesh(getSpikeGeometry(), mat);
      spike.position.set(p.x, groundY - 0.1, p.z);
      spike.rotation.y = rand(0, Math.PI * 2);
      spike.scale.y = 0.001;
      spike.castShadow = true;
      ctx.scene.add(spike);
      p.spike = spike;
      if (ctx.audio) ctx.audio.play('rockImpact', { position: _tmpVecB.set(p.x, groundY, p.z), pitch: rand(0.8, 1.3) });
      if (ctx.effects) ctx.effects.dust(_tmpVecB.set(p.x, groundY + 0.3, p.z), 6);
    }
    if (ctx.audio) ctx.audio.play('slam', { position: this.position, pitch: 1.3 });
    if (ctx.effects) ctx.effects.shake(0.35, 0.35);
  }

  _spikeDamageCheck() {
    const player = this.ctx.player;
    if (!player || !player.alive) return;
    let hit = false;
    for (const p of this.spikePoints) {
      const dx = player.position.x - p.x;
      const dz = player.position.z - p.z;
      if (Math.sqrt(dx * dx + dz * dz) <= 2 + player.radius * 0.5) {
        hit = true;
        break;
      }
    }
    if (hit && !this.spikeHitDone) {
      this.spikeHitDone = true;
      player.takeDamage(30, this.position);
    }
  }

  _removeSpikes() {
    for (const p of this.spikePoints) {
      if (p.spike) {
        if (p.spike.parent) p.spike.parent.remove(p.spike);
        p.spike.geometry = null; // shared geometry — do not dispose
        p.spike.material.dispose();
        p.spike = null;
      }
    }
    this.spikePoints = [];
    this.spikePhase = 'none';
  }

  // --- 3. Whetstone Hurl ---
  _startHurl() {
    this.hurlCd = rand(7.0, 9.5) * this._attackSpeedMul();
    this._enterState('hurlWindup');
    this.hurlThrown = false;
    if (this.ctx.audio) this.ctx.audio.play('swing', { position: this.position, pitch: 0.5 });
    this._playClipOnce('OverhandThrow', { window: [0.1, 0.8], timeScale: 1 / this._attackSpeedMul() });
  }

  _updateHurl(dt) {
    if (this.state === 'hurlWindup') {
      if (this.ctx.player) this.faceTowards(this.ctx.player.position, dt, 4);
      if (this.stateTime >= 1.0 * this._attackSpeedMul()) {
        this._enterState('hurl');
      }
      return;
    }
    if (this.state === 'hurl') {
      if (!this.hurlThrown && this.stateTime >= 0.2) {
        this.hurlThrown = true;
        this._throwWhetstone();
        this._enterState('hurlRecover');
      }
      return;
    }
    // hurlRecover
    if (this.stateTime >= 1.0 * this._attackSpeedMul()) {
      this._enterState('chase');
      this.attackCooldown = 0.5;
    }
  }

  _throwWhetstone() {
    const ctx = this.ctx;
    const player = ctx.player;
    if (!player) return;

    // Release point: the right fist / whetstone world position.
    if (this.parts.whetstone) {
      this.parts.whetstone.getWorldPosition(_tmpVecA);
    } else {
      _tmpVecA.copy(this.position);
      _tmpVecA.y += this.height * 0.7;
    }

    // Aim at the player's current position (the manager lobbs it in an arc).
    _tmpVecB.copy(player.position);
    _tmpVecB.y += 1.0;

    if (ctx.enemies && ctx.enemies.spawnProjectile) {
      ctx.enemies.spawnProjectile({
        kind: 'whetstone',
        from: _tmpVecA,
        to: _tmpVecB,
        speed: 22,
        damage: 35,
        arcHeight: 7,
        radius: 3.5, // explosion AoE per boss spec
      });
    }
    if (ctx.audio) ctx.audio.play('throw', { position: this.position, pitch: 0.55 });
    if (ctx.effects) ctx.effects.shake(0.2, 0.2);
  }

  // --- 4. Stone Stomp Wave (P2+) ---
  _startStomp() {
    this.stompCd = rand(11.0, 14.0) * this._attackSpeedMul();
    this._enterState('stompCrouch');
    this.stompRingsSpawned = false;
    if (this.ctx.audio) this.ctx.audio.play('giantRoar', { position: this.position, pitch: 0.8 });
    this._playClipOnce('NinjaJump_Start', { window: [0, 1], timeScale: 1 / this._attackSpeedMul() });
  }

  _updateStomp(dt) {
    if (this.state === 'stompCrouch') {
      if (this.ctx.player) this.faceTowards(this.ctx.player.position, dt, 5);
      if (this.stateTime >= 0.45 * this._attackSpeedMul()) {
        // Leap toward the player and up; base gravity brings us down.
        const player = this.ctx.player;
        this._enterState('stompAir');
        this.wasAirborne = true;
        this.velocity.y = 15;
        if (player) {
          const dx = player.position.x - this.position.x;
          const dz = player.position.z - this.position.z;
          const dist = Math.sqrt(dx * dx + dz * dz);
          if (dist > 0.5) {
            const leapSpeed = Math.min(10, dist / 1.1);
            this.knockback.x = (dx / dist) * leapSpeed;
            this.knockback.z = (dz / dist) * leapSpeed;
          }
        }
      }
      return;
    }
    if (this.state === 'stompAir') {
      // Wait until we land (base update applies gravity and snaps to ground).
      const groundY = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
      if (this.position.y <= groundY + 0.01 && this.velocity.y <= 0) {
        this._enterState('stompLand');
        this._spawnStompRings();
        this._playClipOnce('NinjaJump_Land', { window: [0, 1] });
      }
      return;
    }
    // stompLand: brief impact pause, then back to chase.
    if (this.stateTime >= 0.7) {
      this._enterState('chase');
      this.attackCooldown = 0.8;
    }
  }

  _spawnStompRings() {
    const ctx = this.ctx;
    // Three expanding rings, all reaching max radius over ~1.5 s.
    const maxRadius = 24;
    const speeds = [maxRadius / 1.5, (maxRadius * 0.72) / 1.5, (maxRadius * 0.45) / 1.5];
    const colors = [0xffaa55, 0xff7733, 0xffcc77];
    for (let i = 0; i < 3; i++) {
      const material = new THREE.MeshBasicMaterial({
        color: colors[i],
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(getRingGeometry(), material);
      const groundY = ctx.world ? ctx.world.getHeight(this.position.x, this.position.z) : 0;
      mesh.position.set(this.position.x, groundY + 0.25, this.position.z);
      mesh.scale.set(0.5, 1, 0.5);
      mesh.renderOrder = 6;
      ctx.scene.add(mesh);
      this.stompRings.push({
        mesh,
        material,
        radius: 0.5,
        maxRadius,
        speed: speeds[i],
        hitPlayer: false,
      });
    }

    // Impact feedback.
    _tmpVecA.copy(this.position);
    _tmpVecA.y = (ctx.world ? ctx.world.getHeight(_tmpVecA.x, _tmpVecA.z) : 0) + 0.2;
    if (ctx.effects) {
      ctx.effects.shockwave(_tmpVecA, 10, 0xffaa66, 0.7);
      ctx.effects.rockDebris(_tmpVecA, 30);
      ctx.effects.dust(_tmpVecA, 20);
      ctx.effects.shake(0.9, 0.6);
      ctx.effects.groundDecal(_tmpVecA, 6, 0x3a3128, 8);
    }
    if (ctx.audio) {
      ctx.audio.play('slam', { position: this.position });
      ctx.audio.play('rockImpact', { position: this.position, pitch: 0.6 });
    }
  }

  _updateStompRings(dt) {
    const ctx = this.ctx;
    const player = ctx.player;
    for (let i = this.stompRings.length - 1; i >= 0; i--) {
      const ring = this.stompRings[i];
      ring.radius += ring.speed * dt;
      ring.mesh.scale.set(ring.radius, 1, ring.radius);
      // Fade out as it approaches max radius.
      const frac = ring.radius / ring.maxRadius;
      ring.material.opacity = 0.9 * (1 - frac * frac);

      // Damage: player within the ring band (±0.8) AND grounded (jump avoids it!).
      if (player && player.alive && !ring.hitPlayer) {
        const dx = player.position.x - ring.mesh.position.x;
        const dz = player.position.z - ring.mesh.position.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (Math.abs(dist - ring.radius) <= 0.8 && player.grounded === true) {
          ring.hitPlayer = true;
          player.takeDamage(25, ring.mesh.position);
        }
      }

      if (ring.radius >= ring.maxRadius) {
        if (ring.mesh.parent) ring.mesh.parent.remove(ring.mesh);
        ring.material.dispose();
        this.stompRings.splice(i, 1);
      }
    }
  }

  // --- 5. Summon (once at 66% and once at 33% hp) ---
  _updateSummon(dt) {
    const ctx = this.ctx;
    const duration = 2.0;
    // Roar at the start (guarded by a flag so it fires exactly once).
    if (!this.summonRoared) {
      this.summonRoared = true;
      if (ctx.audio) ctx.audio.play('bossRoar', { position: this.position });
      if (ctx.effects) {
        _tmpVecA.copy(this.position);
        _tmpVecA.y += this.height * 0.7;
        ctx.effects.embers(_tmpVecA, 24);
        ctx.effects.shake(0.5, 0.6);
      }
      if (ctx.hud && ctx.hud.message) {
        ctx.hud.message('Hrungnir calls the host of the dead!', 2.5, true);
      }
      this._playClip('Spell_Simple_Enter', { loop: false, fade: 0.2 });
    }
    // Spawn 4 draugr + 2 wolves around him once, at the midpoint of the roar.
    if (!this.summonSpawned && this.stateTime >= duration * 0.5) {
      this.summonSpawned = true;
      if (ctx.enemies && ctx.enemies.spawn) {
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + rand(-0.3, 0.3);
          const r = rand(8, 12);
          const x = this.position.x + Math.cos(a) * r;
          const z = this.position.z + Math.sin(a) * r;
          _tmpVecA.set(x, 0, z);
          if (ctx.world) _tmpVecA.y = ctx.world.getHeight(x, z);
          ctx.enemies.spawn('draugr', _tmpVecA);
        }
        for (let i = 0; i < 2; i++) {
          const a = rand(0, Math.PI * 2);
          const r = rand(9, 13);
          const x = this.position.x + Math.cos(a) * r;
          const z = this.position.z + Math.sin(a) * r;
          _tmpVecA.set(x, 0, z);
          if (ctx.world) _tmpVecA.y = ctx.world.getHeight(x, z);
          ctx.enemies.spawn('wolf', _tmpVecA);
        }
      }
    }
    // Hold the raised-arms pose while summoning (Spell_Simple_Enter clamps).
    if (this.stateTime >= duration) {
      // Return to the normal attack cycle with a cooldown. If the second hp
      // threshold was crossed while summoning, run that summon now.
      this.summonRoared = false;
      this.attackCooldown = 1.5;
      if (this.summonPending) {
        this.summonPending = false;
        this.summoned33 = true;
        this.summonSpawned = false;
        this._enterState('summon');
      } else {
        this._enterState('chase');
      }
    }
  }

  // --- 6. Charge Rush (P2+, player 10–35 m away) ---
  _startCharge() {
    this.chargeCd = rand(10.0, 13.0) * this._attackSpeedMul();
    this._enterState('chargeRoar');
    this.chargeHitDone = false;
    this.chargeDistance = 0;
    this.chargeTelegraph = null;

    // Lock the dash direction toward the player now.
    const player = this.ctx.player;
    if (player && player.position) {
      const dx = player.position.x - this.position.x;
      const dz = player.position.z - this.position.z;
      const len = Math.max(Math.sqrt(dx * dx + dz * dz), 0.001);
      this.chargeDir.set(dx / len, 0, dz / len);
      this.group.rotation.y = Math.atan2(this.chargeDir.x, this.chargeDir.z);
    }

    if (this.ctx.audio) this.ctx.audio.play('bossRoar', { position: this.position, pitch: 0.85 });
    if (this.ctx.effects) this.ctx.effects.shake(0.35, 0.4);
    this._playClip('Spell_Simple_Enter', { loop: false, fade: 0.15 });
  }

  _updateCharge(dt) {
    const ctx = this.ctx;
    const player = ctx.player;

    if (this.state === 'chargeRoar') {
      // 0.6 s roar windup, locked facing the dash direction.
      if (this.stateTime >= 0.6 * this._attackSpeedMul()) {
        this._enterState('chargeTelegraph');
        // Long red rectangle telegraph toward the player (width 4 m, 30 m).
        const len = 30;
        const cx = this.position.x + this.chargeDir.x * (len / 2);
        const cz = this.position.z + this.chargeDir.z * (len / 2);
        const yaw = Math.atan2(this.chargeDir.x, this.chargeDir.z);
        this.chargeTelegraph = this._makeRectTelegraph(cx, cz, 4, len, yaw, 0.8 * this._attackSpeedMul());
      }
      return;
    }

    if (this.state === 'chargeTelegraph') {
      if (this.stateTime >= 0.8 * this._attackSpeedMul()) {
        this._enterState('chargeDash');
        this._removeRectTelegraph();
        this._playClip('Sword_Dash', { loop: false, fade: 0.1 });
        if (ctx.audio) ctx.audio.play('swing', { position: this.position, pitch: 0.4 });
      }
      return;
    }

    if (this.state === 'chargeDash') {
      const speed = 22;
      const step = speed * dt;
      this.position.x += this.chargeDir.x * step;
      this.position.z += this.chargeDir.z * step;
      this.chargeDistance += step;

      // Trailing rock debris + heavy shake while charging.
      if (ctx.effects) {
        _tmpVecA.copy(this.position);
        _tmpVecA.y += 0.3;
        if (Math.random() < 0.5) ctx.effects.rockDebris(_tmpVecA, 3);
        const d = this.distanceToPlayer();
        if (d < 30) ctx.effects.shake(0.25 * (1 - d / 30) + 0.08, 0.12);
      }

      // Player hit: 35 dmg + big knockback (once per charge).
      if (player && player.alive && !this.chargeHitDone) {
        const dx = player.position.x - this.position.x;
        const dz = player.position.z - this.position.z;
        if (Math.sqrt(dx * dx + dz * dz) <= this.radius + player.radius + 1.2) {
          this.chargeHitDone = true;
          player.takeDamage(35, this.position);
          if (player.velocity) {
            player.velocity.x += this.chargeDir.x * 22;
            player.velocity.z += this.chargeDir.z * 22;
            player.velocity.y = Math.max(player.velocity.y, 8);
          }
          if (ctx.effects) {
            _tmpVecB.copy(player.position);
            _tmpVecB.y += 1.2;
            ctx.effects.sparks(_tmpVecB, 0xff7733, 24, 10);
            ctx.effects.shake(0.7, 0.4);
          }
          if (ctx.audio) ctx.audio.play('heavyHit', { position: this.position });
        }
      }

      // Stop at the end of the 30 m dash with a slam.
      if (this.chargeDistance >= 30) {
        this._enterState('chargeEnd');
        this._chargeSlam();
      }
      return;
    }

    // chargeEnd: brief recovery slam pause.
    if (this.stateTime >= 0.8) {
      this._enterState('chase');
      this.attackCooldown = 0.8;
    }
  }

  _chargeSlam() {
    const ctx = this.ctx;
    _tmpVecA.copy(this.position);
    _tmpVecA.y = (ctx.world ? ctx.world.getHeight(_tmpVecA.x, _tmpVecA.z) : 0) + 0.2;
    if (ctx.effects) {
      ctx.effects.shockwave(_tmpVecA, 8, 0xcc8855, 0.6);
      ctx.effects.rockDebris(_tmpVecA, 24);
      ctx.effects.dust(_tmpVecA, 14);
      ctx.effects.shake(0.7, 0.5);
      ctx.effects.groundDecal(_tmpVecA, 4, 0x3a3128, 6);
    }
    if (ctx.audio) {
      ctx.audio.play('slam', { position: this.position });
      ctx.audio.play('rockImpact', { position: this.position, pitch: 0.7 });
    }
  }

  /**
   * Builds a long rectangle telegraph on the ground (charge lane).
   * Returns { mesh, materials } for manual cleanup.
   */
  _makeRectTelegraph(cx, cz, width, length, yaw, duration) {
    const ctx = this.ctx;
    const group = new THREE.Group();
    const groundY = ctx.world ? ctx.world.getHeight(cx, cz) : 0;
    group.position.set(cx, groundY + 0.07, cz);
    group.rotation.y = yaw;

    const fillMaterial = new THREE.MeshBasicMaterial({
      color: 0xff3322,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const fillGeo = new THREE.PlaneGeometry(width, length);
    fillGeo.rotateX(-Math.PI / 2);
    const fill = new THREE.Mesh(fillGeo, fillMaterial);
    fill.renderOrder = 4;
    group.add(fill);

    const edgeMaterial = new THREE.MeshBasicMaterial({
      color: 0xff5533,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    // Two long edge strips.
    const edgeGeo = new THREE.PlaneGeometry(0.35, length);
    edgeGeo.rotateX(-Math.PI / 2);
    const edgeL = new THREE.Mesh(edgeGeo, edgeMaterial);
    edgeL.position.x = -width / 2;
    edgeL.renderOrder = 5;
    group.add(edgeL);
    const edgeR = new THREE.Mesh(edgeGeo, edgeMaterial);
    edgeR.position.x = width / 2;
    edgeR.renderOrder = 5;
    group.add(edgeR);

    ctx.scene.add(group);
    const telegraph = { group, fill, fillMaterial, edgeMaterial, fillGeo, edgeGeo, duration, elapsed: 0 };
    this._rectTelegraphs = this._rectTelegraphs || [];
    this._rectTelegraphs.push(telegraph);
    return telegraph;
  }

  _updateRectTelegraphs(dt) {
    if (!this._rectTelegraphs) return;
    for (let i = this._rectTelegraphs.length - 1; i >= 0; i--) {
      const t = this._rectTelegraphs[i];
      t.elapsed += dt;
      const frac = clamp(t.elapsed / t.duration, 0, 1);
      // Fill grows along the lane; edges pulse.
      t.fill.scale.z = Math.max(0.001, frac);
      t.fillMaterial.opacity = 0.25 + 0.25 * frac;
      t.edgeMaterial.opacity = 0.6 + 0.4 * Math.abs(Math.sin(t.elapsed * 14));
      if (frac >= 1) this._removeRectTelegraph(t);
    }
  }

  _removeRectTelegraph(only = null) {
    if (!this._rectTelegraphs) return;
    const list = only ? [only] : this._rectTelegraphs.slice();
    for (const t of list) {
      const idx = this._rectTelegraphs.indexOf(t);
      if (idx !== -1) this._rectTelegraphs.splice(idx, 1);
      if (t.group.parent) t.group.parent.remove(t.group);
      t.fillGeo.dispose();
      t.edgeGeo.dispose();
      t.fillMaterial.dispose();
      t.edgeMaterial.dispose();
    }
  }

  // --- 7. Meteor Rain (P3 only, cooldown 12 s) ---
  _startMeteorRain() {
    this.meteorCd = 12.0;
    this._enterState('meteorCast');
    this.meteorSpots = [];
    this.meteorTimer = 0;
    this.meteorSpawned = 0;
    this.meteorTotal = randInt(10, 14);
    this.meteorExploded = 0;
    this._playClip('Spell_Simple_Idle_Loop', { fade: 0.25 });
    if (this.ctx.audio) this.ctx.audio.play('bossRoar', { position: this.position, pitch: 0.75 });
    if (this.ctx.hud && this.ctx.hud.message) {
      this.ctx.hud.message('HRUNGNIR CALLS THE FALLING STARS!', 2.2, true);
    }
  }

  _updateMeteorRain(dt) {
    const ctx = this.ctx;
    const player = ctx.player;
    this.meteorTimer += dt;

    // Spawn telegraphed circles: one always targeting the player's CURRENT
    // position, the rest scattered near/around the player, over 4 s.
    const spawnInterval = 4.0 / this.meteorTotal;
    while (this.meteorSpawned < this.meteorTotal && this.meteorTimer >= this.meteorSpawned * spawnInterval) {
      const idx = this.meteorSpawned++;
      let x, z;
      if (idx === 0 && player && player.position) {
        x = player.position.x;
        z = player.position.z;
      } else if (player && player.position) {
        const a = rand(0, Math.PI * 2);
        const r = rand(2, 12);
        x = player.position.x + Math.cos(a) * r;
        z = player.position.z + Math.sin(a) * r;
      } else {
        const a = rand(0, Math.PI * 2);
        const r = rand(4, 14);
        x = this.position.x + Math.cos(a) * r;
        z = this.position.z + Math.sin(a) * r;
      }
      // Clamp inside the arena.
      if (ctx.world) {
        const rr = Math.sqrt(x * x + z * z);
        if (rr > ctx.world.playRadius - 4) {
          const s = (ctx.world.playRadius - 4) / rr;
          x *= s;
          z *= s;
        }
      }
      const pos = _tmpVecA.set(x, 0, z).clone();
      const telegraph = makeTelegraph(ctx, pos, 2.5, 1.6, 0xff4422);
      this.meteorSpots.push({
        x, z, telegraph,
        meteor: null,
        delay: 1.6,          // seconds until impact (telegraph duration)
        exploded: false,
      });
    }

    // Update each spot: telegraph → falling flaming rock → explosion.
    for (const spot of this.meteorSpots) {
      if (spot.exploded) continue;
      spot.delay -= dt;
      if (!spot.meteor && spot.delay <= 0.9) {
        // Spawn the flaming rock falling from the sky.
        const groundY = ctx.world ? ctx.world.getHeight(spot.x, spot.z) : 0;
        const mat = enemyMaterial(0x3a2018, {
          emissive: 0xff5a1a,
          emissiveIntensity: 2.5,
          roughness: 0.9,
          flatShading: true,
        });
        const meteor = new THREE.Mesh(getMeteorGeometry(), mat);
        meteor.position.set(spot.x + rand(-2, 2), groundY + 42, spot.z + rand(-2, 2));
        meteor.castShadow = true;
        ctx.scene.add(meteor);
        spot.meteor = meteor;
        spot.fallSpeed = 40;
        if (ctx.audio) ctx.audio.play('throw', { position: _tmpVecB.set(spot.x, groundY, spot.z), pitch: 0.5, volume: 0.5 });
      }
      if (spot.meteor) {
        spot.meteor.position.y -= spot.fallSpeed * dt;
        spot.meteor.rotation.x += 4 * dt;
        spot.meteor.rotation.z += 3 * dt;
        if (ctx.effects && Math.random() < 0.6) {
          ctx.effects.embers(spot.meteor.position, 2);
        }
        if (spot.meteor.position.y <= (ctx.world ? ctx.world.getHeight(spot.x, spot.z) : 0) + 0.5) {
          this._explodeMeteor(spot);
        }
      }
    }

    // End when every meteor has exploded.
    if (this.meteorSpawned >= this.meteorTotal && this.meteorExploded >= this.meteorTotal) {
      this._cleanupMeteors();
      this._enterState('chase');
      this.attackCooldown = 1.0;
    }
  }

  _explodeMeteor(spot) {
    const ctx = this.ctx;
    spot.exploded = true;
    this.meteorExploded++;

    // Remove the falling rock.
    if (spot.meteor) {
      if (spot.meteor.parent) spot.meteor.parent.remove(spot.meteor);
      spot.meteor.material.dispose(); // shared geometry — keep
      spot.meteor = null;
    }

    // Damage: 30 within radius 2.5 of the impact.
    const player = ctx.player;
    if (player && player.alive) {
      const dx = player.position.x - spot.x;
      const dz = player.position.z - spot.z;
      if (Math.sqrt(dx * dx + dz * dz) <= 2.5 + player.radius) {
        player.takeDamage(30, _tmpVecB.set(spot.x, 0, spot.z));
      }
    }

    // Explosion feedback: embers + rockDebris + scorch.
    const groundY = ctx.world ? ctx.world.getHeight(spot.x, spot.z) : 0;
    _tmpVecA.set(spot.x, groundY + 0.3, spot.z);
    if (ctx.effects) {
      ctx.effects.embers(_tmpVecA, 14);
      ctx.effects.rockDebris(_tmpVecA, 12);
      ctx.effects.shockwave(_tmpVecA, 3.5, 0xff6633, 0.45);
      ctx.effects.groundDecal(_tmpVecA, 2.2, 0x241a12, 7);
      const d = this.distanceToPlayer();
      if (d < 35) ctx.effects.shake(0.3 * (1 - d / 35) + 0.1, 0.25);
    }
    if (ctx.audio) ctx.audio.play('rockImpact', { position: _tmpVecA, pitch: rand(0.6, 0.9), volume: 0.8 });
  }

  _cleanupMeteors() {
    for (const spot of this.meteorSpots) {
      if (spot.meteor) {
        if (spot.meteor.parent) spot.meteor.parent.remove(spot.meteor);
        spot.meteor.material.dispose();
        spot.meteor = null;
      }
    }
    this.meteorSpots = [];
  }

  // --- 8. Molten Breath (P2+, player within 14 m in front) ---
  _startBreath() {
    this.breathCd = rand(8.0, 10.0) * this._attackSpeedMul();
    this._enterState('breathInhale');
    this.breathTick = 0;
    this.breathEmberTimer = 0;
    if (this.ctx.audio) this.ctx.audio.play('giantRoar', { position: this.position, pitch: 0.55, volume: 0.8 });
  }

  _updateBreath(dt) {
    const ctx = this.ctx;
    const player = ctx.player;

    if (this.state === 'breathInhale') {
      // 0.7 s inhale: head glow builds (handled in animate via state), face the player.
      if (player) this.faceTowards(player.position, dt, 5);
      if (this.stateTime >= 0.7 * this._attackSpeedMul()) {
        this._enterState('breath');
        if (ctx.audio) ctx.audio.play('ultimate', { position: this.position, pitch: 1.4, volume: 0.5 });
      }
      return;
    }

    if (this.state === 'breath') {
      // Keep facing the player slowly during the 2.2 s cone.
      if (player) this.faceTowards(player.position, dt, 2);

      // Ember stream from the head/mouth area.
      this.breathEmberTimer += dt;
      if (ctx.effects && this.breathEmberTimer >= 0.05) {
        this.breathEmberTimer = 0;
        const yaw = this.group.rotation.y;
        _tmpVecA.set(
          this.position.x + Math.sin(yaw) * 2.2,
          this.position.y + this.height * 0.82,
          this.position.z + Math.cos(yaw) * 2.2
        );
        ctx.effects.embers(_tmpVecA, 4);
      }

      // Damage tick: 10 dmg per 0.25 s while the player is inside the cone.
      this.breathTick += dt;
      if (this.breathTick >= 0.25) {
        this.breathTick -= 0.25;
        if (player && player.alive && this._playerInBreathCone()) {
          player.takeDamage(10, this.position);
        }
      }

      if (this.stateTime >= 2.2) {
        this._enterState('breathRecover');
      }
      return;
    }

    // breathRecover
    if (this.stateTime >= 0.8 * this._attackSpeedMul()) {
      this._enterState('chase');
      this.attackCooldown = 0.6;
    }
  }

  /** True when the player is inside the 45° / 14 m breath cone from the head. */
  _playerInBreathCone() {
    const player = this.ctx.player;
    if (!player || !player.position) return false;
    const dx = player.position.x - this.position.x;
    const dz = player.position.z - this.position.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist > 14) return false;
    const yaw = this.group.rotation.y;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const dot = (dx * fx + dz * fz) / Math.max(dist, 0.001);
    return dot >= 0.924; // cos(22.5°)
  }

  // -------------------------------------------------------------------------
  // Cinematic intro (on spawn)
  // -------------------------------------------------------------------------

  _startCinematic() {
    const ctx = this.ctx;
    this.cinematic = true;
    this.cinematicTimer = 0;
    this.cinematicRoared = false;

    // Save the player camera so we can restore it afterwards.
    if (ctx.camera) {
      this._savedCamPos.copy(ctx.camera.position);
      this._savedCamQuat.copy(ctx.camera.quaternion);
      this._savedFov = ctx.camera.fov;
    }

    // Flag for main.js: skip player input + player camera while true.
    if (ctx.game) ctx.game.cinematic = true;

    // Red-tinted boss mood (optional; guard with typeof).
    if (ctx.world && typeof ctx.world.setBossMood === 'function') {
      ctx.world.setBossMood(true);
    }

    if (ctx.audio) ctx.audio.playMusicSting('boss');
  }

  _updateCinematic(dt) {
    const ctx = this.ctx;
    this.cinematicTimer += dt;
    const t = this.cinematicTimer;
    const D = this.cinematicDuration;

    // --- Boss rises from the ground in a burst of rock and fire ---
    const riseK = clamp(t / 2.2, 0, 1);
    const eased = easeOutCubic(riseK);
    const groundY = ctx.world ? ctx.world.getHeight(this.position.x, this.position.z) : this._groundY;
    this._groundY = groundY;
    this.position.y = lerp(groundY - 12, groundY, eased);

    // Rising burst: dust, embers, rock debris, rumble shake.
    if (ctx.effects && riseK < 1) {
      if (Math.random() < 0.5) {
        _tmpVecA.set(
          this.position.x + rand(-3, 3),
          groundY + 0.2,
          this.position.z + rand(-3, 3)
        );
        ctx.effects.dust(_tmpVecA, 4);
        ctx.effects.embers(_tmpVecA, 3);
      }
      if (Math.random() < 0.25) {
        _tmpVecA.set(
          this.position.x + rand(-4, 4),
          groundY + 0.2,
          this.position.z + rand(-4, 4)
        );
        ctx.effects.rockDebris(_tmpVecA, 4);
      }
      ctx.effects.shake(0.45, 0.2);
    }

    // Face the player (or the altar if none) during the rise.
    const player = ctx.player;
    if (player && player.position) {
      this.faceTowards(player.position, dt, 3);
    }

    // --- Roar at ~2.3 s: Spell_Simple_Enter + bossRoar + big shake ---
    if (!this.cinematicRoared && t >= 2.3) {
      this.cinematicRoared = true;
      this._playClip('Spell_Simple_Enter', { loop: false, fade: 0.15 });
      if (ctx.audio) ctx.audio.play('bossRoar', { position: this.position });
      if (ctx.effects) {
        _tmpVecA.copy(this.position);
        _tmpVecA.y += this.height * 0.7;
        ctx.effects.embers(_tmpVecA, 30);
        ctx.effects.shake(1.0, 0.8);
        ctx.effects.flash('#ff6633', 0.35, 0.4);
      }
    }

    // --- Camera: low-angle shot in front of the boss, slow push-in ---
    if (ctx.camera) {
      const yaw = this.group.rotation.y;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      // Start 16 m in front, end 9 m in front; camera low, looking up at the face.
      const h = this.height || 7;
      const dist = lerp(Math.max(18, h * 3.4), Math.max(12, h * 2.2), easeOutCubic(clamp(t / D, 0, 1)));
      const camY = groundY + 1.6 + h * 0.15;
      ctx.camera.position.set(
        this.position.x + fx * dist,
        camY,
        this.position.z + fz * dist
      );
      ctx.camera.lookAt(
        this.position.x,
        this.position.y + this.height * 0.85,
        this.position.z
      );
    }

    // --- End: restore play ---
    if (t >= D) {
      this.cinematic = false;
      if (ctx.game) ctx.game.cinematic = false;
      if (ctx.camera) {
        ctx.camera.position.copy(this._savedCamPos);
        ctx.camera.quaternion.copy(this._savedCamQuat);
        ctx.camera.fov = this._savedFov;
        ctx.camera.updateProjectionMatrix();
      }
      if (ctx.hud && ctx.hud.message) {
        ctx.hud.message('HRUNGNIR, THE STONE-HEARTED', 3.5, true);
      }
      if (ctx.hud && ctx.hud.setBoss) ctx.hud.setBoss(this);
      this._enterState('chase');
      this.attackCooldown = 1.2;
    }
  }

  // -------------------------------------------------------------------------
  // Procedural animation (rig clips + FX; limb posing is the rig's job)
  // -------------------------------------------------------------------------

  animate(dt) {
    const t = this.ctx.time || 0;

    // --- Rig animation ---
    if (this.rig) this.rig.update(dt);

    // --- Heart pulse: faster as hp drops; brighter in P3 (enrage) ---
    const hpFrac = clamp(this.hp / this.maxHp, 0, 1);
    const pulseFreq = lerp(2.0, 7.0, 1 - hpFrac);
    const pulse = 0.5 + 0.5 * Math.sin(t * pulseFreq * Math.PI);

    if (this.heartMaterial) {
      this.heartMaterial.emissiveIntensity = 1.2 + pulse * (this.enraged ? 2.4 : 1.4);
    }
    if (this.parts.heart) {
      const s = 1 + pulse * 0.12;
      this.parts.heart.scale.set(s, s, s);
    }
    if (this.heartLight) {
      this.heartLight.intensity = 1.0 + pulse * 1.6;
    }

    // --- Magma cracks pulse with the heart (shader uniforms) ---
    const skinMat = this.rig && this.rig.materials.skin;
    if (skinMat && skinMat.userData._bossUniforms) {
      const u = skinMat.userData._bossUniforms;
      u.uTime.value = t;
      u.uPulse.value = pulse;
      u.uMagmaIntensity.value = this.enraged ? 4.0 : 1.5;
      u.uCrackWidth.value = this.enraged ? 0.72 : 0.5;
    }

    // --- Burning eyes: flare on enrage / attacks ---
    if (this._eyeFlare > 0) this._eyeFlare = Math.max(0, this._eyeFlare - dt * 0.8);
    if (this.eyeMaterial) {
      this.eyeMaterial.emissiveIntensity = 1.8 + pulse * 1.0 + (this.enraged ? 1.6 : 0) + this._eyeFlare * 4;
    }
    if (this.rig && this.rig.materials.eyeGlow) {
      // Flare brighter during windups / roars / enrage.
      const winding = this.state !== 'chase' && this.state !== 'spawn';
      const base = (this.enraged ? 14 : 9) + (winding ? 5 : 0) + this._eyeFlare * 10;
      this.rig.materials.eyeGlow.color.setHex(0xff5a1a).multiplyScalar(base * 0.35);
    }

    // --- Orbiting rocks ---
    for (const o of this.orbitRocks) {
      o.angle += o.speed * dt * (this.enraged ? 1.8 : 1.0);
      const bob = Math.sin(t * 1.3 + o.bobPhase) * 0.4;
      o.mesh.position.set(
        this.position.x + Math.cos(o.angle) * o.radius,
        this.position.y + o.height + bob,
        this.position.z + Math.sin(o.angle) * o.radius
      );
      o.mesh.rotation.x += o.spin.x * dt;
      o.mesh.rotation.y += o.spin.y * dt;
      o.mesh.rotation.z += o.spin.z * dt;
    }

    // --- Footsteps: shake + dust + sound on each walk cycle step ---
    const moving = this.state === 'chase' && this.distanceToPlayer() > this.radius + 2.5;
    if (moving) {
      this.stepTimer += dt;
      const stepInterval = 0.65;
      if (this.stepTimer >= stepInterval) {
        this.stepTimer = 0;
        const ctx = this.ctx;
        if (ctx.audio) ctx.audio.play('rockImpact', { position: this.position, pitch: rand(0.5, 0.7), volume: 0.7 });
        if (ctx.effects) {
          _tmpVecA.copy(this.position);
          _tmpVecA.y = (ctx.world ? ctx.world.getHeight(_tmpVecA.x, _tmpVecA.z) : 0) + 0.2;
          ctx.effects.dust(_tmpVecA, 8);
          // Shake only when the player is near.
          const d = this.distanceToPlayer();
          if (d < 20) ctx.effects.shake(0.12 * (1 - d / 20), 0.15);
        }
      }
    }

    // --- Dark embers rising from the body continuously (x3 when enraged) ---
    const ctx = this.ctx;
    if (ctx.effects) {
      this._emberTimer += dt;
      const emberInterval = this.enraged ? 0.12 : 0.35;
      if (this._emberTimer >= emberInterval) {
        this._emberTimer = 0;
        _tmpVecA.copy(this.position);
        _tmpVecA.x += rand(-2, 2);
        _tmpVecA.z += rand(-2, 2);
        _tmpVecA.y += rand(2, 8);
        ctx.effects.embers(_tmpVecA, this.enraged ? 6 : 2);
      }
    }

    // --- Molten breath inhale: extra embers gathering at the head ---
    if (this.state === 'breathInhale' && ctx.effects) {
      const yaw = this.group.rotation.y;
      if (Math.random() < 0.7) {
        _tmpVecA.set(
          this.position.x + Math.sin(yaw) * 2.0,
          this.position.y + this.height * 0.8,
          this.position.z + Math.cos(yaw) * 2.0
        );
        ctx.effects.embers(_tmpVecA, 2);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Death: Death01 animation, then dramatic collapse
  // -------------------------------------------------------------------------

  onDeath() {
    const ctx = this.ctx;

    // Clean up any active hazards / cinematic state.
    this._removeSpikes();
    this._cleanupMeteors();
    this._removeRectTelegraphsAll();
    for (const ring of this.stompRings) {
      if (ring.mesh.parent) ring.mesh.parent.remove(ring.mesh);
      ring.material.dispose();
    }
    this.stompRings = [];
    if (this.cinematic) {
      this.cinematic = false;
      if (ctx.game) ctx.game.cinematic = false;
      if (ctx.camera) {
        ctx.camera.position.copy(this._savedCamPos);
        ctx.camera.quaternion.copy(this._savedCamQuat);
        ctx.camera.fov = this._savedFov;
        ctx.camera.updateProjectionMatrix();
      }
    }

    // Death animation: Death01 (clamped on the last frame), then collapse.
    this.deathAnimPlayed = true;
    if (this.rig) {
      this.rig.play('Death01', { loop: false, fade: 0.2, timeScale: 0.8 });
    }

    // Sounds: roar, then slam (delayed via the collapse timer).
    if (ctx.audio) {
      ctx.audio.play('bossRoar', { position: this.position });
      this._slamPlayed = false;
    }

    // The heart cracks: big flash + shatter the heart mesh visually.
    this.heartCracked = true;
    if (this.parts.heart) {
      this.parts.heart.material = enemyMaterial(0x220a04, {
        emissive: 0xff2200,
        emissiveIntensity: 3.0,
        flatShading: true,
      });
      this.parts.heart.scale.set(1.3, 1.3, 1.3);
    }
    if (this.heartLight) {
      this.heartLight.intensity = 6;
      this.heartLight.color.setHex(0xff2200);
    }
    if (ctx.effects) {
      _tmpVecA.copy(this.position);
      _tmpVecA.y += this.height * 0.55;
      ctx.effects.flash('#ff8844', 0.8, 0.5);
      ctx.effects.lightningBolt(
        _tmpVecA.clone().add(_tmpVecB.set(0, 30, 0)),
        _tmpVecA,
        { color: 0xff7733, width: 0.3, duration: 0.6, branches: 5 }
      );
      ctx.effects.shake(1.0, 0.8);
    }

    // Hide the health bar (boss uses the HUD bar anyway).
    if (this.healthBar) this.healthBar.visible = false;

    this.collapseTimer = 0;
    this.state = 'dying';
  }

  _removeRectTelegraphsAll() {
    if (this._rectTelegraphs) {
      this._removeRectTelegraph();
    }
  }

  _createCollapsePieces() {
    const ctx = this.ctx;
    const pieceGeos = [
      new THREE.DodecahedronGeometry(rand(0.5, 1.1), 0),
      new THREE.DodecahedronGeometry(rand(0.4, 0.9), 0),
      new THREE.BoxGeometry(rand(0.6, 1.2), rand(0.5, 1.0), rand(0.6, 1.2)),
    ];
    const mats = [
      enemyMaterial(0x6f6a5e, { roughness: 0.95, flatShading: true }),
      enemyMaterial(0x55514a, { roughness: 0.98, flatShading: true }),
      enemyMaterial(0x5f6b52, { roughness: 0.95, flatShading: true }),
    ];

    // Sample points across the body volume and spawn chunks there.
    const count = 26;
    for (let i = 0; i < count; i++) {
      const geo = pieceGeos[i % pieceGeos.length];
      const mat = mats[i % mats.length];
      const mesh = new THREE.Mesh(geo, mat);
      const h = rand(0.5, this.height);
      const a = rand(0, Math.PI * 2);
      const r = rand(0.3, 2.4) * (1 - h / (this.height * 1.4));
      mesh.position.set(
        this.position.x + Math.cos(a) * Math.max(0.3, r),
        this.position.y + h,
        this.position.z + Math.sin(a) * Math.max(0.3, r)
      );
      mesh.rotation.set(rand(0, Math.PI), rand(0, Math.PI), rand(0, Math.PI));
      mesh.castShadow = true;
      ctx.scene.add(mesh);

      // Fly outward and up, then gravity takes over.
      const outward = rand(4, 11);
      this.collapsePieces.push({
        mesh,
        vel: new THREE.Vector3(
          Math.cos(a) * outward + rand(-2, 2),
          rand(5, 13),
          Math.sin(a) * outward + rand(-2, 2)
        ),
        spin: new THREE.Vector3(rand(-6, 6), rand(-6, 6), rand(-6, 6)),
      });
    }

    // Initial debris burst at the body.
    if (ctx.effects) {
      _tmpVecA.copy(this.position);
      _tmpVecA.y += 2;
      ctx.effects.rockDebris(_tmpVecA, 40);
      ctx.effects.dust(_tmpVecA, 24);
      ctx.effects.shockwave(_tmpVecA, 14, 0xff8844, 0.9);
    }
  }

  _updateCollapse(dt) {
    const ctx = this.ctx;
    this.collapseTimer += dt;

    // Keep the Death01 pose playing during the first moments of the collapse.
    if (this.rig) this.rig.update(dt);

    // Physics for the flying chunks.
    for (const p of this.collapsePieces) {
      p.vel.y -= 24 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += p.spin.x * dt;
      p.mesh.rotation.y += p.spin.y * dt;
      p.mesh.rotation.z += p.spin.z * dt;
      // Bounce/settle on the ground.
      const groundY = ctx.world ? ctx.world.getHeight(p.mesh.position.x, p.mesh.position.z) : 0;
      if (p.mesh.position.y < groundY + 0.3) {
        p.mesh.position.y = groundY + 0.3;
        if (p.vel.y < 0) {
          p.vel.y *= -0.35;
          p.vel.x *= 0.6;
          p.vel.z *= 0.6;
          p.spin.multiplyScalar(0.5);
          if (Math.abs(p.vel.y) < 1.0) p.vel.y = 0;
        }
      }
    }

    // Play the 'slam' once, ~0.5 s after death (after the roar).
    if (!this._slamPlayed && this.collapseTimer >= 0.5) {
      this._slamPlayed = true;
      if (ctx.audio) ctx.audio.play('slam', { position: this.position });
      if (ctx.effects) {
        _tmpVecA.copy(this.position);
        _tmpVecA.y = (ctx.world ? ctx.world.getHeight(_tmpVecA.x, _tmpVecA.z) : 0) + 0.2;
        ctx.effects.shockwave(_tmpVecA, 16, 0xff6633, 0.8);
        ctx.effects.shake(0.7, 0.5);
      }
    }

    // The body itself slumps: sink slowly and tilt as the collapse plays.
    const k = clamp(this.collapseTimer / this.collapseDuration, 0, 1);
    this.group.position.y -= (2.2 / this.collapseDuration) * dt;
    this.group.rotation.x = easeInCubic(k) * 0.5; // topple forward
    this.group.rotation.z = easeInCubic(k) * 0.25;

    // Fade the body (chunks are separate scene children; fade them too).
    const fade = 1 - clamp((this.collapseTimer - 1.2) / (this.collapseDuration - 1.2), 0, 1);
    this.group.traverse((obj) => {
      if (obj.isMesh || obj.isSprite) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat) continue;
          mat.transparent = true;
          const base = mat.userData && mat.userData.baseOpacity != null ? mat.userData.baseOpacity : 1;
          mat.opacity = fade * base;
        }
      }
    });
    for (const p of this.collapsePieces) {
      p.mesh.material.transparent = true;
      p.mesh.material.opacity = fade;
    }

    // Heart light dies out.
    if (this.heartLight) {
      this.heartLight.intensity = Math.max(0, 6 * (1 - k * 1.5));
    }

    // End: dispose everything and mark dead.
    if (this.collapseTimer >= this.collapseDuration) {
      // Remove collapse chunks from the scene (dispose their geo/mat).
      for (const p of this.collapsePieces) {
        if (p.mesh.parent) p.mesh.parent.remove(p.mesh);
        if (p.mesh.geometry) p.mesh.geometry.dispose();
        if (p.mesh.material) p.mesh.material.dispose();
      }
      this.collapsePieces = [];
      this.dispose();
      this.dead = true;
    }
  }

  // -------------------------------------------------------------------------
  // Per-frame update override
  // -------------------------------------------------------------------------

  update(dt) {
    if (this.dead) return;

    // --- Arm the cinematic intro once the manager's short rise is done ---
    if (this._cinematicArmed && !this.rising) {
      this._cinematicArmed = false;
      this._startCinematic();
    }

    // --- Cinematic intro (spawn): boss drives the camera, no AI ---
    if (this.cinematic) {
      this._updateCinematic(dt);
      this.animate(dt);
      this._updateRectTelegraphs(dt);
      return;
    }

    // --- Collapse death: keep animating pieces ~3 s, then dispose ---
    if (!this.alive) {
      this._updateCollapse(dt);
      return;
    }

    // --- Normal path: base update (timers, physics, think, animate) ---
    super.update(dt);

    // --- Boss-specific per-frame systems ---
    this._updateStompRings(dt);
    this._updateRectTelegraphs(dt);

    // --- Meteor Rain is P3-only: cancel if somehow not anymore ---
    if (this.state === 'meteorCast' && this.phase < 3) {
      this._cleanupMeteors();
      this._enterState('chase');
    }

    // Track airborne state for the stomp landing detection.
    const groundY = this.ctx.world ? this.ctx.world.getHeight(this.position.x, this.position.z) : 0;
    this.wasAirborne = this.position.y > groundY + 0.05;
  }

  // -------------------------------------------------------------------------
  // Cleanup override: also clean up boss-owned transient objects
  // -------------------------------------------------------------------------

  dispose() {
    // Remove any lingering hazards.
    this._removeSpikes();
    this._cleanupMeteors();
    this._removeRectTelegraphsAll();

    // Remove stomp rings.
    for (const ring of this.stompRings) {
      if (ring.mesh.parent) ring.mesh.parent.remove(ring.mesh);
      ring.material.dispose();
    }
    this.stompRings = [];

    // Remove collapse pieces.
    for (const p of this.collapsePieces) {
      if (p.mesh.parent) p.mesh.parent.remove(p.mesh);
      if (p.mesh.geometry) p.mesh.geometry.dispose();
      if (p.mesh.material) p.mesh.material.dispose();
    }
    this.collapsePieces = [];

    // Remove the heart light explicitly (PointLight has no geometry/material).
    if (this.heartLight) {
      getBossHeartLight(this.ctx.scene); // park it back in the scene (keeps light count stable)
    }
    this.heartLight = null;

    // Dispose the rig's per-instance cloned materials (shared template
    // geometry is NOT disposed here).
    if (this.rig) {
      this.rig.dispose();
      this.rig = null;
    }

    // Base dispose removes the group and disposes its geometries/materials
    // (prop materials created per-boss; shared module geometries are flagged).
    super.dispose();
  }
}