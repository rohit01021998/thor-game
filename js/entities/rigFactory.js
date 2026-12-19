// js/entities/rigFactory.js — generic villain rig factory (SPEC3.md, W6).
// Builds real rigged characters from the CC0 Quaternius assets (same skeleton
// and files Thor uses) for Draugr / Frost Giant / Hrungnir:
//   - loads + caches body, hair, Peasant outfit parts and meshopt-compressed
//     animation clips (never throws),
//   - assembles a TEMPLATE per def.key (skeleton rebinding, skin-under-cloth
//     triangle culling, material setup, eye glow, scaled to def.height),
//   - clones the template per enemy with SkeletonUtils.clone (cheap),
//   - exposes a Rig: mixer-driven play/playOnce cross-fades, per-frame
//     boneScale/boneRot shaping, model-space attach(), per-instance materials
//     (so EnemyBase hit-flash works per enemy) and dispose().
//
// Root-motion knowledge reused from thorMixamo.js: in this rig 'root' is
// rotated -90° about X, so in pelvis-local space Z is UP and X/Y are
// horizontal; attachments are placed in MODEL space and converted with
// worldToLocal / inverse bone world quaternion.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

/* ============================================================================
 * Asset paths (relative to index.html) and cache
 * ==========================================================================*/

const THOR_DIR = 'assets/thor/';
const BODY_FILE = 'body/Superhero_Male_FullBody.gltf';
const ANIM_FILE = 'anim/thor_anims.glb';

// Part files preloaded by loadRigAssets (paths relative to assets/thor/).
// Any def.parts entry not in this list is skipped with a console warning
// (createRig is synchronous, so parts must be preloaded).
const PRELOAD_PARTS = [
  'hair/Hair_Long.gltf',
  'hair/Hair_Beard.gltf',
  'hair/Eyebrows_Regular.gltf',
  'hair/Hair_SimpleParted.gltf',
  'outfit/Male_Peasant_Body.gltf',
  'outfit/Male_Peasant_Legs.gltf'
];

let cache = null; // { bodyGltf, partGlts: Map, clips }
let ready = false;

const templates = new Map(); // def.key -> template rig (shared geometry)

/* ============================================================================
 * loadRigAssets(onProgress) — never throws.
 * ==========================================================================*/

export async function loadRigAssets(onProgress) {
  if (ready) return;
  const report = typeof onProgress === 'function' ? onProgress : () => {};

  report('Loading villain rig assets…');
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  const allFiles = [BODY_FILE, ...PRELOAD_PARTS, ANIM_FILE];
  const results = await Promise.allSettled(
    allFiles.map((f) => loader.loadAsync(THOR_DIR + f))
  );

  const loaded = new Map();
  const failed = [];
  for (let i = 0; i < allFiles.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled' && r.value) {
      loaded.set(allFiles[i], r.value);
    } else {
      failed.push(allFiles[i]);
      console.warn('[rigFactory] failed to load', allFiles[i], r.reason || '');
    }
    report(`Loaded ${i + 1}/${allFiles.length} rig files…`);
  }

  const bodyGltf = loaded.get(BODY_FILE);
  const animGltf = loaded.get(ANIM_FILE);
  if (!bodyGltf) {
    ready = false;
    console.error('[rigFactory] body glTF missing — villain rigs unavailable:', failed.join(', '));
    return;
  }
  if (!animGltf || !animGltf.animations || animGltf.animations.length === 0) {
    ready = false;
    console.error('[rigFactory] animation glb missing/empty — villain rigs unavailable:', failed.join(', '));
    return;
  }

  const clips = {};
  for (const clip of animGltf.animations) clips[clip.name] = clip;

  const partGlts = new Map();
  for (const f of PRELOAD_PARTS) {
    if (loaded.has(f)) partGlts.set(f, loaded.get(f));
  }

  cache = { bodyGltf, partGlts, clips };
  ready = true;
  report('Villain rig assets ready.');
}

