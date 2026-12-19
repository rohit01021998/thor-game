// js/entities/thorMixamo.js — Thor from CC0 Quaternius glTF assets:
// body + hair + outfit loading, skeleton rebinding, skin-under-clothes
// triangle culling, PBR material setup, hand socket, belt-buckle glow,
// cloak, and an AnimationMixer-driven animator with locomotion blending
// and action scrubbing. Implements the "Thor character — CC0 Quaternius
// assets" section of SPEC2.md (W1).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clamp, lerp, damp } from '../core/utils.js';

/* ============================================================================
 * Required asset list — ALL files are required. NO fallback model.
 * Paths are relative to index.html.
 * ==========================================================================*/

const THOR_DIR = 'assets/thor/';

const BODY_FILE = 'body/Superhero_Male_FullBody.gltf';
const HAIR_FILES = [
  'hair/Hair_Long.gltf',
  'hair/Hair_Beard.gltf',
  'hair/Eyebrows_Regular.gltf'
];
const OUTFIT_FILES = [
  'outfit/Male_Ranger_Body.gltf',
  'outfit/Male_Ranger_Legs.gltf',
  'outfit/Male_Ranger_Feet_Boots.gltf',
  'outfit/Male_Ranger_Arms_Bracer.gltf',
  'outfit/Male_Ranger_Body_Belts.gltf',
  'outfit/Male_Ranger_Acc_Pauldron.gltf'
];
const ANIM_FILE = 'anim/thor_anims.glb';

const ALL_FILES = [BODY_FILE, ...HAIR_FILES, ...OUTFIT_FILES, ANIM_FILE];

/* ============================================================================
 * Tunable constants
 * ==========================================================================*/

// Scrub windows per action: [start, end] as a fraction of the clip duration.
// Gameplay hit-frames stay in sync because the clip is scrubbed by actionT.
const ACTION_WINDOWS = {
  attack1: { clip: 'Sword_Regular_A', window: [0.0, 0.85] },
  attack2: { clip: 'Sword_Regular_B', window: [0.0, 0.85] },
  attack3: { clip: 'Sword_Regular_C', window: [0.0, 0.9] },
  throw: { clip: 'OverhandThrow', window: [0.1, 0.8] },
  lightning: { clip: 'Spell_Simple_Shoot', window: [0.0, 1.0] },
  slam: { clip: 'Sword_Heavy_Combo', window: [0.55, 1.0] },
  dodge: { clip: 'Roll', window: [0.0, 1.0] },
  hurt: { clip: 'Hit_Chest', window: [0.0, 1.0] },
  dead: { clip: 'Death01', window: [0.0, 1.0] }
};

// 'catch' is blended over locomotion at weight 0.6, window [0.3, 0.7].
const CATCH_CONFIG = { clip: 'Melee_Hook', window: [0.3, 0.7], weight: 0.6 };

// 'ultimate' loops Spell_Simple_Idle_Loop while the action is active.
const ULTIMATE_CLIP = 'Spell_Simple_Idle_Loop';

// Hammer grip offset on the right-hand socket (bone-local, world meters).
// pos is converted to bone-local units at build time (divided by the bone's
// accumulated world scale). rot orients the socket so the hammer handle
// (+Y) sits in the grip.
const HAMMER_GRIP = {
  pos: [0, 0.09, 0.02],          // fallback only (finger bones missing)
  rot: [0, 0, Math.PI / 2],      // fallback only
  palmOffset: 0.035,             // m: grip centre pushed from the knuckle line into the palm
  fingerOffset: 0.015,           // m: along the fingers
  tweak: [0, 0, 0]               // extra euler (radians) applied in socket space
};

// Locomotion: clip natural speeds (m/s) and the player's actual speeds.
// timeScale = playerSpeed / clipNaturalSpeed keeps the stride rate matched
// to the movement speed so the feet do not slide.
const CLIP_NATURAL_SPEED = {
  Walk_Loop: 1.4,
  Jog_Fwd_Loop: 3.8,
  Sprint_Loop: 6.5
};
const PLAYER_SPEED_UNIT = 7; // s.speed 1.0 = 7 m/s walk

// Speed thresholds for locomotion blending (s.speed units).
const SPEED_IDLE = 0.05;
const SPEED_WALK = 0.45;
const SPEED_RUN = 1.0;
const SPEED_SPRINT = 1.4;

// Combat stance: after any attack action, Sword_Idle blends in for this many
// seconds before blending back to the calm Idle_Loop.
const COMBAT_STANCE_TIME = 3.0;

const TARGET_HEIGHT = 2.2; // Thor is exactly 2.2 units tall
// Megingjörð buckle: world-meter offset from the pelvis joint (model space: +Z forward).
const BUCKLE_OFFSET = [0, -0.06, 0.19];

// Skin-under-clothes culling: COVER_DIST in world units at Thor scale.
// 0.06 m at 2.2 m height; scaled by modelHeight / 2.2.
const COVER_DIST_BASE = 0.06;
const COVER_DIST_BOOTS_MULT = 1.6;
const SPATIAL_HASH_CELL = 0.05;

// Bones whose vertices are NEVER culled (head, neck, hands, fingers).
const PROTECTED_BONE_PATTERN = /^(Head|neck_01|hand_[lr]|.*_0[1-4]_leaf_[lr]|.*_0[1-4]_[lr])$/;
// Boots region bones (larger cover distance).
const BOOTS_BONE_PATTERN = /^(foot_[lr]|ball_[lr]|ball_leaf_[lr]|calf_[lr])$/;

/* ============================================================================
 * Module-scope cache (filled by loadThorAssets)
 * ==========================================================================*/

let cache = null; // { bodyGltf, hairGlts, outfitGlts, clips }

/* ============================================================================
 * loadThorAssets(onProgress)
 * Loads all glTF/GLB files, reports progress via onProgress(msg), caches
 * the results, and throws an Error naming every missing/failed file.
 * ==========================================================================*/