export function rigAssetsReady() {
  return ready;
}

/* ============================================================================
 * Helpers (adapted from thorMixamo.js)
 * ==========================================================================*/

function findBone(root, name) {
  let found = null;
  root.traverse((o) => {
    if (!found && o.name === name) found = o;
  });
  return found;
}

function collectSkinnedMeshes(gltf) {
  const meshes = [];
  gltf.scene.traverse((o) => {
    if (o.isSkinnedMesh) meshes.push(o);
  });
  return meshes;
}

function rebindMesh(mesh, baseBones) {
  const oldBones = mesh.skeleton.bones;
  const newBones = oldBones.map((b) => baseBones[b.name] || b);
  const newSkeleton = new THREE.Skeleton(newBones, mesh.skeleton.boneInverses);
  mesh.bind(newSkeleton, mesh.bindMatrix);
  mesh.skeleton = newSkeleton;
}

function reparentMesh(mesh, newParent) {
  mesh.updateWorldMatrix(true, false);
  mesh.parent.updateWorldMatrix(true, false);
  newParent.updateWorldMatrix(true, false);
  const worldPos = new THREE.Vector3();
  const worldQuat = new THREE.Quaternion();
  const worldScale = new THREE.Vector3();
  mesh.matrixWorld.decompose(worldPos, worldQuat, worldScale);
  mesh.parent.remove(mesh);
  newParent.add(mesh);
  newParent.updateWorldMatrix(true, false);
  const parentInverse = new THREE.Matrix4().copy(newParent.matrixWorld).invert();
  mesh.matrix.copy(parentInverse).multiply(
    new THREE.Matrix4().compose(worldPos, worldQuat, worldScale)
  );
  mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
  mesh.matrixAutoUpdate = true;
}

/* ---------------- skin-under-clothes triangle culling ---------------- */

const COVER_DIST_BASE = 0.06;      // meters at 2.2 m height
const COVER_DIST_BOOTS_MULT = 1.6;
const SPATIAL_HASH_CELL = 0.05;
const PROTECTED_BONE_PATTERN = /^(Head|neck_01|hand_[lr]|.*_0[1-4]_leaf_[lr]|.*_0[1-4]_[lr])$/;
const BOOTS_BONE_PATTERN = /^(foot_[lr]|ball_[lr]|ball_leaf_[lr]|calf_[lr])$/;

function computeDominantBones(mesh) {
  const geo = mesh.geometry;
  const jointsAttr = geo.getAttribute('skinIndex');
  const weightsAttr = geo.getAttribute('skinWeight');
  if (!jointsAttr || !weightsAttr) {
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

function buildSpatialHash(positions, cell) {
  const map = new Map();
  const count = positions.length / 3;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    const key = Math.floor(x / cell) + ',' + Math.floor(y / cell) + ',' + Math.floor(z / cell);
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(i);
  }
  return { cell, map, positions };
}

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
        const list = hash.map.get((cx + dx) + ',' + (cy + dy) + ',' + (cz + dz));
        if (!list) continue;
        for (const idx of list) {
          const ddx = hash.positions[idx * 3] - x;
          const ddy = hash.positions[idx * 3 + 1] - y;
          const ddz = hash.positions[idx * 3 + 2] - z;
          if (ddx * ddx + ddy * ddy + ddz * ddz <= distSq) return true;
        }
      }
    }
  }
  return false;
}