export async function loadThorAssets(onProgress) {
  if (cache) return cache;
  const report = typeof onProgress === 'function' ? onProgress : () => {};

  report('Loading Thor assets…');
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  const results = await Promise.allSettled(
    ALL_FILES.map((f) => loader.loadAsync(THOR_DIR + f))
  );

  const missing = [];
  const loaded = {};
  for (let i = 0; i < ALL_FILES.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled' && r.value) {
      loaded[ALL_FILES[i]] = r.value;
    } else {
      missing.push(ALL_FILES[i]);
    }
    report(`Loaded ${i + 1}/${ALL_FILES.length} Thor files…`);
  }

  if (missing.length > 0) {
    throw new Error('Thor model files missing in assets/thor/: ' + missing.join(', ') + ' — see README');
  }

  // Verify the animation file contains clips.
  const animGltf = loaded[ANIM_FILE];
  if (!animGltf.animations || animGltf.animations.length === 0) {
    throw new Error('Thor model files missing in assets/thor/: ' + ANIM_FILE + ' (no animations found)');
  }

  // Build clip lookup by name.
  const clips = {};
  for (const clip of animGltf.animations) {
    clips[clip.name] = clip;
  }

  cache = {
    bodyGltf: loaded[BODY_FILE],
    hairGlts: HAIR_FILES.map((f) => loaded[f]),
    outfitGlts: OUTFIT_FILES.map((f) => loaded[f]),
    clips
  };
  report('Thor assets ready.');
  return cache;
}

/* ============================================================================
 * Helper: find a bone/object by name in a subtree
 * ==========================================================================*/

function findBone(root, name) {
  let found = null;
  root.traverse((o) => {
    if (!found && o.name === name) found = o;
  });
  return found;
}

/* ============================================================================
 * Helper: collect all SkinnedMeshes from a gltf scene
 * ==========================================================================*/

function collectSkinnedMeshes(gltf) {
  const meshes = [];
  gltf.scene.traverse((o) => {
    if (o.isSkinnedMesh) meshes.push(o);
  });
  return meshes;
}

/* ============================================================================
 * Helper: rebind a SkinnedMesh to the body skeleton
 * ==========================================================================*/

function rebindMesh(mesh, baseBones) {
  const oldBones = mesh.skeleton.bones;
  const newBones = oldBones.map((b) => baseBones[b.name] || b);
  const newSkeleton = new THREE.Skeleton(newBones, mesh.skeleton.boneInverses);
  mesh.bind(newSkeleton, mesh.bindMatrix);
  mesh.skeleton = newSkeleton;
}

/* ============================================================================
 * Helper: reparent a mesh next to the body skin mesh (same parent)
 * ==========================================================================*/

function reparentMesh(mesh, newParent) {
  mesh.parent.updateWorldMatrix(true, false);
  newParent.updateWorldMatrix(true, false);
  // Preserve world transform.
  const worldPos = new THREE.Vector3();
  const worldQuat = new THREE.Quaternion();
  const worldScale = new THREE.Vector3();
  mesh.matrixWorld.decompose(worldPos, worldQuat, worldScale);
  mesh.parent.remove(mesh);
  newParent.add(mesh);
  newParent.updateWorldMatrix(true, false);
  // Compute local transform from world.
  const parentInverse = new THREE.Matrix4().copy(newParent.matrixWorld).invert();
  mesh.matrix.copy(parentInverse).multiply(
    new THREE.Matrix4().compose(worldPos, worldQuat, worldScale)
  );
  mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
  mesh.matrixAutoUpdate = true;
}

/* ============================================================================
 * Skin-under-clothes triangle culling
 * ==========================================================================*/

/**
 * Compute the dominant bone name for each vertex of a SkinnedMesh.
 * Returns an array of bone names (one per vertex).
 */
function computeDominantBones(mesh) {
  const geo = mesh.geometry;
  const jointsAttr = geo.getAttribute('skinIndex');
  const weightsAttr = geo.getAttribute('skinWeight');
  if (!jointsAttr || !weightsAttr) {
    // No skinning data: return empty array.
    return new Array(geo.getAttribute('position').count).fill('');
  }
  const bones = mesh.skeleton.bones;
  const vertexCount = geo.getAttribute('position').count;
  const dominant = new Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    let maxW = -1;
    let maxBone = '';
    for (let j = 0; j < 4; j++) {
      const w = weightsAttr.getComponent ? weightsAttr.getComponent(i, j) : weightsAttr.array[i * 4 + j];
      if (w > maxW) {
        maxW = w;
        const boneIdx = jointsAttr.getComponent ? jointsAttr.getComponent(i, j) : jointsAttr.array[i * 4 + j];
        maxBone = bones[boneIdx] ? bones[boneIdx].name : '';
      }
    }
    dominant[i] = maxW > 0.5 ? maxBone : '';
  }
  return dominant;
}

/**
 * Compute world-space skinned vertex positions for a SkinnedMesh.
 * Returns a Float32Array of length vertexCount * 3.
 */
function computeWorldVertexPositions(mesh) {
  mesh.updateWorldMatrix(true, false);
  const geo = mesh.geometry;
  const posAttr = geo.getAttribute('position');
  const count = posAttr.count;
  const out = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    mesh.getVertexPosition(i, v);
    mesh.localToWorld(v);
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  }
  return out;
}

/**
 * Build a uniform spatial hash from an array of world-space points.
 * Returns { cell, map: Map<string, number[]> } where each entry is a list
 * of point indices.
 */
function buildSpatialHash(positions, cell) {
  const map = new Map();
  const count = positions.length / 3;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const cx = Math.floor(x / cell);
    const cy = Math.floor(y / cell);
    const cz = Math.floor(z / cell);
    const key = cx + ',' + cy + ',' + cz;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(i);
  }
  return { cell, map };
}

/**
 * Query the spatial hash: are any points within `dist` of (x, y, z)?
 */
function hashContainsPoint(hash, x, y, z, dist) {
  const cell = hash.cell;
  const r = Math.ceil(dist / cell);
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  const cz = Math.floor(z / cell);
  const distSq = dist * dist;
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dz = -r; dz <= r; dz++) {
        const key = (cx + dx) + ',' + (cy + dy) + ',' + (cz + dz);
        const list = hash.map.get(key);
        if (!list) continue;
        for (const idx of list) {
          const px = hash.positions[idx * 3];
          const py = hash.positions[idx * 3 + 1];
          const pz = hash.positions[idx * 3 + 2];
          const ddx = px - x, ddy = py - y, ddz = pz - z;
          if (ddx * ddx + ddy * ddy + ddz * ddz <= distSq) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Cull body triangles that are covered by outfit meshes.
 * Modifies the body mesh's index buffer in place.
 */
function cullCoveredTriangles(bodyMesh, outfitMeshes, modelHeight) {
  const coverDist = COVER_DIST_BASE * (modelHeight / TARGET_HEIGHT);
  const coverDistBoots = coverDist * COVER_DIST_BOOTS_MULT;

  // Ensure body skeleton is in rest pose.
  bodyMesh.skeleton.pose();
  bodyMesh.updateWorldMatrix(true, false);

  // Compute world-space positions for outfit meshes.
  const outfitPositions = [];
  for (const om of outfitMeshes) {
    om.skeleton.pose();
    om.updateWorldMatrix(true, false);
    outfitPositions.push(computeWorldVertexPositions(om));
  }

  // Build a combined spatial hash of all outfit vertices.
  const allOutfit = new Float32Array(
    outfitPositions.reduce((sum, p) => sum + p.length, 0)
  );
  let offset = 0;
  for (const p of outfitPositions) {
    allOutfit.set(p, offset);
    offset += p.length;
  }
  const hash = buildSpatialHash(allOutfit, SPATIAL_HASH_CELL);
  hash.positions = allOutfit;

  // Compute dominant bones for body vertices.
  const dominantBones = computeDominantBones(bodyMesh);

  // Compute world-space positions for body vertices.
  const bodyPositions = computeWorldVertexPositions(bodyMesh);

  // Get the index buffer.
  const geo = bodyMesh.geometry;
  const indexAttr = geo.getIndex();
  if (!indexAttr) return; // No indices: nothing to cull.
  const indices = indexAttr.array;
  const triCount = indices.length / 3;

  // For each triangle, decide whether to keep or drop it.
  const keep = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];

    // Check protected bones: never cull triangles on head/neck/hands/fingers.
    const b0 = dominantBones[i0];
    const b1 = dominantBones[i1];
    const b2 = dominantBones[i2];
    if (
      PROTECTED_BONE_PATTERN.test(b0) ||
      PROTECTED_BONE_PATTERN.test(b1) ||
      PROTECTED_BONE_PATTERN.test(b2)
    ) {
      keep[t] = 1;
      continue;
    }

    // Determine cover distance: boots region uses a larger distance.
    const isBoots =
      BOOTS_BONE_PATTERN.test(b0) ||
      BOOTS_BONE_PATTERN.test(b1) ||
      BOOTS_BONE_PATTERN.test(b2);
    const dist = isBoots ? coverDistBoots : coverDist;

    // Get world positions of the three vertices.
    const x0 = bodyPositions[i0 * 3], y0 = bodyPositions[i0 * 3 + 1], z0 = bodyPositions[i0 * 3 + 2];
    const x1 = bodyPositions[i1 * 3], y1 = bodyPositions[i1 * 3 + 1], z1 = bodyPositions[i1 * 3 + 2];
    const x2 = bodyPositions[i2 * 3], y2 = bodyPositions[i2 * 3 + 1], z2 = bodyPositions[i2 * 3 + 2];

    // Check if all three vertices are covered, or the centroid is.
    const allCovered =
      hashContainsPoint(hash, x0, y0, z0, dist) &&
      hashContainsPoint(hash, x1, y1, z1, dist) &&
      hashContainsPoint(hash, x2, y2, z2, dist);
    const cx = (x0 + x1 + x2) / 3;
    const cy = (y0 + y1 + y2) / 3;
    const cz = (z0 + z1 + z2) / 3;
    const centroidCovered = hashContainsPoint(hash, cx, cy, cz, dist);

    keep[t] = (allCovered || centroidCovered) ? 0 : 1;
  }

  // Rebuild the index buffer without dropped triangles.
  const newIndices = [];
  for (let t = 0; t < triCount; t++) {
    if (keep[t]) {
      newIndices.push(indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]);
    }
  }
  const newIndexAttr = new (newIndices.length > 65535 ? Uint32Array : Uint16Array)(newIndices);
  geo.setIndex(new THREE.BufferAttribute(newIndexAttr, 1));
}

/* ============================================================================
 * Material setup
 * ==========================================================================*/

/**
 * Convert a material to MeshStandardMaterial and apply Thor-specific tweaks.
 */
function setupMaterial(mat, isHair, isOutfit, isSkin) {
  if (!mat.isMeshStandardMaterial) {
    // Convert to MeshStandardMaterial.
    const std = new THREE.MeshStandardMaterial();
    std.name = mat.name;
    std.color.copy(mat.color || new THREE.Color(0xffffff));
    std.map = mat.map || null;
    std.normalMap = mat.normalMap || null;
    std.normalScale.copy(mat.normalScale || new THREE.Vector2(1, 1));
    std.roughness = mat.roughness !== undefined ? mat.roughness : 0.8;
    std.metalness = mat.metalness !== undefined ? mat.metalness : 0.0;
    std.side = mat.side;
    std.transparent = mat.transparent;
    std.opacity = mat.opacity;
    std.alphaTest = mat.alphaTest;
    std.envMapIntensity = 1.5;
    return std;
  }

  // Already MeshStandardMaterial: apply tweaks.
  mat.envMapIntensity = 1.5;

  if (isSkin) {
    // Skin: keep it clearly lit in the dark storm — roughness floor 0.45.
    mat.roughness = Math.max(mat.roughness !== undefined ? mat.roughness : 0.8, 0.45);
  }

  if (isHair) {
    // Hair: coppery red, roughness 0.55.
    mat.color.set(0xb5502a);
    mat.roughness = 0.55;
  }

  if (isOutfit) {
    // Outfit: ORM texture → roughness/metalness/ao.
    // three.js GLTFLoader already sets roughnessMap and metalnessMap from
    // the same texture (G=roughness, B=metalness). We just ensure aoMap is set.
    if (mat.roughnessMap && !mat.aoMap) {
      mat.aoMap = mat.roughnessMap;
    }
  }

  return mat;
}

/* ============================================================================
 * Cloak (curved fabric sheet attached to spine_03, wrapping the back)
 * ==========================================================================*/

// Cloak shape constants (world meters, model space: +Z forward, +Y up).
const CLOAK_ARC = THREE.MathUtils.degToRad(150); // partial-cylinder arc around the back
const CLOAK_TOP_RADIUS = 0.20;                    // hugs the shoulders / upper back
const CLOAK_HEM_RADIUS = 0.42;                    // widens toward the hem
const CLOAK_LENGTH = 1.25;
const CLOAK_SEG_U = 12;                           // segments across the arc
const CLOAK_SEG_V = 16;                           // segments down the length
const CLOAK_ROWS = CLOAK_SEG_V + 1;
const CLOAK_PLEATS = 7;                           // gathers at the top under the shoulder line
const CLOAK_PLEAT_DEPTH = 0.028;                  // m of radial gather at the very top
const CLOAK_ATTACH = [0, -0.05, -0.13];           // model-space offset from spine_03 joint
const CLOAK_BODY_PLANE = -0.06;                   // model-space z: never let cloth pass in front
const CLOAK_BODY_PLANE_V = 0.45;                  // rows below this v get the leg-intersection guard

/**
 * Canvas-generated subtle woven-fabric normal map (plain-weave threads).
 */