function cullCoveredTriangles(bodyMesh, outfitMeshes, modelHeight) {
  const coverDist = COVER_DIST_BASE * (modelHeight / 2.2);
  const coverDistBoots = coverDist * COVER_DIST_BOOTS_MULT;

  bodyMesh.skeleton.pose();
  bodyMesh.updateWorldMatrix(true, false);

  const outfitPositions = [];
  for (const om of outfitMeshes) {
    om.skeleton.pose();
    om.updateWorldMatrix(true, false);
    outfitPositions.push(computeWorldVertexPositions(om));
  }
  if (outfitPositions.length === 0) return;

  const allOutfit = new Float32Array(
    outfitPositions.reduce((sum, p) => sum + p.length, 0)
  );
  let offset = 0;
  for (const p of outfitPositions) {
    allOutfit.set(p, offset);
    offset += p.length;
  }
  const hash = buildSpatialHash(allOutfit, SPATIAL_HASH_CELL);

  const dominantBones = computeDominantBones(bodyMesh);
  const bodyPositions = computeWorldVertexPositions(bodyMesh);

  const geo = bodyMesh.geometry;
  const indexAttr = geo.getIndex();
  if (!indexAttr) return;
  const indices = indexAttr.array;
  const triCount = indices.length / 3;

  const keep = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];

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

    const isBoots =
      BOOTS_BONE_PATTERN.test(b0) ||
      BOOTS_BONE_PATTERN.test(b1) ||
      BOOTS_BONE_PATTERN.test(b2);
    const dist = isBoots ? coverDistBoots : coverDist;

    const x0 = bodyPositions[i0 * 3], y0 = bodyPositions[i0 * 3 + 1], z0 = bodyPositions[i0 * 3 + 2];
    const x1 = bodyPositions[i1 * 3], y1 = bodyPositions[i1 * 3 + 1], z1 = bodyPositions[i1 * 3 + 2];
    const x2 = bodyPositions[i2 * 3], y2 = bodyPositions[i2 * 3 + 1], z2 = bodyPositions[i2 * 3 + 2];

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
 * Material setup (template level)
 * ==========================================================================*/

function toStandard(mat) {
  if (mat.isMeshStandardMaterial) return mat;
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
  return std;
}

/**
 * Classify a mesh/material within the template: 'skin' | 'hair' | 'cloth' |
 * 'eyes' | 'brows' | 'other'.
 */
function classifyMesh(mesh, matName) {
  const n = mesh.name || '';
  const mn = matName || '';
  if (mn === 'MI_Eyes' || /Face\.001/.test(n)) return 'eyes';
  // Hair meshes first: Hair_Beard's mesh is 'Plane.006' but shares the
  // 'MI_Hair_1' material with the body's eyebrow 'Face' mesh.
  if (/^Hair_|^Plane\.006$/.test(n)) return 'hair';
  if (mn === 'MI_Hair_1' || /Face$/.test(n)) return 'brows';
  if (/MI_Hair/.test(mn)) return 'hair';
  if (/Peasant|Ranger/i.test(n) || /MI_Peasant|MI_Ranger/i.test(mn)) return 'cloth';
  if (/Superhero/i.test(mn) || /Sphere\.005/.test(n)) return 'skin';
  return 'other';
}

/* ============================================================================
 * Template build
 * ==========================================================================*/

/**
 * Build (once per def.key) the shared template rig:
 * { group (scaled to def.height, feet y=0, facing +Z), bones, meshes,
 *   templateMaterials: { skin, cloth, hair, eyeGlow }, eyePositions,
 *   restScales: Map bone -> Vector3 }
 */