function makeCloakNormalMap() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx2d = canvas.getContext('2d');
  // Neutral normal base (pointing straight out).
  ctx2d.fillStyle = 'rgb(128,128,255)';
  ctx2d.fillRect(0, 0, size, size);
  // Woven threads: alternating horizontal/vertical ridges with slight jitter.
  const thread = 8; // px per thread
  for (let y = 0; y < size; y += thread) {
    for (let x = 0; x < size; x += thread) {
      const over = ((x / thread) + (y / thread)) % 2 === 0;
      const j = (Math.random() - 0.5) * 10;
      if (over) {
        // Horizontal ridge: normal tilts up/down.
        ctx2d.fillStyle = `rgb(${(128 + j) | 0},${(128 + 22 + j) | 0},250)`;
        ctx2d.fillRect(x, y + 1, thread, thread - 2);
      } else {
        // Vertical ridge: normal tilts left/right.
        ctx2d.fillStyle = `rgb(${(128 + 22 + j) | 0},${(128 + j) | 0},250)`;
        ctx2d.fillRect(x + 1, y, thread - 2, thread);
      }
    }
  }
  // Sparse slubs (wool irregularities).
  for (let i = 0; i < 220; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx2d.fillStyle = `rgba(${(110 + Math.random() * 40) | 0},${(110 + Math.random() * 40) | 0},235,0.5)`;
    ctx2d.fillRect(x, y, 1 + Math.random() * 3, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 6);
  tex.anisotropy = 4;
  return tex;
}

/**
 * Walk up to the model root and update its world matrix.
 */
function updateWorldChain(obj) {
  let p = obj;
  while (p.parent) p = p.parent;
  p.updateMatrixWorld(true);
}

/**
 * Build the cloak: a curved partial-cylinder fabric sheet.
 * Placement is computed in MODEL space (+Z forward, +Y up) and converted into
 * the spine_03 bone's rotated local frame (same technique as the buckle fix):
 * worldToLocal for the position, inverse bone world quaternion * root world
 * quaternion for the orientation.
 */