function buildTemplate(def) {
  const { bodyGltf, partGlts, clips } = cache;

  // --- body: clone the cached gltf scene so the template never mutates cache.
  // SkeletonUtils.clone SHARES geometry and materials with the source, so we
  // clone the body geometry and every material per template below — otherwise
  // cloth culling / skin-map tweaks would leak between templates (draugr vs
  // giant vs boss) and into the shared cache.
  const root = SkeletonUtils.clone(bodyGltf.scene);
  const bodyMeshes = [];
  root.traverse((o) => {
    if (o.isSkinnedMesh) bodyMeshes.push(o);
  });
  if (bodyMeshes.length === 0) {
    throw new Error('rigFactory: body glTF has no SkinnedMesh.');
  }
  const bodySkinMesh =
    bodyMeshes.find((m) => m.name === 'Sphere.005_Retopology.004') ||
    bodyMeshes.find((m) => classifyMesh(m, m.material && m.material.name) === 'skin') ||
    bodyMeshes[0];
  // Per-template geometry clones (cloth culling must not touch the cache).
  for (const m of bodyMeshes) {
    m.geometry = m.geometry.clone();
  }
  const baseBones = {};
  for (const bone of bodySkinMesh.skeleton.bones) {
    baseBones[bone.name] = bone;
  }

  // --- part meshes (hair + outfit), rebound to the body skeleton
  const partMeshes = [];
  const missingParts = [];
  for (const partPath of def.parts || []) {
    const gltf = partGlts.get(partPath);
    if (!gltf) {
      missingParts.push(partPath);
      continue;
    }
    for (const mesh of collectSkinnedMeshes(gltf)) {
      const cloned = mesh.clone(); // keeps source bones; rebindMesh maps them by name
      cloned.geometry = cloned.geometry.clone(); // per-template geometry
      mesh.parent.add(cloned); // same parent as the source so reparentMesh can resolve its world transform
      rebindMesh(cloned, baseBones);
      reparentMesh(cloned, bodySkinMesh.parent);
      partMeshes.push(cloned);
    }
  }
  if (missingParts.length > 0) {
    console.warn('[rigFactory] rig "' + def.key + '": part files not preloaded, skipped:', missingParts.join(', '));
  }

  // --- scale: height exactly def.height, feet at y = 0
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  box.getSize(size);
  const scale = def.height / Math.max(size.y, 1e-6);
  root.scale.setScalar(scale);
  root.updateMatrixWorld(true);
  box.setFromObject(root);
  root.position.y -= box.min.y;
  root.updateMatrixWorld(true);

  // --- skin-under-clothes culling (outfit meshes only, never hair)
  const outfitMeshes = partMeshes.filter((m) => {
    const cls = classifyMesh(m, m.material && m.material.name);
    return cls === 'cloth';
  });
  cullCoveredTriangles(bodySkinMesh, outfitMeshes, def.height);

  // --- eye positions from the 'MI_Eyes' mesh bounding box (rest pose),
  //     split left/right, expressed in root-local (model) space.
  let eyePositions = null;
  const eyesMesh = bodyMeshes.find((m) => classifyMesh(m, m.material && m.material.name) === 'eyes');
  if (eyesMesh) {
    eyesMesh.skeleton.pose();
    eyesMesh.updateWorldMatrix(true, false);
    const ebox = new THREE.Box3().setFromObject(eyesMesh);
    const center = ebox.getCenter(new THREE.Vector3());
    const halfX = Math.max(ebox.max.x - ebox.min.x, 1e-6) / 2;
    // Model space (+Z forward): eyes sit slightly in front of the eye center.
    const spread = halfX * 0.9;
    const front = ebox.max.z - (ebox.max.z - ebox.min.z) * 0.25;
    eyePositions = [
      new THREE.Vector3(center.x - spread, center.y, front),
      new THREE.Vector3(center.x + spread, center.y, front)
    ];
  }

  // --- template materials (cloned per instance later)
  const templateMaterials = { skin: null, cloth: null, hair: null, eyeGlow: null };
  const texLoader = new THREE.TextureLoader();

  root.traverse((o) => {
    if (!o.isMesh && !o.isSkinnedMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    if (o.isSkinnedMesh) o.frustumCulled = false;
    const src = Array.isArray(o.material) ? o.material : [o.material];
    // Clone materials per template: SkeletonUtils.clone shares material
    // references with the cached gltf, and we mutate them below.
    const converted = src.map((m) => toStandard(m ? m.clone() : new THREE.MeshStandardMaterial()));
    o.material = Array.isArray(o.material) ? converted : converted[0];

    for (const mat of converted) {
      const cls = classifyMesh(o, mat.name);
      if (cls === 'skin') {
        if (def.skinMap) {
          const t = loadTexCached(texLoader, def.skinMap, true);
          t.colorSpace = THREE.SRGBColorSpace;
          mat.map = t;
        }
        mat.color.set(def.skinColor !== undefined ? def.skinColor : 0xffffff);
        mat.roughness = def.skinRoughness !== undefined ? def.skinRoughness : 0.8;
        if (def.skinEmissiveMap) {
          const t = loadTexCached(texLoader, def.skinEmissiveMap, false);
          mat.emissiveMap = t;
        }
        mat.emissive.set(def.skinEmissive !== undefined ? def.skinEmissive : 0x000000);
        mat.emissiveIntensity = def.skinEmissiveIntensity !== undefined ? def.skinEmissiveIntensity : 0;
        if (typeof def.skinOnBeforeCompile === 'function') {
          mat.onBeforeCompile = def.skinOnBeforeCompile;
        }
        mat.envMapIntensity = 1.3;
        templateMaterials.skin = mat;
      } else if (cls === 'hair') {
        mat.color.set(def.hairColor !== undefined ? def.hairColor : 0xcccccc);
        mat.roughness = 0.55;
        mat.envMapIntensity = 1.3;
        templateMaterials.hair = mat;
      } else if (cls === 'cloth') {
        if (def.clothMap) {
          const t = loadTexCached(texLoader, def.clothMap, true);
          t.colorSpace = THREE.SRGBColorSpace;
          mat.map = t;
        }
        mat.color.set(def.clothColor !== undefined ? def.clothColor : 0xffffff);
        // ORM texture → ao/roughness/metalness channels (GLTFLoader already
        // wired roughnessMap/metalnessMap from the same texture).
        if (mat.roughnessMap && !mat.aoMap) mat.aoMap = mat.roughnessMap;
        mat.envMapIntensity = 1.3;
        templateMaterials.cloth = mat;
      } else if (cls === 'eyes' || cls === 'brows') {
        mat.envMapIntensity = 1.3;
      } else {
        mat.envMapIntensity = 1.3;
      }
    }
  });

  // --- eye glow spheres (template-level; cloned per instance)
  let eyeGlowMat = null;
  if (def.eyeGlow && eyePositions) {
    const g = def.eyeGlow;
    eyeGlowMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(g.color !== undefined ? g.color : 0x66ccff).multiplyScalar(
        Math.max(g.intensity !== undefined ? g.intensity : 6, 1) * 0.35
      ),
      toneMapped: false
    });
    const size = g.size !== undefined ? g.size : 0.022;
    const geo = new THREE.SphereGeometry(size, 10, 8);
    const headBone = findBone(root, 'Head');
    const parent = headBone || bodySkinMesh.parent;
    parent.updateWorldMatrix(true, false);
    for (const p of eyePositions) {
      const sphere = new THREE.Mesh(geo, eyeGlowMat);
      sphere.frustumCulled = false;
      // Place in MODEL space, convert into the parent's rotated local frame.
      const worldP = root.localToWorld(p.clone());
      parent.add(sphere);
      sphere.position.copy(parent.worldToLocal(worldP));
      const boneQ = new THREE.Quaternion();
      parent.getWorldQuaternion(boneQ);
      const rootQ = new THREE.Quaternion();
      root.getWorldQuaternion(rootQ);
      sphere.quaternion.copy(boneQ.invert().multiply(rootQ));
      const ws = new THREE.Vector3();
      parent.getWorldScale(ws);
      sphere.scale.setScalar(1 / Math.max(Math.abs(ws.x), Math.abs(ws.y), Math.abs(ws.z), 1e-6));
    }
    templateMaterials.eyeGlow = eyeGlowMat;
  }
  if (def.hideEyes && eyesMesh) {
    eyesMesh.visible = false;
  }

  // --- rest scales of every bone (for per-frame boneScale shaping)
  const restScales = new Map();
  root.traverse((o) => {
    if (o.isBone) restScales.set(o, o.scale.clone());
  });

  const bones = {};
  root.traverse((o) => {
    if (o.isBone) bones[o.name] = o;
  });

  return {
    group: root,
    bones,
    templateMaterials,
    restScales,
    clips
  };
}

/* ============================================================================
 * In-place clips (root motion removed) — shared across all rigs.
 * 'root' is rotated -90° about X: in pelvis-local space Z is UP, X/Y are
 * horizontal. Pelvis keeps Z (height/bob); root is fully pinned.
 * ==========================================================================*/

let inPlaceClips = null;

function getInPlaceClips() {
  if (inPlaceClips) return inPlaceClips;
  const { bodyGltf, clips } = cache;
  const root = bodyGltf.scene;
  const restPos = {};
  for (const bn of ['root', 'pelvis']) {
    const b = findBone(root, bn);
    restPos[bn] = b ? b.position.clone() : new THREE.Vector3();
  }
  inPlaceClips = {};
  for (const name of Object.keys(clips)) {
    const srcClip = clips[name];
    const kept = [];
    for (const track of srcClip.tracks) {
      const dot = track.name.lastIndexOf('.');
      if (dot < 0) {
        kept.push(track);
        continue;
      }
      const boneName = track.name.slice(0, dot);
      const prop = track.name.slice(dot + 1);
      if (prop === 'position' && (boneName === 'root' || boneName === 'pelvis')) {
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
    inPlaceClips[name] = new THREE.AnimationClip(srcClip.name + '_inplace', srcClip.duration, kept);
  }
  return inPlaceClips;
}

/* ============================================================================
 * Rig (per-instance)
 * ==========================================================================*/

class Rig {
  constructor(template, def) {
    this.def = def;
    this.template = template;

    // Clone the template (geometry + skeleton shared/copied cheaply).
    const group = SkeletonUtils.clone(template.group);
    this.group = group;

    // Bone map on the clone.
    this.bones = {};
    group.traverse((o) => {
      if (o.isBone) this.bones[o.name] = o;
    });

    // Rest scales on the clone (template restScales are keyed by template bones).
    this.restScales = new Map();
    group.traverse((o) => {
      if (o.isBone) this.restScales.set(o, o.scale.clone());
    });

    // Per-instance material clones so hit-flash (emissive white) is per enemy.
    const materials = { skin: null, cloth: null, hair: null, eyeGlow: null };
    const matCloneMap = new Map();
    group.traverse((o) => {
      if (!o.isMesh && !o.isSkinnedMesh) return;
      const src = Array.isArray(o.material) ? o.material : [o.material];
      const cloneOne = (m) => {
        if (!m) return m;
        let c = matCloneMap.get(m);
        if (!c) {
          c = m.clone();
          matCloneMap.set(m, c);
        }
        return c;
      };
      o.material = Array.isArray(o.material) ? src.map(cloneOne) : cloneOne(src[0]);
    });
    // Map template materials to their per-instance clones.
    for (const key of Object.keys(template.templateMaterials)) {
      const tm = template.templateMaterials[key];
      if (tm) materials[key] = matCloneMap.get(tm) || null;
    }
    this.materials = materials;

    // All rig meshes (for enemy.hitFlashMeshes).
    this.meshes = [];
    group.traverse((o) => {
      if (o.isMesh || o.isSkinnedMesh) this.meshes.push(o);
    });

    // Mixer + action bookkeeping.
    this.mixer = new THREE.AnimationMixer(group);
    this._actions = new Map();      // clipName -> AnimationAction
    this._baseTimeScale = new Map(); // AnimationAction -> base timeScale
    this._globalTimeScale = 1;
    this._current = null;

    // Per-frame shaping state.
    this._boneScaleFactors = [];
    if (def.boneScale) {
      for (const boneName of Object.keys(def.boneScale)) {
        const bone = this.bones[boneName];
        if (!bone) {
          console.warn('[rigFactory] rig "' + def.key + '": boneScale bone not found:', boneName);
          continue;
        }
        const f = def.boneScale[boneName];
        this._boneScaleFactors.push({ bone, sx: f[0], sy: f[1], sz: f[2] });
      }
    }
    this._boneRotQuats = [];
    if (def.boneRot) {
      for (const boneName of Object.keys(def.boneRot)) {
        const bone = this.bones[boneName];
        if (!bone) {
          console.warn('[rigFactory] rig "' + def.key + '": boneRot bone not found:', boneName);
          continue;
        }
        const e = def.boneRot[boneName];
        this._boneRotQuats.push({
          bone,
          q: new THREE.Quaternion().setFromEuler(new THREE.Euler(e[0], e[1], e[2]))
        });
      }
    }
  }

  _getAction(clipName) {
    let a = this._actions.get(clipName);
    if (a) return a;
    const clips = getInPlaceClips();
    const clip = clips[clipName];
    if (!clip) {
      console.warn('[rigFactory] clip not found:', clipName);
      return null;
    }
    a = this.mixer.clipAction(clip);
    a.play();
    this._actions.set(clipName, a);
    this._baseTimeScale.set(a, 1);
    return a;
  }

  _applyTimeScale(a, ts) {
    this._baseTimeScale.set(a, ts);
    a.timeScale = ts * this._globalTimeScale;
  }

  /**
   * Cross-fade to a clip.
   * opts: { loop = true, fade = 0.15, timeScale = 1, clampWhenFinished = true, once = false }
   */
  play(clipName, opts = {}) {
    const {
      loop = true,
      fade = 0.15,
      timeScale = 1,
      clampWhenFinished = true,
      once = false
    } = opts;
    const a = this._getAction(clipName);
    if (!a) return null;
    a.loop = (once || !loop) ? THREE.LoopOnce : THREE.LoopRepeat;
    a.clampWhenFinished = clampWhenFinished;
    this._applyTimeScale(a, timeScale);
    a.setEffectiveWeight(1);
    a.enabled = true;
    if (this._current && this._current !== a && this._current.isRunning()) {
      this._current.crossFadeTo(a, fade, false);
    } else {
      a.reset();
      a.fadeIn(fade > 0 ? fade : 0.0001);
    }
    this._current = a;
    return a;
  }

  /**
   * Non-looping one-shot, optionally a sub-range of the clip.
   * opts: { fade = 0.12, timeScale = 1, window: [w0, w1] }
   * Returns the duration (seconds) the one-shot will take.
   */
  playOnce(clipName, opts = {}) {
    const { fade = 0.12, timeScale = 1, window: win = null } = opts;
    const a = this._getAction(clipName);
    if (!a) return 0;
    const clip = a.getClip();
    const w0 = win ? win[0] : 0;
    const w1 = win ? win[1] : 1;
    a.loop = THREE.LoopOnce;
    a.clampWhenFinished = true;
    this._applyTimeScale(a, timeScale);
    a.setEffectiveWeight(1);
    a.enabled = true;
    a.time = w0 * clip.duration;
    if (this._current && this._current !== a && this._current.isRunning()) {
      this._current.crossFadeTo(a, fade, false);
    } else {
      a.fadeIn(fade > 0 ? fade : 0.0001);
    }
    this._current = a;
    return ((w1 - w0) * clip.duration) / Math.max(timeScale, 1e-6);
  }

  setTimeScale(s) {
    this._globalTimeScale = s;
    for (const [a, base] of this._baseTimeScale) {
      a.timeScale = base * s;
    }
  }

  update(dt) {
    this.mixer.update(dt);
    // boneScale: local scale multiply every frame (rest × factor).
    for (const { bone, sx, sy, sz } of this._boneScaleFactors) {
      const rest = this.restScales.get(bone);
      bone.scale.set(
        (rest ? rest.x : 1) * sx,
        (rest ? rest.y : 1) * sy,
        (rest ? rest.z : 1) * sz
      );
    }
    // boneRot: extra euler post-multiplied after the mixer wrote quaternions.
    for (const { bone, q } of this._boneRotQuats) {
      bone.quaternion.multiply(q);
    }
  }

  /**
   * Attach an object in MODEL-space terms: modelPos (meters) and modelEuler
   * (radians) are expressed in the rig's model space (feet at y=0, +Z
   * forward, world meters). Handles the rotated bone frames and counter-
   * scales the object so it keeps world size.
   */
  attach(boneName, object3D, modelPos = [0, 0, 0], modelEuler = [0, 0, 0]) {
    const bone = this.bones[boneName];
    if (!bone) {
      console.warn('[rigFactory] attach: bone not found:', boneName);
      return object3D;
    }
    this.group.updateMatrixWorld(true);
    const rootScale = this.group.scale.x || 1;

    // Target position in root-local space: bone position + model offset.
    const boneWorld = bone.getWorldPosition(new THREE.Vector3());
    const boneRootLocal = this.group.worldToLocal(boneWorld.clone());
    const targetRootLocal = boneRootLocal.clone().add(
      new THREE.Vector3(modelPos[0], modelPos[1], modelPos[2]).multiplyScalar(rootScale)
    );

    bone.add(object3D);
    object3D.position.copy(bone.worldToLocal(targetRootLocal));

    // Orientation: align to model axes (root orientation), then apply euler.
    const boneQ = new THREE.Quaternion();
    bone.getWorldQuaternion(boneQ);
    const rootQ = new THREE.Quaternion();
    this.group.getWorldQuaternion(rootQ);
    object3D.quaternion.copy(boneQ.invert().multiply(rootQ));
    if (modelEuler[0] || modelEuler[1] || modelEuler[2]) {
      object3D.quaternion.multiply(
        new THREE.Quaternion().setFromEuler(new THREE.Euler(modelEuler[0], modelEuler[1], modelEuler[2]))
      );
    }

    // Counter-scale so the attached object keeps world size.
    const ws = new THREE.Vector3();
    bone.getWorldScale(ws);
    object3D.scale.setScalar(1 / Math.max(Math.abs(ws.x), Math.abs(ws.y), Math.abs(ws.z), 1e-6));
    return object3D;
  }

  /** Dispose cloned materials only (geometry is shared with the template). */
  dispose() {
    const disposed = new Set();
    this.group.traverse((o) => {
      if (!o.isMesh && !o.isSkinnedMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && !disposed.has(m)) {
          disposed.add(m);
          m.dispose();
        }
      }
    });
    this.mixer.stopAllAction();
    this._actions.clear();
    this._baseTimeScale.clear();
    this._current = null;
  }
}

/* ============================================================================
 * createRig(def)
 * ==========================================================================*/

// One texture object per URL: loading the same image per body part caused
// duplicate decodes + GPU uploads (a visible hitch on first spawn).
const _texCache = new Map();
function loadTexCached(loader, url, srgb) {
  const key = url + (srgb ? '|srgb' : '');
  let t = _texCache.get(key);
  if (!t) {
    t = loader.load(url);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    _texCache.set(key, t);
  }
  return t;
}

export function createRig(def) {
  if (!ready || !cache) {
    throw new Error(
      'createRig() called before loadRigAssets() completed (or asset loading failed — check the console for missing files under assets/thor/).'
    );
  }
  if (!def || !def.key) {
    throw new Error('createRig(def): def.key is required.');
  }
  let template = templates.get(def.key);
  if (!template) {
    template = buildTemplate(def);
    templates.set(def.key, template);
  }
  return new Rig(template, def);
}