function buildCloak(bone, worldScale) {
  const inv = 1 / worldScale;

  /* ---------------- geometry: partial-cylinder sheet ---------------- */
  const geo = new THREE.BufferGeometry();
  const cols = CLOAK_SEG_U + 1;
  const vertCount = cols * CLOAK_ROWS;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const rowOf = new Uint8Array(vertCount);
  const indices = [];

  const baseColor = new THREE.Color(0x1a2547);
  const hemColor = new THREE.Color(0x0d1226); // darker, frayed-looking hem
  const tmpColor = new THREE.Color();

  for (let j = 0; j < CLOAK_ROWS; j++) {
    const v = j / CLOAK_SEG_V; // 0 at the top (attached), 1 at the hem
    const radius = lerp(CLOAK_TOP_RADIUS, CLOAK_HEM_RADIUS, v);
    // Gathered pleats fade out down the cloak.
    const pleat = CLOAK_PLEAT_DEPTH * (1 - v) * (1 - v);
    for (let i = 0; i < cols; i++) {
      const u = i / CLOAK_SEG_U;
      // Arc centered on the BACK (-Z in model space), spanning ±75°.
      const theta = (u - 0.5) * CLOAK_ARC;
      const r = radius - Math.cos(theta * CLOAK_PLEATS) * pleat;
      const idx = j * cols + i;
      positions[idx * 3] = Math.sin(theta) * r;          // x: across the back
      positions[idx * 3 + 1] = -v * CLOAK_LENGTH;        // y: hangs down from the attach point
      positions[idx * 3 + 2] = -Math.cos(theta) * r;    // z: behind the body
      uvs[idx * 2] = u * 2;
      uvs[idx * 2 + 1] = 1 - v;
      rowOf[idx] = j;
      // Vertex color: base wool, darkening + fraying noise near the hem.
      const hemT = Math.max(0, (v - 0.72) / 0.28);
      const fray = hemT * hemT * (0.75 + 0.25 * Math.sin(i * 12.9898 + j * 78.233));
      tmpColor.copy(baseColor).lerp(hemColor, Math.min(1, fray));
      colors[idx * 3] = tmpColor.r;
      colors[idx * 3 + 1] = tmpColor.g;
      colors[idx * 3 + 2] = tmpColor.b;
    }
  }
  for (let j = 0; j < CLOAK_SEG_V; j++) {
    for (let i = 0; i < CLOAK_SEG_U; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  /* ---------------- material: deep blue wool ---------------- */
  const cloakMat = new THREE.MeshStandardMaterial({
    color: 0x1a2547,
    roughness: 0.95,
    metalness: 0.0,
    side: THREE.DoubleSide,
    vertexColors: true,
    normalMap: makeCloakNormalMap(),
    normalScale: new THREE.Vector2(0.5, 0.5),
    envMapIntensity: 1.5
  });

  const mesh = new THREE.Mesh(geo, cloakMat);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.frustumCulled = false;

  /* ---------------- gold clasps at the top corners ---------------- */
  const claspMat = new THREE.MeshStandardMaterial({
    color: 0xd4af37,
    roughness: 0.3,
    metalness: 1.0,
    envMapIntensity: 1.5
  });
  const claspGeo = new THREE.SphereGeometry(0.022, 10, 8);
  const claspAngles = [-CLOAK_ARC * 0.5, 0, CLOAK_ARC * 0.5];
  for (const theta of claspAngles) {
    const clasp = new THREE.Mesh(claspGeo, claspMat);
    clasp.castShadow = true;
    const r = CLOAK_TOP_RADIUS + 0.012;
    clasp.position.set(Math.sin(theta) * r, -0.015, -Math.cos(theta) * r);
    mesh.add(clasp);
  }

  /* ---------------- attach to spine_03 in the bone's local frame ---------------- */
  updateWorldChain(bone);
  const holder = new THREE.Object3D();
  const boneWorld = bone.getWorldPosition(new THREE.Vector3());
  const target = boneWorld.clone().add(new THREE.Vector3(CLOAK_ATTACH[0], CLOAK_ATTACH[1], CLOAK_ATTACH[2]));
  bone.add(holder);
  holder.position.copy(bone.worldToLocal(target));
  const boneQ = new THREE.Quaternion();
  bone.getWorldQuaternion(boneQ);
  let rootObj = bone;
  while (rootObj.parent) rootObj = rootObj.parent;
  const rootQ = new THREE.Quaternion();
  rootObj.getWorldQuaternion(rootQ);
  holder.quaternion.copy(boneQ.invert().multiply(rootQ));
  holder.scale.setScalar(inv);
  holder.add(mesh);

  // Per-row damped-spring state (secondary motion).
  const rows = [];
  for (let j = 0; j < CLOAK_ROWS; j++) {
    rows.push({ ox: 0, oz: 0, vx: 0, vz: 0 });
  }

  return {
    holder,
    mesh,
    rows,
    rowOf,
    basePositions: Float32Array.from(positions),
    time: 0
  };
}

/**
 * Per-frame cloak secondary motion:
 *  - a damped spring per row (lower rows are softer → lag/sway more),
 *  - wind flutter from time-based noise,
 *  - flare outward/backward with speed and while airborne,
 *  - a guard that pushes vertices behind the body plane so the cloak never
 *    intersects the legs.
 */
function animateCloak(cloak, dt, s) {
  if (!cloak) return;
  const mesh = cloak.mesh;
  const base = cloak.basePositions;
  const rowOf = cloak.rowOf;
  const rows = cloak.rows;
  const posAttr = mesh.geometry.attributes.position;
  const arr = posAttr.array;

  const speed = clamp(s.speed || 0, 0, 1.4);
  const action = s.action || 'none';
  const airborne = !s.grounded;
  cloak.time += dt * (1.5 + speed * 2.0);
  const t = cloak.time;

  /* ---------------- row springs ---------------- */
  // Backward flare target grows with speed / airborne / dramatic actions.
  let flare = 0.05 + speed * 0.16;
  if (airborne) flare += 0.14;
  if (action === 'ultimate' || action === 'lightning') flare += 0.08;
  if (action === 'dodge') flare += 0.06;
  flare = Math.min(flare, 0.42);
  // Lateral sway target (body turning / wind).
  const swayAmp = 0.03 + speed * 0.05;

  for (let j = 0; j < CLOAK_ROWS; j++) {
    const row = rows[j];
    const v = j / CLOAK_SEG_V;
    // Lower rows: softer spring + lighter damping → more lag and sway.
    const k = lerp(70, 16, v);
    const c = lerp(14, 5.5, v);
    const tx = Math.sin(t * 1.3 + j * 0.55) * swayAmp * v;
    const tz = -flare * v;
    row.vx += ((tx - row.ox) * k - row.vx * c) * dt;
    row.vz += ((tz - row.oz) * k - row.vz * c) * dt;
    row.ox += row.vx * dt;
    row.oz += row.vz * dt;
  }

  /* ---------------- wind flutter amplitude ---------------- */
  let flutterAmp = 0.02 + speed * 0.05;
  if (airborne) flutterAmp += 0.04;
  if (action === 'ultimate' || action === 'lightning') flutterAmp += 0.03;

  /* ---------------- per-vertex update ---------------- */
  for (let i = 0; i < arr.length; i += 3) {
    const bx = base[i];
    const by = base[i + 1];
    const bz = base[i + 2];
    const j = rowOf[i / 3];
    const v = j / CLOAK_SEG_V;
    const row = rows[j];

    // Wind flutter: layered time noise, strongest at the free hem.
    const flutter =
      (Math.sin(t * 3.4 + bx * 7.1 + by * 4.7) * 0.6 +
       Math.sin(t * 5.9 + bx * 3.3 - by * 8.2) * 0.4) *
      flutterAmp * v * v;

    // Radial direction (outward from the body axis) for the flutter push.
    const rl = Math.sqrt(bx * bx + bz * bz) || 1;
    const rx = bx / rl;
    const rz = bz / rl;

    const x = bx + row.ox + rx * flutter;
    // Swing, don't shear: as a row moves back/sideways, lift it so the cloth
    // keeps its length (pendulum arc) instead of stretching into a slanted board.
    const dist = v * CLOAK_LENGTH;
    const hOff = Math.min(Math.hypot(row.ox, row.oz), dist * 0.9);
    const lift = dist - Math.sqrt(Math.max(dist * dist - hOff * hOff, 0));
    const y = by + lift + Math.abs(flutter) * 0.35 * v; // flutter lifts the hem slightly
    let z = bz + row.oz + rz * flutter;

    // Leg-intersection guard: below the shoulders, cloth must stay behind
    // the body plane (model-space z).
    if (v > CLOAK_BODY_PLANE_V && z > CLOAK_BODY_PLANE) {
      z = CLOAK_BODY_PLANE - (z - CLOAK_BODY_PLANE) * 0.35;
    }

    arr[i] = x;
    arr[i + 1] = y;
    arr[i + 2] = z;
  }
  posAttr.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
}

/* ============================================================================
 * ThorAnimator
 * ==========================================================================*/

class ThorAnimator {
  /**
   * @param {THREE.Group} root     scaled model root (the mixer root)
   * @param {Object} clips         { name: THREE.AnimationClip } (in-place clips)
   * @param {Object} cloak         cloak { holder, mesh } or null
   */
  constructor(root, clips, cloak) {
    this.root = root;
    this.cloak = cloak;
    this.mixer = new THREE.AnimationMixer(root);
    this.actions = {};

    // Locomotion clips: loop, start faded out.
    const locomotionClips = ['Idle_Loop', 'Sword_Idle', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop'];
    for (const name of locomotionClips) {
      const clip = clips[name];
      if (!clip) continue;
      const a = this.mixer.clipAction(clip);
      a.loop = THREE.LoopRepeat;
      a.clampWhenFinished = false;
      a.setEffectiveWeight(0);
      a.play();
      this.actions[name] = a;
    }

    // Action clips: loop once, hold last frame, start faded out.
    for (const key of Object.keys(ACTION_WINDOWS)) {
      const clipName = ACTION_WINDOWS[key].clip;
      const clip = clips[clipName];
      if (!clip) continue;
      const a = this.mixer.clipAction(clip);
      a.loop = THREE.LoopOnce;
      a.clampWhenFinished = true;
      a.setEffectiveWeight(0);
      a.play();
      this.actions[key] = a;
    }

    // Catch clip: blended over locomotion.
    if (clips[CATCH_CONFIG.clip]) {
      const a = this.mixer.clipAction(clips[CATCH_CONFIG.clip]);
      a.loop = THREE.LoopOnce;
      a.clampWhenFinished = true;
      a.setEffectiveWeight(0);
      a.play();
      this.actions.catch = a;
    }

    // Ultimate clip: loops while the action is active.
    if (clips[ULTIMATE_CLIP]) {
      const a = this.mixer.clipAction(clips[ULTIMATE_CLIP]);
      a.loop = THREE.LoopRepeat;
      a.clampWhenFinished = false;
      a.setEffectiveWeight(0);
      a.play();
      this.actions.ultimate = a;
    }

    // Jump clips: Jump_Start for vy>4, then Jump_Loop; Jump_Land on landing.
    if (clips.Jump_Start) {
      const a = this.mixer.clipAction(clips.Jump_Start);
      a.loop = THREE.LoopOnce;
      a.clampWhenFinished = false;
      a.setEffectiveWeight(0);
      a.play();
      this.actions.jumpStart = a;
    }
    if (clips.Jump_Loop) {
      const a = this.mixer.clipAction(clips.Jump_Loop);
      a.loop = THREE.LoopRepeat;
      a.clampWhenFinished = false;
      a.setEffectiveWeight(0);
      a.play();
      this.actions.jumpLoop = a;
    }
    if (clips.Jump_Land) {
      const a = this.mixer.clipAction(clips.Jump_Land);
      a.loop = THREE.LoopOnce;
      a.clampWhenFinished = false;
      a.setEffectiveWeight(0);
      a.play();
      this.actions.jumpLand = a;
    }

    this.currentAction = 'none';
    this.locomotionWeight = 1;
    this._locomotionWeightTarget = 1;
    this._wasGrounded = true;
    this._landTimer = 0;
    // Combat stance: Sword_Idle blends in for COMBAT_STANCE_TIME seconds after
    // any attack action, then blends back to the calm Idle_Loop.
    this._combatTimer = 0;
    this._combatWeight = 0;
  }

  /**
   * @param {number} dt  seconds
   * @param {object} s   { speed, grounded, vy, action, actionT, hammerHeld, flying, time }
   */
  update(dt, s) {
    const speed = clamp(s.speed || 0, 0, 1.4);
    const action = s.action || 'none';

    /* ---------------- decide the action clip ---------------- */
    let actionKey = 'none';
    if (action !== 'none' && action !== 'catch' && action !== 'ultimate') {
      actionKey = ACTION_WINDOWS[action] ? action : 'none';
    }

    /* ---------------- combat stance (Sword_Idle) ---------------- */
    // Any attack action re-arms the 3-second combat-stance window; the stance
    // blends in/out smoothly via a damped weight.
    const ATTACK_ACTIONS = ['attack1', 'attack2', 'attack3', 'throw', 'slam', 'lightning', 'ultimate'];
    if (ATTACK_ACTIONS.includes(action)) {
      this._combatTimer = COMBAT_STANCE_TIME;
    } else if (this._combatTimer > 0) {
      this._combatTimer -= dt;
    }
    const combatTarget = this._combatTimer > 0 ? 1 : 0;
    this._combatWeight = damp(this._combatWeight, combatTarget, 6, dt);

    /* ---------------- locomotion weights ---------------- */
    const airborne = !s.grounded && action === 'none';
    let wIdle = 0, wSwordIdle = 0, wWalk = 0, wRun = 0, wSprint = 0;
    let wJumpStart = 0, wJumpLoop = 0, wJumpLand = 0;
    let tsWalk = 1, tsRun = 1, tsSprint = 1;

    // Landing detection: brief Jump_Land blend on landing.
    if (this._wasGrounded && !s.grounded) {
      // Just left the ground: no land animation.
    } else if (!this._wasGrounded && s.grounded) {
      // Just landed: play Jump_Land briefly.
      this._landTimer = 0.25;
    }
    this._wasGrounded = s.grounded;
    if (this._landTimer > 0) {
      this._landTimer -= dt;
      wJumpLand = clamp(this._landTimer / 0.25, 0, 1);
    }

    if (airborne && this.actions.jumpLoop) {
      if (s.vy > 4 && this.actions.jumpStart) {
        wJumpStart = 1;
      } else {
        wJumpLoop = 1;
      }
    } else if (action === 'none' || action === 'catch') {
      // Blend idle/walk/run/sprint by speed.
      if (speed <= SPEED_WALK) {
        const t = speed / SPEED_WALK;
        // Calm Idle_Loop vs combat Sword_Idle stance blend.
        wIdle = (1 - t) * (1 - this._combatWeight);
        wSwordIdle = (1 - t) * this._combatWeight;
        wWalk = t;
      } else if (speed <= SPEED_RUN) {
        const t = (speed - SPEED_WALK) / (SPEED_RUN - SPEED_WALK);
        wWalk = 1 - t;
        wRun = t;
      } else {
        const t = clamp((speed - SPEED_RUN) / (SPEED_SPRINT - SPEED_RUN), 0, 1);
        wRun = 1 - t;
        wSprint = t;
      }
      // Match stride rate to movement speed (no foot sliding).
      const actualSpeed = speed * PLAYER_SPEED_UNIT;
      tsWalk = clamp(actualSpeed / CLIP_NATURAL_SPEED.Walk_Loop, 0.6, 1.8);
      tsRun = clamp(actualSpeed / CLIP_NATURAL_SPEED.Jog_Fwd_Loop, 0.6, 1.8);
      tsSprint = clamp(actualSpeed / CLIP_NATURAL_SPEED.Sprint_Loop, 0.6, 1.8);
      // Ease the time scale near zero speed so idle stays natural.
      const tsBlend = clamp(speed / SPEED_WALK, 0, 1);
      tsWalk = lerp(1, tsWalk, tsBlend);
      tsRun = lerp(1, tsRun, tsBlend);
      tsSprint = lerp(1, tsSprint, tsBlend);
    }

    /* ---------------- action vs locomotion cross-fade ---------------- */
    const hasAction = actionKey !== 'none';
    this._locomotionWeightTarget = hasAction ? 0 : 1;
    const fadeLambda = action === 'catch' ? 14 : 10;
    this.locomotionWeight = damp(this.locomotionWeight, this._locomotionWeightTarget, fadeLambda, dt);

    /* ---------------- apply weights ---------------- */
    const lw = this.locomotionWeight;
    if (this.actions.Idle_Loop) this.actions.Idle_Loop.setEffectiveWeight(wIdle * lw);
    if (this.actions.Sword_Idle) this.actions.Sword_Idle.setEffectiveWeight(wSwordIdle * lw);
    if (this.actions.Walk_Loop) this.actions.Walk_Loop.setEffectiveWeight(wWalk * lw);
    if (this.actions.Jog_Fwd_Loop) this.actions.Jog_Fwd_Loop.setEffectiveWeight(wRun * lw);
    if (this.actions.Sprint_Loop) this.actions.Sprint_Loop.setEffectiveWeight(wSprint * lw);
    if (this.actions.jumpStart) this.actions.jumpStart.setEffectiveWeight(wJumpStart * lw);
    if (this.actions.jumpLoop) this.actions.jumpLoop.setEffectiveWeight(wJumpLoop * lw);
    if (this.actions.jumpLand) this.actions.jumpLand.setEffectiveWeight(wJumpLand);

    /* ---------------- action clip weight ---------------- */
    let actionWeight = 0;
    if (hasAction && this.actions[actionKey]) {
      actionWeight = 1 - lw;
      // 'hurt' fades out smoothly at the tail so the flinch blends back.
      if (actionKey === 'hurt' && s.actionT > 0.7) {
        actionWeight *= 1 - (s.actionT - 0.7) / 0.3;
      }
    }
    for (const key of Object.keys(ACTION_WINDOWS)) {
      if (this.actions[key]) {
        this.actions[key].setEffectiveWeight(key === actionKey ? actionWeight : 0);
      }
    }

    /* ---------------- catch clip (blended over locomotion) ---------------- */
    if (this.actions.catch) {
      if (action === 'catch') {
        this.actions.catch.setEffectiveWeight(CATCH_CONFIG.weight);
      } else {
        this.actions.catch.setEffectiveWeight(0);
      }
    }

    /* ---------------- ultimate clip (loops while active) ---------------- */
    if (this.actions.ultimate) {
      this.actions.ultimate.setEffectiveWeight(action === 'ultimate' ? 1 : 0);
    }

    /* ---------------- time scales ---------------- */
    if (this.actions.Walk_Loop) this.actions.Walk_Loop.timeScale = tsWalk;
    if (this.actions.Jog_Fwd_Loop) this.actions.Jog_Fwd_Loop.timeScale = tsRun;
    if (this.actions.Sprint_Loop) this.actions.Sprint_Loop.timeScale = tsSprint;

    /* ---------------- scrub the action clip by actionT ---------------- */
    let scrubbed = null;
    if (hasAction && this.actions[actionKey]) {
      const act = this.actions[actionKey];
      const clip = act.getClip();
      const win = ACTION_WINDOWS[actionKey].window;
      const t = clamp(s.actionT || 0, 0, 1);
      let target = lerp(win[0], win[1], t) * clip.duration;
      // 'dead' holds its last frame.
      if (actionKey === 'dead' && t >= 1) target = clip.duration;
      scrubbed = { act, target };
    }

    /* ---------------- scrub the catch clip ---------------- */
    let scrubbedCatch = null;
    if (action === 'catch' && this.actions.catch) {
      const act = this.actions.catch;
      const clip = act.getClip();
      const win = CATCH_CONFIG.window;
      const t = clamp(s.actionT || 0, 0, 1);
      const target = lerp(win[0], win[1], t) * clip.duration;
      scrubbedCatch = { act, target };
    }

    /* ---------------- advance the mixer ---------------- */
    this.mixer.update(dt);
    if (scrubbed) {
      scrubbed.act.time = scrubbed.target;
      this.mixer.update(0);
    }
    if (scrubbedCatch) {
      scrubbedCatch.act.time = scrubbedCatch.target;
      this.mixer.update(0);
    }

    /* ---------------- cloak ---------------- */
    animateCloak(this.cloak, dt, s);
  }
}

/* ============================================================================
 * createMixamoThor()
 * ==========================================================================*/

export function createMixamoThor() {
  if (!cache) {
    throw new Error('createMixamoThor() called before loadThorAssets() completed.');
  }
  const { bodyGltf, hairGlts, outfitGlts, clips } = cache;

  /* ---------------- body: find skin mesh and skeleton ---------------- */
  const root = bodyGltf.scene;
  const bodyMeshes = collectSkinnedMeshes(bodyGltf);
  if (bodyMeshes.length === 0) {
    throw new Error('Body glTF has no SkinnedMesh.');
  }
  // The main body skin mesh is 'SuperHero_Male' (mesh index 2).
  // The other two are 'Face' (eyebrows) and 'Face.001' (eyes).
  // We use the first SkinnedMesh as the primary body for skeleton reference.
  const bodySkinMesh = bodyMeshes.find((m) => m.name === 'SuperHero_Male') || bodyMeshes[0];
  const baseBones = {};
  for (const bone of bodySkinMesh.skeleton.bones) {
    baseBones[bone.name] = bone;
  }

  /* ---------------- load hair and outfit parts ---------------- */
  const partMeshes = [];
  const allPartGlts = [...hairGlts, ...outfitGlts];
  for (const gltf of allPartGlts) {
    const meshes = collectSkinnedMeshes(gltf);
    for (const mesh of meshes) {
      // Rebind to body skeleton.
      rebindMesh(mesh, baseBones);
      // Reparent next to the body skin mesh.
      reparentMesh(mesh, bodySkinMesh.parent);
      partMeshes.push(mesh);
    }
  }

  /* ---------------- scale: bounding-box height exactly 2.2, feet at y=0 ---- */
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  const scale = TARGET_HEIGHT / Math.max(size.y, 1e-6);
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);
  box.setFromObject(root);
  // Feet at y = 0.
  root.position.y -= box.min.y;
  root.updateMatrixWorld(true);

  // Model faces +Z already (verified: face/eyes at positive z, toes at larger z).
  // No yaw adjustment needed.

  /* ---------------- skin-under-clothes culling ---------------- */
  const outfitMeshes = partMeshes.filter((m) => {
    // Outfit meshes are from the outfit files; hair meshes are from hair files.
    // We can distinguish by checking if the mesh name contains 'Hair' or 'Eyebrows'.
    return !/Hair|Eyebrows|Face/i.test(m.name);
  });
  cullCoveredTriangles(bodySkinMesh, outfitMeshes, TARGET_HEIGHT);

  /* ---------------- material setup ---------------- */
  root.traverse((o) => {
    if (o.isMesh || o.isSkinnedMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.isSkinnedMesh) {
        o.frustumCulled = false;
      }
      const isHair = /Hair|Eyebrows|Face/i.test(o.name) ||
                     (o.material && /Hair/i.test(o.material.name));
      const isOutfit = /Ranger/i.test(o.name) ||
                       (o.material && /Ranger/i.test(o.material.name));
      const isSkin = o === bodySkinMesh ||
                     (o.material && /Superhero/i.test(o.material.name));
      const src = Array.isArray(o.material) ? o.material : [o.material];
      const converted = src.map((m) => setupMaterial(m || new THREE.MeshStandardMaterial(), isHair, isOutfit, isSkin));
      o.material = Array.isArray(o.material) ? converted : converted[0];
    }
  });

  /* ---------------- in-place clips (remove root motion X/Z) ----- */
  const inPlace = {};
  // Rest translations of root/pelvis. In this rig 'root' is rotated -90° about X,
  // so in pelvis-local space Z is UP and X/Y are horizontal (root motion).
  const restPos = {};
  for (const bn of ['root', 'pelvis']) {
    const b = findBone(root, bn);
    restPos[bn] = b ? b.position.clone() : new THREE.Vector3();
  }
  for (const name of Object.keys(clips)) {
    const srcClip = clips[name];
    const kept = [];
    for (const track of srcClip.tracks) {
      // Track names look like: "root.position" / "pelvis.position" / "BoneName.quaternion".
      const dot = track.name.lastIndexOf('.');
      if (dot < 0) {
        kept.push(track);
        continue;
      }
      const boneName = track.name.slice(0, dot);
      const prop = track.name.slice(dot + 1);
      if (prop === 'position' && (boneName === 'root' || boneName === 'pelvis')) {
        // Pin horizontal X/Y to the rest pose (removes root motion), keep Z = height/bob.
        const times = track.times;
        const values = track.values;
        const rp = restPos[boneName];
        const out = new Float32Array(values.length);
        for (let i = 0; i < values.length; i += 3) {
          out[i] = rp.x;               // X horizontal
          out[i + 1] = rp.y;           // Y horizontal
          out[i + 2] = boneName === 'root' ? rp.z : values[i + 2]; // Z up (pelvis bob kept)
        }
        kept.push(new THREE.VectorKeyframeTrack(track.name, times, out));
      } else {
        kept.push(track);
      }
    }
    inPlace[name] = new THREE.AnimationClip(srcClip.name + '_inplace', srcClip.duration, kept);
  }

  /* ---------------- hand socket (right hand) ---------------- */
  const handBone = findBone(root, 'hand_r');
  const handSocket = new THREE.Object3D();
  handSocket.name = 'handSocketR';
  if (handBone) {
    handBone.add(handSocket);
    root.updateMatrixWorld(true);
    // Accumulated world scale of the bone.
    const ws = new THREE.Vector3();
    handBone.getWorldScale(ws);
    const worldScale = Math.max(Math.abs(ws.x), Math.abs(ws.y), Math.abs(ws.z), 1e-6);
    const inv = 1 / worldScale;
    // Derive the grip from the hand's own finger bones (rest pose, world space):
    //   handle (+Y)  = pinky knuckle -> index knuckle (head on the thumb side)
    //   head   (+X)  = forearm/finger direction (striking faces lead the swing)
    //   origin       = knuckle-line centre pulled into the palm
    const knuckles = ['index_01_r', 'middle_01_r', 'ring_01_r', 'pinky_01_r'].map((n) => findBone(root, n));
    if (knuckles.every(Boolean)) {
      const wp = (o) => o.getWorldPosition(new THREE.Vector3());
      const [kI, kM, kR, kP] = knuckles.map(wp);
      const wrist = wp(handBone);
      const yAxis = kI.clone().sub(kP).normalize();                       // toward thumb side
      const fingerDir = kM.clone().add(kR).multiplyScalar(0.5).sub(wrist).normalize();
      const xAxis = fingerDir.clone().addScaledVector(yAxis, -fingerDir.dot(yAxis)).normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
      const palm = new THREE.Vector3().crossVectors(fingerDir, yAxis).normalize(); // palm-facing normal
      const grip = kI.clone().add(kM).add(kR).add(kP).multiplyScalar(0.25)
        .addScaledVector(palm, HAMMER_GRIP.palmOffset)
        .addScaledVector(xAxis, HAMMER_GRIP.fingerOffset);
      const worldQ = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
      const boneQ = handBone.getWorldQuaternion(new THREE.Quaternion());
      handSocket.quaternion.copy(boneQ.invert().multiply(worldQ));
      handSocket.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...HAMMER_GRIP.tweak)));
      handSocket.position.copy(handBone.worldToLocal(grip));
    } else {
      // HAMMER_GRIP.pos is in world meters -> convert to bone-local units.
      handSocket.position.set(HAMMER_GRIP.pos[0] * inv, HAMMER_GRIP.pos[1] * inv, HAMMER_GRIP.pos[2] * inv);
      handSocket.rotation.set(HAMMER_GRIP.rot[0], HAMMER_GRIP.rot[1], HAMMER_GRIP.rot[2]);
    }
    // Counter-scale so the attached Mjölnir has world scale 1.
    handSocket.scale.setScalar(inv);
  } else {
    // Should never happen with a Quaternius rig, but keep the contract:
    // parts.handSocketR must always exist.
    root.add(handSocket);
    handSocket.position.set(0, 1.2, 0.3);
  }

  /* ---------------- belt buckle glow (Megingjörð) ---------------- */
  const pelvisBone = findBone(root, 'pelvis');
  let buckleGlow = null;
  if (pelvisBone) {
    root.updateMatrixWorld(true);
    const ws = new THREE.Vector3();
    pelvisBone.getWorldScale(ws);
    const worldScale = Math.max(Math.abs(ws.x), Math.abs(ws.y), Math.abs(ws.z), 1e-6);
    const inv = 1 / worldScale;

    buckleGlow = new THREE.MeshStandardMaterial({
      color: 0xd4af37,
      emissive: 0xffc94d,
      emissiveIntensity: 0.4,
      roughness: 0.35,
      metalness: 0.8,
      envMapIntensity: 1.2
    });
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.03), buckleGlow);
    buckle.castShadow = true;
    const holder = new THREE.Object3D();
    holder.add(buckle);
    // Place in MODEL space (front of the waist, model faces +Z), then convert
    // into the pelvis bone's rotated local frame so it sits on the belt.
    const pelvisWorld = new THREE.Vector3();
    pelvisBone.getWorldPosition(pelvisWorld);
    const target = pelvisWorld.clone().add(new THREE.Vector3(0, BUCKLE_OFFSET[1], BUCKLE_OFFSET[2]));
    pelvisBone.add(holder);
    holder.position.copy(pelvisBone.worldToLocal(target));
    const boneQ = new THREE.Quaternion();
    pelvisBone.getWorldQuaternion(boneQ);
    const rootQ = new THREE.Quaternion();
    root.getWorldQuaternion(rootQ);
    holder.quaternion.copy(boneQ.invert().multiply(rootQ));
    holder.scale.setScalar(inv);
  }

  /* ---------------- cloak on the spine_03 bone ---------------- */
  const spine3Bone = findBone(root, 'spine_03');
  let cloak = null;
  if (spine3Bone) {
    root.updateMatrixWorld(true);
    const ws = new THREE.Vector3();
    spine3Bone.getWorldScale(ws);
    const worldScale = Math.max(Math.abs(ws.x), Math.abs(ws.y), Math.abs(ws.z), 1e-6);
    cloak = buildCloak(spine3Bone, worldScale);
  }

  /* ---------------- animator ---------------- */
  const animator = new ThorAnimator(root, inPlace, cloak);

  return {
    group: root,
    parts: { handSocketR: handSocket },
    materials: { buckleGlow },
    animator
  };
}