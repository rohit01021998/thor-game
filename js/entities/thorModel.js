import * as THREE from 'three';

/* ============================================================================
 * THUNDERBORN — js/entities/thorModel.js
 * Procedural mythological Thor: model builder, Mjölnir builder, and the
 * procedural animator (ThorAnimator).
 *
 * Conventions (from SPEC.md):
 *  - Y is up, 1 unit = 1 meter, Thor is ~2.2 units tall, feet at y = 0.
 *  - Models face +Z in local space; group.rotation.y = yaw to face a direction.
 *  - Joint groups sit AT the joint pivot; limb meshes are offset downward
 *    inside them so rotating a joint bends the limb naturally.
 *  - All meshes castShadow. All textures are canvas-drawn (no assets).
 * ==========================================================================*/

/* ---------------------------------------------------------------------------
 * Small local helpers (kept private so this module has zero dependencies).
 * -------------------------------------------------------------------------*/

const _tmpVec = new THREE.Vector3();

function dampNum(a, b, lambda, dt) {
  return a + (b - a) * (1 - Math.exp(-lambda * dt));
}

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function easeOutCubic(t) {
  const u = 1 - t;
  return 1 - u * u * u;
}

function easeInCubic(t) {
  return t * t * t;
}

function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

/* ---------------------------------------------------------------------------
 * Canvas texture factory
 * -------------------------------------------------------------------------*/

function makeTexture(width, height, drawFn, repeatX = 1, repeatY = 1) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  drawFn(g, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  return tex;
}

/* Chainmail: staggered rows of interlocking iron rings. */
function drawChainmail(g, w, h) {
  g.fillStyle = '#3c4048';
  g.fillRect(0, 0, w, h);
  const cols = 16;
  const rows = 16;
  const cw = w / cols;
  const ch = h / rows;
  for (let r = 0; r <= rows; r++) {
    const y = r * ch;
    const offset = (r % 2) * cw * 0.5;
    for (let c = -1; c <= cols; c++) {
      const x = c * cw + offset + cw * 0.5;
      // ring shadow
      g.strokeStyle = '#20242b';
      g.lineWidth = cw * 0.28;
      g.beginPath();
      g.arc(x, y, cw * 0.36, 0, Math.PI * 2);
      g.stroke();
      // ring highlight
      g.strokeStyle = '#8b929e';
      g.lineWidth = cw * 0.16;
      g.beginPath();
      g.arc(x, y - cw * 0.03, cw * 0.36, Math.PI * 0.9, Math.PI * 2.1);
      g.stroke();
      // tiny specular dot
      g.fillStyle = '#c9ced8';
      g.beginPath();
      g.arc(x - cw * 0.22, y - cw * 0.22, cw * 0.06, 0, Math.PI * 2);
      g.fill();
    }
  }
  // subtle vertical shading bands (folded mail)
  for (let i = 0; i < 6; i++) {
    const x = (i / 6) * w;
    const grad = g.createLinearGradient(x, 0, x + w / 6, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0.10)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.05)');
    grad.addColorStop(1, 'rgba(0,0,0,0.10)');
    g.fillStyle = grad;
    g.fillRect(x, 0, w / 6, h);
  }
}

/* Leather: mottled brown hide with grain speckles and stitch lines. */
function drawLeather(g, w, h) {
  g.fillStyle = '#5d4128';
  g.fillRect(0, 0, w, h);
  // mottling
  for (let i = 0; i < 900; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const r = 1 + Math.random() * 5;
    const shade = 0.75 + Math.random() * 0.5;
    const rr = Math.floor(93 * shade);
    const gg = Math.floor(65 * shade);
    const bb = Math.floor(40 * shade);
    g.fillStyle = `rgba(${rr},${gg},${bb},0.5)`;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  // grain cracks
  g.strokeStyle = 'rgba(30,20,10,0.35)';
  g.lineWidth = 1;
  for (let i = 0; i < 60; i++) {
    g.beginPath();
    let x = Math.random() * w;
    let y = Math.random() * h;
    g.moveTo(x, y);
    for (let s = 0; s < 4; s++) {
      x += (Math.random() - 0.5) * 24;
      y += (Math.random() - 0.5) * 24;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  // horizontal stitch rows
  g.strokeStyle = 'rgba(210,180,120,0.55)';
  g.lineWidth = 2;
  g.setLineDash([6, 5]);
  for (let y = h * 0.25; y < h; y += h * 0.5) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  g.setLineDash([]);
}

/* Fur: soft directional strands. */
function drawFur(g, w, h) {
  g.fillStyle = '#7d6547';
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 1400; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    const len = 4 + Math.random() * 10;
    const shade = 0.6 + Math.random() * 0.7;
    const rr = Math.floor(125 * shade);
    const gg = Math.floor(101 * shade);
    const bb = Math.floor(71 * shade);
    g.strokeStyle = `rgba(${rr},${gg},${bb},0.6)`;
    g.lineWidth = 1 + Math.random();
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (Math.random() - 0.5) * 3, y + len);
    g.stroke();
  }
}

/* Cloth (cloak): woven dark blue with subtle weave pattern. */
function drawCloth(g, w, h) {
  g.fillStyle = '#1d2a4d';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(90,110,170,0.16)';
  g.lineWidth = 1;
  for (let x = 0; x < w; x += 4) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
  }
  for (let y = 0; y < h; y += 4) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  // faint wear highlights
  for (let i = 0; i < 200; i++) {
    g.fillStyle = 'rgba(140,160,220,0.05)';
    g.beginPath();
    g.arc(Math.random() * w, Math.random() * h, 2 + Math.random() * 6, 0, Math.PI * 2);
    g.fill();
  }
}

/* Elder Futhark rune band on transparent-ish dark background (for emissive maps). */
function drawRuneBand(g, w, h, color) {
  g.fillStyle = '#000000';
  g.fillRect(0, 0, w, h);
  const runes = ['ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ', 'ᚺ', 'ᾗ', 'ᚼ', 'ᚾ', 'ᛁ', 'ᛃ', 'ᛇ', 'ᛈ', 'ᛉ', 'ᛊ', 'ᛏ', 'ᛒ', 'ᛖ', 'ᛗ', 'ᛚ', 'ᛜ', 'ᛞ', 'ᛟ'];
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const n = 10;
  const step = w / n;
  g.font = `${Math.floor(h * 0.62)}px serif`;
  for (let i = 0; i < n; i++) {
    const x = step * (i + 0.5);
    const y = h * 0.5;
    // glow halo
    g.shadowColor = color;
    g.shadowBlur = h * 0.25;
    g.fillStyle = color;
    g.fillText(runes[(i * 7 + 3) % runes.length], x, y);
    g.shadowBlur = 0;
  }
  // border lines
  g.strokeStyle = color;
  g.lineWidth = 2;
  g.globalAlpha = 0.7;
  g.beginPath();
  g.moveTo(0, h * 0.08);
  g.lineTo(w, h * 0.08);
  g.moveTo(0, h * 0.92);
  g.lineTo(w, h * 0.92);
  g.stroke();
  g.globalAlpha = 1;
}

/* Knotwork engraving for the hammer head (dark lines on metal + glow map). */
function drawKnotwork(g, w, h, stroke, bg) {
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = stroke;
  g.lineWidth = 5;
  g.lineCap = 'round';
  // interlacing diagonal braid
  const loops = 6;
  for (let i = 0; i < loops; i++) {
    const x0 = (i / loops) * w;
    const x1 = ((i + 1) / loops) * w;
    g.beginPath();
    g.moveTo(x0, h * 0.2);
    g.bezierCurveTo(x0 + (x1 - x0) * 0.5, h * 0.9, x0 + (x1 - x0) * 0.5, h * 0.1, x1, h * 0.8);
    g.stroke();
    g.beginPath();
    g.moveTo(x0, h * 0.8);
    g.bezierCurveTo(x0 + (x1 - x0) * 0.5, h * 0.1, x0 + (x1 - x0) * 0.5, h * 0.9, x1, h * 0.2);
    g.stroke();
  }
  // corner rivet dots
  g.fillStyle = stroke;
  for (let i = 0; i <= loops; i++) {
    const x = (i / loops) * w;
    g.beginPath();
    g.arc(x, h * 0.08, 4, 0, Math.PI * 2);
    g.arc(x, h * 0.92, 4, 0, Math.PI * 2);
    g.fill();
  }
}

/* ---------------------------------------------------------------------------
 * Mesh helpers
 * -------------------------------------------------------------------------*/

function shadowed(mesh) {
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  return mesh;
}

function capsuleMesh(radius, length, material, capSegs = 6, radialSegs = 12) {
  const geo = new THREE.CapsuleGeometry(radius, length, capSegs, radialSegs);
  return shadowed(new THREE.Mesh(geo, material));
}

function sphereMesh(radius, material, wSegs = 14, hSegs = 10) {
  const geo = new THREE.SphereGeometry(radius, wSegs, hSegs);
  return shadowed(new THREE.Mesh(geo, material));
}

function boxMesh(w, h, d, material) {
  const geo = new THREE.BoxGeometry(w, h, d);
  return shadowed(new THREE.Mesh(geo, material));
}

function cylinderMesh(rTop, rBottom, h, material, segs = 12) {
  const geo = new THREE.CylinderGeometry(rTop, rBottom, h, segs);
  return shadowed(new THREE.Mesh(geo, material));
}

function torusMesh(radius, tube, material, segs = 16, tSegs = 10) {
  const geo = new THREE.TorusGeometry(radius, tube, tSegs, segs);
  return shadowed(new THREE.Mesh(geo, material));
}

function jointGroup(x = 0, y = 0, z = 0) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  return g;
}

/* ---------------------------------------------------------------------------
 * createThorModel()
 * Returns { group, parts, materials }.
 * -------------------------------------------------------------------------*/

export function createThorModel() {
  /* ---------------- textures & materials ---------------- */
  const chainmailTex = makeTexture(256, 256, drawChainmail, 3, 3);
  const leatherTex = makeTexture(256, 256, drawLeather, 1, 1);
  const furTex = makeTexture(128, 128, drawFur, 2, 2);
  const clothTex = makeTexture(128, 128, drawCloth, 2, 3);
  const buckleRuneTex = makeTexture(256, 128, (g, w, h) => drawRuneBand(g, w, h, '#8fd8ff'));

  const materials = {
    skin: new THREE.MeshStandardMaterial({ color: 0xd9a679, roughness: 0.75, metalness: 0.0 }),
    hair: new THREE.MeshStandardMaterial({ color: 0xb5441f, roughness: 0.85, metalness: 0.0 }),
    chainmail: new THREE.MeshStandardMaterial({
      map: chainmailTex, color: 0xb9bec9, roughness: 0.45, metalness: 0.7
    }),
    leather: new THREE.MeshStandardMaterial({
      map: leatherTex, color: 0xa8825c, roughness: 0.9, metalness: 0.0
    }),
    iron: new THREE.MeshStandardMaterial({ color: 0x565b64, roughness: 0.38, metalness: 0.85 }),
    cloth: new THREE.MeshStandardMaterial({ color: 0x33415f, roughness: 0.95, metalness: 0.0 }),
    cloak: new THREE.MeshStandardMaterial({
      map: clothTex, color: 0x9aa8d8, roughness: 0.95, metalness: 0.0, side: THREE.DoubleSide
    }),
    fur: new THREE.MeshStandardMaterial({ map: furTex, color: 0xcbb490, roughness: 1.0, metalness: 0.0 }),
    gold: new THREE.MeshStandardMaterial({ color: 0xd4a945, roughness: 0.3, metalness: 0.9 }),
    buckleGlow: new THREE.MeshStandardMaterial({
      color: 0xd4a945, roughness: 0.3, metalness: 0.8,
      emissive: 0x66ccff, emissiveIntensity: 1.2, emissiveMap: buckleRuneTex
    }),
    eyes: new THREE.MeshStandardMaterial({
      color: 0x9fd8ff, roughness: 0.2, metalness: 0.0,
      emissive: 0x4fa8ff, emissiveIntensity: 0.9
    })
  };

  const group = new THREE.Group();
  group.name = 'thor';

  /* ---------------- joint hierarchy ---------------- */
  // root -> hips -> torso -> chest -> (neck -> head), (shoulderL/R -> upperArm -> forearm -> hand)
  //                    hips -> thighL/R -> shinL/R -> footL/R
  const root = jointGroup(0, 0, 0);
  root.name = 'root';
  group.add(root);

  const hips = jointGroup(0, 1.06, 0);
  hips.name = 'hips';
  root.add(hips);

  const torso = jointGroup(0, 0.10, 0);
  torso.name = 'torso';
  hips.add(torso);

  const chest = jointGroup(0, 0.34, 0);
  chest.name = 'chest';
  torso.add(chest);

  const neck = jointGroup(0, 0.28, 0.01);
  neck.name = 'neck';
  chest.add(neck);

  const head = jointGroup(0, 0.10, 0);
  head.name = 'head';
  neck.add(head);

  /* ---------------- pelvis & torso ---------------- */
  // pelvis mass
  const pelvis = capsuleMesh(0.185, 0.10, materials.leather);
  pelvis.scale.set(1.15, 1, 0.85);
  pelvis.position.y = 0.02;
  hips.add(pelvis);

  // abdomen (leather-wrapped core)
  const abdomen = capsuleMesh(0.175, 0.16, materials.leather);
  abdomen.scale.set(1.1, 1, 0.8);
  abdomen.position.y = 0.14;
  torso.add(abdomen);

  // chest: broad muscular barrel
  const chestMesh = capsuleMesh(0.21, 0.20, materials.skin);
  chestMesh.scale.set(1.28, 1, 0.82);
  chestMesh.position.y = 0.10;
  chest.add(chestMesh);

  // chainmail tunic over torso down to mid-thigh (attached to torso so it follows lean)
  const tunic = cylinderMesh(0.245, 0.28, 0.52, materials.chainmail, 14);
  tunic.scale.set(1.12, 1, 0.85);
  tunic.position.y = 0.02;
  torso.add(tunic);

  // pectoral definition under the mail
  const pecL = sphereMesh(0.085, materials.skin);
  pecL.position.set(0.10, 0.14, 0.155);
  pecL.scale.set(1.15, 0.8, 0.6);
  chest.add(pecL);
  const pecR = pecL.clone();
  pecR.position.x = -0.10;
  chest.add(pecR);

  // leather skirt flaps around the hips (6 plates)
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const flap = boxMesh(0.16, 0.26, 0.03, materials.leather);
    flap.position.set(Math.sin(a) * 0.24, -0.16, Math.cos(a) * 0.20);
    flap.rotation.y = a;
    flap.rotation.x = 0.12;
    hips.add(flap);
  }

  /* ---------------- Megingjörð belt ---------------- */
  const belt = jointGroup(0, 0.02, 0);
  belt.name = 'belt';
  hips.add(belt);

  const beltBand = cylinderMesh(0.245, 0.245, 0.14, materials.leather, 16);
  beltBand.scale.set(1.12, 1, 0.88);
  belt.add(beltBand);

  // gold trim edges
  const trimTop = torusMesh(0.245, 0.016, materials.gold, 20, 8);
  trimTop.rotation.x = Math.PI / 2;
  trimTop.scale.set(1.12, 0.88, 1);
  trimTop.position.y = 0.07;
  belt.add(trimTop);
  const trimBottom = trimTop.clone();
  trimBottom.position.y = -0.07;
  belt.add(trimBottom);

  // big glowing knotwork buckle
  const buckle = jointGroup(0, 0, 0.225);
  buckle.name = 'buckle';
  belt.add(buckle);
  const bucklePlate = boxMesh(0.16, 0.12, 0.035, materials.gold);
  buckle.add(bucklePlate);
  const buckleKnot = torusMesh(0.045, 0.014, materials.buckleGlow, 14, 8);
  buckleKnot.position.z = 0.022;
  buckle.add(buckleKnot);
  const buckleGemL = sphereMesh(0.018, materials.buckleGlow, 8, 6);
  buckleGemL.position.set(-0.06, 0, 0.02);
  buckle.add(buckleGemL);
  const buckleGemR = buckleGemL.clone();
  buckleGemR.position.x = 0.06;
  buckle.add(buckleGemR);

  /* ---------------- neck & head ---------------- */
  const neckMesh = cylinderMesh(0.062, 0.075, 0.12, materials.skin, 10);
  neckMesh.position.y = 0.05;
  neck.add(neckMesh);

  // skull
  const skull = sphereMesh(0.125, materials.skin, 16, 12);
  skull.scale.set(0.92, 1.05, 0.98);
  skull.position.y = 0.10;
  head.add(skull);

  // brow ridge
  const brow = boxMesh(0.17, 0.035, 0.06, materials.skin);
  brow.position.set(0, 0.135, 0.095);
  brow.rotation.x = -0.15;
  head.add(brow);

  // nose
  const nose = boxMesh(0.032, 0.055, 0.045, materials.skin);
  nose.position.set(0, 0.095, 0.115);
  nose.rotation.x = 0.25;
  head.add(nose);

  // cheeks
  const cheekL = sphereMesh(0.035, materials.skin, 8, 6);
  cheekL.position.set(0.06, 0.075, 0.085);
  head.add(cheekL);
  const cheekR = cheekL.clone();
  cheekR.position.x = -0.06;
  head.add(cheekR);

  // eyes (faint blue glow)
  const eyeL = sphereMesh(0.017, materials.eyes, 8, 6);
  eyeL.position.set(0.048, 0.115, 0.102);
  head.add(eyeL);
  const eyeR = eyeL.clone();
  eyeR.position.x = -0.048;
  head.add(eyeR);

  // ears
  const earL = sphereMesh(0.028, materials.skin, 8, 6);
  earL.scale.set(0.5, 1, 0.8);
  earL.position.set(0.115, 0.10, 0.0);
  head.add(earL);
  const earR = earL.clone();
  earR.position.x = -0.115;
  head.add(earR);

  // jaw (separate pivot so it can clench / open on roars)
  const jaw = jointGroup(0, 0.045, 0.02);
  jaw.name = 'jaw';
  head.add(jaw);
  const jawMesh = boxMesh(0.11, 0.055, 0.09, materials.skin);
  jawMesh.position.set(0, -0.01, 0.035);
  jaw.add(jawMesh);

  // braided beard: stack of tapering segments hanging from the jaw/chin
  const beard = jointGroup(0, 0.02, 0.075);
  beard.name = 'beard';
  head.add(beard);
  const beardSegs = [
    { r: 0.075, len: 0.07, y: -0.03, z: 0.0 },
    { r: 0.062, len: 0.08, y: -0.11, z: 0.012 },
    { r: 0.048, len: 0.08, y: -0.19, z: 0.02 },
    { r: 0.032, len: 0.07, y: -0.26, z: 0.024 }
  ];
  for (const seg of beardSegs) {
    const m = capsuleMesh(seg.r, seg.len, materials.hair, 4, 10);
    m.position.set(0, seg.y, seg.z);
    m.scale.set(1.0, 1.0, 0.75);
    beard.add(m);
  }
  // beard braid ring (gold)
  const beardRing = torusMesh(0.036, 0.011, materials.gold, 12, 8);
  beardRing.rotation.x = Math.PI / 2;
  beardRing.position.set(0, -0.225, 0.022);
  beard.add(beardRing);
  // moustache
  const stache = capsuleMesh(0.028, 0.07, materials.hair, 4, 8);
  stache.rotation.z = Math.PI / 2;
  stache.position.set(0, 0.055, 0.10);
  beard.add(stache);

  // hair: cap over the skull + several long locks hanging behind
  const hair = jointGroup(0, 0.10, 0);
  hair.name = 'hair';
  head.add(hair);
  const hairCap = sphereMesh(0.132, materials.hair, 14, 10);
  hairCap.scale.set(0.95, 1.0, 0.98);
  hairCap.position.set(0, 0.015, -0.015);
  hair.add(hairCap);
  // locks: long tapered capsules behind the shoulders
  const lockData = [
    { x: 0.085, len: 0.42, tilt: 0.10, spread: 0.16 },
    { x: 0.045, len: 0.50, tilt: 0.06, spread: 0.10 },
    { x: 0.0, len: 0.54, tilt: 0.03, spread: 0.0 },
    { x: -0.045, len: 0.50, tilt: 0.06, spread: -0.10 },
    { x: -0.085, len: 0.42, tilt: 0.10, spread: -0.16 }
  ];
  const hairLocks = [];
  for (const ld of lockData) {
    const lock = capsuleMesh(0.026, ld.len, materials.hair, 4, 8);
    lock.position.set(ld.x, -0.18 - ld.len * 0.35, -0.10 - ld.spread * 0.15);
    lock.rotation.x = ld.tilt;
    lock.rotation.z = ld.spread * 0.5;
    hair.add(lock);
    hairLocks.push(lock);
  }
  hair.userData.locks = hairLocks;

  /* ---------------- shoulders, arms, hands ---------------- */
  function buildArm(side) {
    // side: +1 = left (+X), -1 = right (-X)
    const s = side > 0 ? 'L' : 'R';

    const shoulder = jointGroup(side * 0.26, 0.20, 0);
    shoulder.name = 'shoulder' + s;
    chest.add(shoulder);

    // deltoid
    const delt = sphereMesh(0.095, materials.skin, 12, 8);
    delt.scale.set(1.1, 1.0, 0.95);
    shoulder.add(delt);

    // fur shoulder trim (pauldron of fur over the deltoid)
    const furTrim = sphereMesh(0.105, materials.fur, 10, 8);
    furTrim.scale.set(1.15, 0.62, 1.05);
    furTrim.position.y = 0.045;
    shoulder.add(furTrim);

    // gold arm ring on the deltoid
    const armRing = torusMesh(0.098, 0.014, materials.gold, 14, 8);
    armRing.rotation.x = Math.PI / 2;
    armRing.position.y = -0.02;
    shoulder.add(armRing);

    const upperArm = jointGroup(0, -0.05, 0);
    upperArm.name = 'upperArm' + s;
    shoulder.add(upperArm);

    const upperMesh = capsuleMesh(0.062, 0.22, materials.skin, 5, 10);
    upperMesh.position.y = -0.15;
    upperArm.add(upperMesh);

    // bicep swell
    const bicep = sphereMesh(0.062, materials.skin, 10, 8);
    bicep.scale.set(1.0, 1.5, 1.0);
    bicep.position.set(0, -0.12, 0.012);
    upperArm.add(bicep);

    const forearm = jointGroup(0, -0.30, 0);
    forearm.name = 'forearm' + s;
    upperArm.add(forearm);

    const foreMesh = capsuleMesh(0.052, 0.20, materials.skin, 5, 10);
    foreMesh.position.y = -0.13;
    forearm.add(foreMesh);

    // Járngreipr iron gauntlet covering the forearm
    const gauntlet = cylinderMesh(0.062, 0.068, 0.16, materials.iron, 12);
    gauntlet.position.y = -0.16;
    forearm.add(gauntlet);
    const gauntletCuff = torusMesh(0.066, 0.014, materials.iron, 14, 8);
    gauntletCuff.rotation.x = Math.PI / 2;
    gauntletCuff.position.y = -0.085;
    forearm.add(gauntletCuff);
    // rivets on the gauntlet
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const rivet = sphereMesh(0.010, materials.gold, 6, 5);
      rivet.position.set(Math.cos(a) * 0.064, -0.16, Math.sin(a) * 0.064);
      forearm.add(rivet);
    }

    const hand = jointGroup(0, -0.28, 0);
    hand.name = 'hand' + s;
    forearm.add(hand);

    const handMesh = boxMesh(0.075, 0.10, 0.085, materials.leather);
    handMesh.position.y = -0.045;
    hand.add(handMesh);
    // iron knuckle plate
    const knuckles = boxMesh(0.08, 0.035, 0.09, materials.iron);
    knuckles.position.set(0, -0.075, 0.005);
    hand.add(knuckles);
    // thumb
    const thumb = capsuleMesh(0.018, 0.035, materials.leather, 3, 6);
    thumb.position.set(side * -0.045, -0.05, 0.03);
    thumb.rotation.z = side * -0.6;
    hand.add(thumb);

    return { shoulder, upperArm, forearm, hand };
  }

  const armL = buildArm(1);
  const armR = buildArm(-1);

  // hammer socket in the right hand; handle aligns with local +Y of the socket
  const handSocketR = jointGroup(0, -0.075, 0.02);
  handSocketR.name = 'handSocketR';
  armR.hand.add(handSocketR);
  // No local rotation: the hammer's handle (+Y) aligns with the socket's local Y.

  /* ---------------- legs ---------------- */
  function buildLeg(side) {
    const s = side > 0 ? 'L' : 'R';

    const thigh = jointGroup(side * 0.135, -0.06, 0);
    thigh.name = 'thigh' + s;
    hips.add(thigh);

    const thighMesh = capsuleMesh(0.085, 0.26, materials.leather, 5, 10);
    thighMesh.position.y = -0.20;
    thigh.add(thighMesh);

    const shin = jointGroup(0, -0.46, 0);
    shin.name = 'shin' + s;
    thigh.add(shin);

    const calfMesh = capsuleMesh(0.062, 0.24, materials.leather, 5, 10);
    calfMesh.position.y = -0.19;
    shin.add(calfMesh);
    // calf swell
    const calf = sphereMesh(0.058, materials.leather, 10, 8);
    calf.scale.set(1.0, 1.6, 1.0);
    calf.position.set(0, -0.13, -0.02);
    shin.add(calf);

    // cross-gartered straps
    for (let i = 0; i < 3; i++) {
      const strap = torusMesh(0.062, 0.008, materials.cloth, 12, 6);
      strap.rotation.x = Math.PI / 2;
      strap.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.5;
      strap.position.y = -0.10 - i * 0.09;
      shin.add(strap);
    }

    const foot = jointGroup(0, -0.42, 0);
    foot.name = 'foot' + s;
    shin.add(foot);

    // fur boot: shaft + foot
    const bootShaft = cylinderMesh(0.075, 0.085, 0.16, materials.fur, 10);
    bootShaft.position.y = 0.02;
    foot.add(bootShaft);
    const bootFoot = boxMesh(0.11, 0.075, 0.24, materials.fur);
    bootFoot.position.set(0, -0.055, 0.05);
    foot.add(bootFoot);
    const bootSole = boxMesh(0.115, 0.025, 0.25, materials.leather);
    bootSole.position.set(0, -0.095, 0.05);
    foot.add(bootSole);
    // folded fur cuff at the top of the boot
    const cuff = torusMesh(0.082, 0.022, materials.fur, 12, 8);
    cuff.rotation.x = Math.PI / 2;
    cuff.position.y = 0.10;
    foot.add(cuff);

    return { thigh, shin, foot };
  }

  const legL = buildLeg(1);
  const legR = buildLeg(-1);

  /* ---------------- cloak ---------------- */
  // Segmented plane hanging from the shoulders/upper chest, behind the body.
  const cloak = jointGroup(0, 0.24, -0.16);
  cloak.name = 'cloak';
  chest.add(cloak);

  const cloakGeo = new THREE.PlaneGeometry(0.62, 1.05, 8, 12);
  // shift so the top edge is at the pivot (hangs downward)
  cloakGeo.translate(0, -0.525, 0);
  const cloakMesh = shadowed(new THREE.Mesh(cloakGeo, materials.cloak));
  cloakMesh.rotation.y = Math.PI; // face outward (backwards)
  cloak.add(cloakMesh);
  // remember base vertex positions for flutter animation
  cloakMesh.userData.basePositions = Float32Array.from(cloakGeo.attributes.position.array);

  // fur collar clasp at the neck
  const collar = torusMesh(0.11, 0.035, materials.fur, 14, 8);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, 0.26, -0.06);
  chest.add(collar);
  const clasp = sphereMesh(0.03, materials.gold, 8, 6);
  clasp.position.set(0, 0.26, 0.06);
  chest.add(clasp);

  /* ---------------- assemble parts map ---------------- */
  const parts = {
    root, hips, torso, chest, neck, head, jaw, beard, hair, cloak,
    shoulderL: armL.shoulder, shoulderR: armR.shoulder,
    upperArmL: armL.upperArm, upperArmR: armR.upperArm,
    forearmL: armL.forearm, forearmR: armR.forearm,
    handL: armL.hand, handR: armR.hand,
    thighL: legL.thigh, thighR: legR.thigh,
    shinL: legL.shin, shinR: legR.shin,
    footL: legL.foot, footR: legR.foot,
    belt, buckle, handSocketR
  };

  return { group, parts, materials };
}

/* ---------------------------------------------------------------------------
 * createMjolnir()
 * Returns THREE.Group. Origin at the grip; handle along +Y (~0.45 long);
 * head ~0.45 x 0.28 x 0.28 at the top. userData.runeMaterial for charge glow.
 * -------------------------------------------------------------------------*/

export function createMjolnir() {
  const hammer = new THREE.Group();
  hammer.name = 'mjolnir';

  const ironTex = makeTexture(256, 128, (g, w, h) => drawKnotwork(g, w, h, '#2b2f36', '#6a7078'));
  const runeGlowTex = makeTexture(256, 128, (g, w, h) => drawKnotwork(g, w, h, '#9fdcff', '#000000'));
  const wrapTex = makeTexture(64, 64, drawLeather, 1, 3);

  const ironMat = new THREE.MeshStandardMaterial({
    map: ironTex,
    color: 0xb8bec8,
    roughness: 0.35,
    metalness: 0.85,
    emissive: 0x9fdcff,
    emissiveMap: runeGlowTex,
    emissiveIntensity: 0.35
  });
  const darkIronMat = new THREE.MeshStandardMaterial({ color: 0x4a4f58, roughness: 0.4, metalness: 0.85 });
  const wrapMat = new THREE.MeshStandardMaterial({ map: wrapTex, color: 0x8a6a48, roughness: 0.95 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xd4a945, roughness: 0.3, metalness: 0.9 });

  // handle: origin at grip (y = 0), extends from -0.12 to +0.45 along Y
  const handle = cylinderMesh(0.026, 0.030, 0.57, wrapMat, 10);
  handle.position.y = 0.165; // spans -0.12 .. 0.45
  hammer.add(handle);

  // leather wrap ridges on the grip section
  for (let i = 0; i < 5; i++) {
    const ridge = torusMesh(0.030, 0.006, wrapMat, 10, 6);
    ridge.rotation.x = Math.PI / 2;
    ridge.position.y = -0.08 + i * 0.045;
    hammer.add(ridge);
  }

  // pommel at the bottom
  const pommel = sphereMesh(0.042, darkIronMat, 10, 8);
  pommel.position.y = -0.135;
  hammer.add(pommel);
  const pommelRing = torusMesh(0.030, 0.008, goldMat, 10, 6);
  pommelRing.rotation.x = Math.PI / 2;
  pommelRing.position.y = -0.105;
  hammer.add(pommelRing);

  // leather wrist loop hanging off the pommel
  const loop = torusMesh(0.045, 0.008, wrapMat, 12, 6);
  loop.position.set(0, -0.185, 0);
  loop.rotation.y = Math.PI / 2;
  hammer.add(loop);

  // neck collar between handle and head
  const collarM = cylinderMesh(0.045, 0.038, 0.05, darkIronMat, 10);
  collarM.position.y = 0.44;
  hammer.add(collarM);

  // head: 0.45 (x) x 0.28 (y) x 0.28 (z) block at the top
  const headBlock = boxMesh(0.45, 0.28, 0.28, ironMat);
  headBlock.position.y = 0.60;
  hammer.add(headBlock);

  // beveled end caps (slightly larger plates on the striking faces)
  const capL = boxMesh(0.03, 0.24, 0.24, darkIronMat);
  capL.position.set(0.235, 0.60, 0);
  hammer.add(capL);
  const capR = capL.clone();
  capR.position.x = -0.235;
  hammer.add(capR);

  // top ridge band
  const topBand = boxMesh(0.46, 0.03, 0.10, darkIronMat);
  topBand.position.y = 0.745;
  hammer.add(topBand);

  // gold rune studs on the head sides
  for (const sx of [-0.14, 0.14]) {
    const stud = sphereMesh(0.02, goldMat, 8, 6);
    stud.position.set(sx, 0.60, 0.145);
    hammer.add(stud);
    const stud2 = stud.clone();
    stud2.position.z = -0.145;
    hammer.add(stud2);
  }

  hammer.userData.runeMaterial = ironMat;
  return hammer;
}

/* ---------------------------------------------------------------------------
 * ThorAnimator
 * Procedural animation for locomotion + every action in the spec.
 *   update(dt, s) with s = { speed, grounded, vy, action, actionT,
 *                           hammerHeld, flying, time }
 * Joint rotations are damped toward per-frame target poses so blends are
 * smooth. The cloak vertices flutter based on speed and time.
 * -------------------------------------------------------------------------*/

const JOINTS = [
  'hips', 'torso', 'chest', 'neck', 'head', 'jaw',
  'shoulderL', 'shoulderR', 'upperArmL', 'upperArmR',
  'forearmL', 'forearmR', 'handL', 'handR',
  'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR'
];

export class ThorAnimator {
  constructor(parts) {
    this.parts = parts;
    this.gaitPhase = 0;
    this.breathe = 0;
    this.cloakMesh = null;
    this.hairLocks = parts.hair.userData.locks || [];

    // find the cloak plane mesh (child of the cloak joint)
    parts.cloak.traverse((o) => {
      if (o.isMesh && o.userData.basePositions) this.cloakMesh = o;
    });

    // target euler angles per joint: { x, y, z }
    this.target = {};
    for (const j of JOINTS) this.target[j] = { x: 0, y: 0, z: 0 };

    // extra scalar channels
    this.t = {
      hipsY: 1.06,       // hips vertical offset target (bob / crouch)
      rootRotX: 0,       // dodge roll rotation
      rootY: 0,          // root vertical offset (leap poses)
      rootZ: 0,          // root lateral lean
      torsoLean: 0
    };

    this._lastAction = 'none';
    this._cloakTime = 0;
  }

  _set(name, x, y, z) {
    const t = this.target[name];
    t.x = x; t.y = y; t.z = z;
  }

  _resetTargets() {
    for (const j of JOINTS) {
      const t = this.target[j];
      t.x = 0; t.y = 0; t.z = 0;
    }
    this.t.hipsY = 1.06;
    this.t.rootRotX = 0;
    this.t.rootY = 0;
    this.t.rootZ = 0;
  }

  update(dt, s) {
    const p = this.parts;
    const speed = s.speed || 0;
    const time = s.time || 0;
    const action = s.action || 'none';
    const at = clamp01(s.actionT || 0);

    this._resetTargets();

    /* ---------------- locomotion base layer ---------------- */
    const moveAmt = Math.min(speed, 1.4);
    const gaitFreq = 3.2 + moveAmt * 4.2;
    this.gaitPhase += dt * gaitFreq * (moveAmt > 0.02 ? 1 : 0);
    const ph = this.gaitPhase;
    this.breathe += dt * 1.6;

    // idle breathing / arm sway vs run cycle blend
    const idle = Math.max(0, 1 - moveAmt * 2.2); // 1 when fully idle
    const run = clamp01(moveAmt);

    // leg swing amplitude grows with speed
    const legAmp = 0.18 + run * 0.75;
    const swingL = Math.sin(ph) * legAmp;
    const swingR = Math.sin(ph + Math.PI) * legAmp;

    // knee bend: bends most during the swing-through of each step
    const kneeL = Math.max(0, -Math.sin(ph - 0.6)) * (0.25 + run * 1.15);
    const kneeR = Math.max(0, -Math.sin(ph + Math.PI - 0.6)) * (0.25 + run * 1.15);

    // foot toe-off
    const footL = Math.max(0, Math.sin(ph + 1.8)) * (0.15 + run * 0.5);
    const footR = Math.max(0, Math.sin(ph + Math.PI + 1.8)) * (0.15 + run * 0.5);

    // arm counter-swing (reduced while an upper-body action plays)
    const upperAction = (action !== 'none' && action !== 'dodge' && action !== 'dead');
    const armSwingScale = upperAction ? 0.15 : (0.3 + run * 0.8);
    const armIdleSway = Math.sin(this.breathe) * 0.05 * idle;
    const armL = Math.sin(ph + Math.PI) * armSwingScale + armIdleSway;
    const armR = Math.sin(ph) * armSwingScale - armIdleSway;

    // vertical bob: two steps per cycle; idle: gentle breathing bob
    const bob = Math.abs(Math.sin(ph)) * (0.015 + run * 0.05) * (moveAmt > 0.02 ? 1 : 0)
      + Math.sin(this.breathe * 2) * 0.008 * idle;
    this.t.hipsY = 1.06 - bob - run * 0.03;

    // torso lean forward with speed + slight counter-twist
    const lean = run * 0.22 + moveAmt * 0.06;
    const twist = Math.sin(ph) * 0.06 * run;

    // apply locomotion base
    this._set('thighL', swingL, 0, 0);
    this._set('thighR', swingR, 0, 0);
    this._set('shinL', kneeL, 0, 0);
    this._set('shinR', kneeR, 0, 0);
    this._set('footL', footL, 0, 0);
    this._set('footR', footR, 0, 0);
    this._set('torso', lean, twist * 0.5, 0);
    this._set('chest', lean * 0.3, twist * 0.5, 0);
    this._set('upperArmL', armL, 0, 0.12 + run * 0.06);
    this._set('upperArmR', armR, 0, -0.12 - run * 0.06);
    this._set('forearmL', -0.25 - run * 0.35, 0, 0);
    this._set('forearmR', -0.25 - run * 0.35, 0, 0);
    this._set('neck', -lean * 0.5, -twist * 0.4, 0);
    this._set('head', -lean * 0.4, 0, 0);

    /* ---------------- airborne pose ---------------- */
    if (!s.grounded && action === 'none') {
      const rising = (s.vy || 0) > 0;
      const tuck = rising ? 1 : 0.55;
      this._set('thighL', -0.9 * tuck, 0, 0);
      this._set('thighR', -0.5 * tuck, 0, 0);
      this._set('shinL', 1.3 * tuck, 0, 0);
      this._set('shinR', 0.9 * tuck, 0, 0);
      this._set('footL', 0.3, 0, 0);
      this._set('footR', 0.3, 0, 0);
      this._set('upperArmL', rising ? -0.6 : -0.3, 0, 0.5);
      this._set('upperArmR', rising ? -0.6 : -0.3, 0, -0.5);
      this._set('forearmL', -0.5, 0, 0);
      this._set('forearmR', -0.5, 0, 0);
      this._set('torso', rising ? 0.12 : -0.05, 0, 0);
      this.t.hipsY = 1.06;
    }

    /* ---------------- actions ---------------- */
    switch (action) {
      case 'attack1': this._attack1(at, run); break;
      case 'attack2': this._attack2(at, run); break;
      case 'attack3': this._attack3(at, run); break;
      case 'throw': this._throw(at, run, s); break;
      case 'catch': this._catch(at); break;
      case 'slam': this._slam(at, run); break;
      case 'lightning': this._lightning(at); break;
      case 'ultimate': this._ultimate(at, time); break;
      case 'dodge': this._dodge(at); break;
      case 'hurt': this._hurt(at); break;
      case 'dead': this._dead(at); break;
      default: break;
    }

    /* ---------------- damp joints toward targets ---------------- */
    const stiff = this._stiffnessFor(action);
    for (const j of JOINTS) {
      const obj = p[j];
      const t = this.target[j];
      obj.rotation.x = dampNum(obj.rotation.x, t.x, stiff, dt);
      obj.rotation.y = dampNum(obj.rotation.y, t.y, stiff, dt);
      obj.rotation.z = dampNum(obj.rotation.z, t.z, stiff, dt);
    }

    // hips vertical + root transforms
    p.hips.position.y = dampNum(p.hips.position.y, this.t.hipsY, stiff * 1.2, dt);
    p.root.rotation.x = dampNum(p.root.rotation.x, this.t.rootRotX, 30, dt);
    p.root.position.y = dampNum(p.root.position.y, this.t.rootY, 18, dt);
    p.root.position.z = dampNum(p.root.position.z, this.t.rootZ, 18, dt);

    /* ---------------- secondary motion ---------------- */
    this._animateCloak(dt, speed, time, s);
    this._animateHair(dt, speed, time, s);
    this._animateJaw(time, action, at);

    this._lastAction = action;
  }

  _stiffnessFor(action) {
    // snappier damping during fast attacks, softer otherwise
    switch (action) {
      case 'attack1':
      case 'attack2':
      case 'attack3':
      case 'throw':
      case 'slam':
        return 22;
      case 'dodge':
        return 30;
      case 'hurt':
        return 20;
      case 'dead':
        return 8;
      default:
        return 14;
    }
  }

  /* -------- attack1: horizontal right-to-left hammer swing -------- */
  _attack1(t, run) {
    const p = this.parts;
    // windup (0..0.35): raise right arm back, twist torso right
    // swing (0.35..0.62): sweep fast to the left
    // recover (0.62..1): ease back
    let armX, armZ, torsoY, chestY, foreX;
    if (t < 0.35) {
      const k = easeInOutQuad(t / 0.35);
      armX = -0.4 * k;
      armZ = -0.9 * k;
      foreX = -1.4 * k;
      torsoY = 0.55 * k;
      chestY = 0.35 * k;
    } else if (t < 0.62) {
      const k = easeOutCubic((t - 0.35) / 0.27);
      armX = -0.4 + 0.1 * k;
      armZ = -0.9 + 2.0 * k;
      foreX = -1.4 + 1.15 * k;
      torsoY = 0.55 - 1.25 * k;
      chestY = 0.35 - 0.8 * k;
    } else {
      const k = easeInOutQuad((t - 0.62) / 0.38);
      armX = -0.3 * (1 - k);
      armZ = 1.1 * (1 - k) + 0.12 * k;
      foreX = -0.25 * (1 - k);
      torsoY = -0.7 * (1 - k);
      chestY = -0.45 * (1 - k);
    }
    this._set('upperArmR', armX, 0, armZ);
    this._set('forearmR', foreX, 0, 0);
    this._set('handR', 0, 0, 0.2);
    this._set('torso', 0.1 + run * 0.1, torsoY, 0);
    this._set('chest', 0.05, chestY, 0);
    this._set('neck', 0, -torsoY * 0.5, 0);
    this._set('head', 0, -torsoY * 0.5, 0);
    // left arm guards across the body
    this._set('upperArmL', -0.5, 0.6, 0.35);
    this._set('forearmL', -1.1, 0, 0);
    // brace the legs
    this._set('thighL', -0.35, 0.15, 0);
    this._set('thighR', 0.3, -0.15, 0);
    this._set('shinL', 0.5, 0, 0);
    this._set('shinR', 0.35, 0, 0);
    this.t.hipsY = 1.0;
  }

  /* -------- attack2: backhand left-to-right swing -------- */
  _attack2(t, run) {
    let armX, armZ, torsoY, chestY, foreX;
    if (t < 0.35) {
      const k = easeInOutQuad(t / 0.35);
      armX = -0.3 * k;
      armZ = 0.9 * k;
      foreX = -1.5 * k;
      torsoY = -0.5 * k;
      chestY = -0.3 * k;
    } else if (t < 0.62) {
      const k = easeOutCubic((t - 0.35) / 0.27);
      armX = -0.3 + 0.15 * k;
      armZ = 0.9 - 2.0 * k;
      foreX = -1.5 + 1.2 * k;
      torsoY = -0.5 + 1.15 * k;
      chestY = -0.3 + 0.7 * k;
    } else {
      const k = easeInOutQuad((t - 0.62) / 0.38);
      armX = -0.15 * (1 - k);
      armZ = -1.1 * (1 - k) - 0.12 * k;
      foreX = -0.3 * (1 - k);
      torsoY = 0.65 * (1 - k);
      chestY = 0.4 * (1 - k);
    }
    this._set('upperArmR', armX, 0, armZ);
    this._set('forearmR', foreX, 0, 0);
    this._set('handR', 0, 0, -0.2);
    this._set('torso', 0.1 + run * 0.1, torsoY, 0);
    this._set('chest', 0.05, chestY, 0);
    this._set('neck', 0, -torsoY * 0.5, 0);
    this._set('head', 0, -torsoY * 0.5, 0);
    this._set('upperArmL', -0.4, -0.5, -0.3);
    this._set('forearmL', -1.0, 0, 0);
    this._set('thighL', 0.3, -0.15, 0);
    this._set('thighR', -0.35, 0.15, 0);
    this._set('shinL', 0.35, 0, 0);
    this._set('shinR', 0.5, 0, 0);
    this.t.hipsY = 1.0;
  }

  /* -------- attack3: overhead two-handed smash (jump-ish) -------- */
  _attack3(t, run) {
    let armX, foreX, torsoX, hipsY;
    if (t < 0.4) {
      // raise both arms high, crouch slightly, chest back
      const k = easeInOutQuad(t / 0.4);
      armX = -2.6 * k;
      foreX = -0.8 * (1 - k) - 0.3 * k;
      torsoX = -0.35 * k;
      hipsY = 1.06 - 0.12 * k;
    } else if (t < 0.62) {
      // slam down
      const k = easeInCubic((t - 0.4) / 0.22);
      armX = -2.6 + 2.9 * k;
      foreX = -0.3 + 0.05 * k;
      torsoX = -0.35 + 0.85 * k;
      hipsY = 0.94 - 0.10 * k;
    } else {
      // recover from the crouch
      const k = easeOutBack((t - 0.62) / 0.38);
      armX = 0.3 * (1 - k) - 0.25 * k;
      foreX = -0.25 * k;
      torsoX = 0.5 * (1 - k);
      hipsY = 0.84 + 0.22 * k;
    }
    const both = clamp01(t < 0.62 ? 1 : 1 - (t - 0.62) / 0.2);
    this._set('upperArmR', armX, 0, -0.15);
    this._set('forearmR', foreX, 0, 0);
    // left hand supports the grip during the smash
    this._set('upperArmL', armX * 0.85 * both - 0.3 * (1 - both), 0.35 * both, 0.25 * both);
    this._set('forearmL', foreX * 0.9 * both - 0.6 * (1 - both), 0, 0);
    this._set('torso', torsoX, 0, 0);
    this._set('chest', torsoX * 0.4, 0, 0);
    this._set('neck', -torsoX * 0.6, 0, 0);
    this._set('head', -torsoX * 0.5, 0, 0);
    // legs: crouch then lunge
    const lunge = t > 0.4 && t < 0.75 ? 1 : 0;
    this._set('thighL', -0.5 - lunge * 0.3, 0, 0);
    this._set('thighR', -0.2 + lunge * 0.4, 0, 0);
    this._set('shinL', 0.9 + lunge * 0.2, 0, 0);
    this._set('shinR', 0.6 + lunge * 0.5, 0, 0);
    this._set('footL', 0.2, 0, 0);
    this._set('footR', -0.3, 0, 0);
    this.t.hipsY = hipsY;
  }

  /* -------- throw: wind-up and overhand throw (release at 0.5) -------- */
  _throw(t, run, s) {
    let armX, armZ, foreX, torsoY;
    if (t < 0.5) {
      // wind-up: arm draws back over the shoulder, torso coils right
      const k = easeInOutQuad(t / 0.5);
      armX = -2.4 * k;
      armZ = 0.35 * k;
      foreX = -1.6 * k;
      torsoY = 0.6 * k;
    } else {
      // release: arm whips forward, torso uncoils, follow-through
      const k = easeOutCubic((t - 0.5) / 0.3);
      const rec = clamp01((t - 0.8) / 0.2);
      armX = -2.4 + 3.4 * k - 0.6 * rec;
      armZ = 0.35 - 0.5 * k;
      foreX = -1.6 + 1.3 * k + 0.5 * rec;
      torsoY = 0.6 - 1.3 * k + 0.2 * rec;
    }
    this._set('upperArmR', armX, 0, armZ);
    this._set('forearmR', foreX, 0, 0);
    this._set('handR', 0.3, 0, 0);
    this._set('torso', 0.15 + run * 0.1, torsoY, 0);
    this._set('chest', 0.1, torsoY * 0.6, 0);
    this._set('neck', -0.1, -torsoY * 0.5, 0);
    this._set('head', -0.1, -torsoY * 0.5, 0);
    // left arm points at the target during wind-up
    this._set('upperArmL', -1.2 * (1 - t), -0.3, 0.4);
    this._set('forearmL', -0.4, 0, 0);
    // stride stance
    this._set('thighL', -0.45, 0, 0);
    this._set('thighR', 0.4, 0, 0);
    this._set('shinL', 0.55, 0, 0);
    this._set('shinR', 0.3, 0, 0);
    this.t.hipsY = 1.02;
  }

  /* -------- catch: arm extends to grab, then absorbs the impact -------- */
  _catch(t) {
    // 0..0.4: reach out in front; 0.4..1: pull to chest and absorb
    let armX, foreX, torsoX;
    if (t < 0.4) {
      const k = easeOutCubic(t / 0.4);
      armX = -1.5 * k;
      foreX = -0.3 * (1 - k);
      torsoX = -0.12 * k;
    } else {
      const k = easeInOutQuad((t - 0.4) / 0.6);
      armX = -1.5 + 1.1 * k;
      foreX = -0.9 * k;
      torsoX = -0.12 + 0.25 * k;
    }
    this._set('upperArmR', armX, 0, -0.2);
    this._set('forearmR', foreX, 0, 0);
    this._set('handR', -0.3, 0, 0);
    this._set('upperArmL', armX * 0.5, 0.3, 0.3);
    this._set('forearmL', foreX * 0.6 - 0.3, 0, 0);
    this._set('torso', torsoX, 0, 0);
    this._set('chest', torsoX * 0.5, 0, 0);
    this._set('neck', -torsoX * 0.7, 0, 0);
    this._set('head', -torsoX * 0.6, 0, 0);
    this._set('thighL', -0.25, 0, 0);
    this._set('thighR', 0.2, 0, 0);
    this._set('shinL', 0.4, 0, 0);
    this._set('shinR', 0.25, 0, 0);
    this.t.hipsY = 1.03;
  }

  /* -------- slam: leap pose then downward smash -------- */
  _slam(t, run) {
    let armX, foreX, torsoX, hipsY, rootY;
    if (t < 0.3) {
      // crouch charge
      const k = easeInOutQuad(t / 0.3);
      armX = 0.5 * k;
      foreX = -0.8 * k;
      torsoX = 0.4 * k;
      hipsY = 1.06 - 0.22 * k;
      rootY = 0;
    } else if (t < 0.55) {
      // leap: arms up, body extended
      const k = easeOutCubic((t - 0.3) / 0.25);
      armX = 0.5 - 3.0 * k;
      foreX = -0.8 + 0.5 * k;
      torsoX = 0.4 - 0.7 * k;
      hipsY = 0.84 + 0.28 * k;
      rootY = 0.25 * k;
    } else {
      // downward smash
      const k = easeInCubic(clamp01((t - 0.55) / 0.3));
      const rec = clamp01((t - 0.85) / 0.15);
      armX = -2.5 + 2.8 * k - 0.3 * rec;
      foreX = -0.3 + 0.1 * k;
      torsoX = -0.3 + 0.9 * k - 0.3 * rec;
      hipsY = 1.12 - 0.30 * k + 0.15 * rec;
      rootY = 0.25 * (1 - k);
    }
    this._set('upperArmR', armX, 0, -0.12);
    this._set('forearmR', foreX, 0, 0);
    this._set('upperArmL', armX * 0.8, 0.3, 0.25);
    this._set('forearmL', foreX * 0.85, 0, 0);
    this._set('torso', torsoX, 0, 0);
    this._set('chest', torsoX * 0.5, 0, 0);
    this._set('neck', -torsoX * 0.8, 0, 0);
    this._set('head', -torsoX * 0.7, 0, 0);
    const tuck = t > 0.3 && t < 0.6 ? 1 : 0;
    this._set('thighL', -0.3 - tuck * 0.8 + (t >= 0.6 ? 0.5 : 0), 0, 0);
    this._set('thighR', -0.1 - tuck * 0.6 + (t >= 0.6 ? 0.6 : 0), 0, 0);
    this._set('shinL', 0.4 + tuck * 0.9, 0, 0);
    this._set('shinR', 0.3 + tuck * 0.7, 0, 0);
    this._set('footL', 0.3, 0, 0);
    this._set('footR', 0.2, 0, 0);
    this.t.hipsY = hipsY;
    this.t.rootY = rootY;
  }

  /* -------- lightning: raise hammer to the sky, head up -------- */
  _lightning(t) {
    // 0..0.35 raise; hold with a charge shiver; ease down at the end
    const raise = t < 0.35 ? easeOutBack(t / 0.35) : (t > 0.85 ? 1 - easeInOutQuad((t - 0.85) / 0.15) : 1);
    const shiver = t > 0.35 && t < 0.85 ? Math.sin(t * 90) * 0.03 : 0;
    this._set('upperArmR', -2.9 * raise + shiver, 0, -0.25 * raise);
    this._set('forearmR', -0.15 * (1 - raise), 0, 0);
    this._set('handR', -0.4 * raise, 0, 0);
    // left arm opens outward in invocation
    this._set('upperArmL', -0.4 * raise, 0.9 * raise, 0.8 * raise);
    this._set('forearmL', -0.5 * raise, 0, 0);
    this._set('torso', -0.18 * raise, 0, 0);
    this._set('chest', -0.12 * raise, 0, 0);
    this._set('neck', -0.45 * raise, 0, 0);
    this._set('head', -0.5 * raise + shiver * 0.5, 0, 0);
    this._set('jaw', 0.25 * raise, 0, 0); // mouth open, calling the storm
    // grounded wide stance
    this._set('thighL', -0.15, 0.25, 0);
    this._set('thighR', -0.15, -0.25, 0);
    this._set('shinL', 0.25, 0, 0);
    this._set('shinR', 0.25, 0, 0);
    this.t.hipsY = 1.04;
  }

  /* -------- ultimate: rise with both arms out, then hammer up -------- */
  _ultimate(t, time) {
    const out = t < 0.3 ? easeOutCubic(t / 0.3) : 1;
    const up = t > 0.55 ? easeOutBack((t - 0.55) / 0.3) : 0;
    const hover = Math.sin(time * 3) * 0.05;
    // arms spread wide like wings
    this._set('upperArmL', -0.3 * up, 1.35 * out - 0.4 * up, 1.25 * out + 0.15 * up);
    this._set('upperArmR', -2.9 * up - 0.2 * out, -0.2 * out, -0.35 * out);
    this._set('forearmL', -0.2, 0, 0);
    this._set('forearmR', -0.2 * (1 - up), 0, 0);
    this._set('handL', 0, 0, 0.4);
    this._set('handR', -0.5 * up, 0, 0);
    this._set('torso', -0.15 * up - 0.05 * out, 0, 0);
    this._set('chest', -0.1 * up, 0, 0);
    this._set('neck', -0.4 * up, 0, 0);
    this._set('head', -0.45 * up, 0, 0);
    this._set('jaw', 0.2 * up, 0, 0);
    // legs trail downward, relaxed, slight bend as if floating
    const legSway = Math.sin(time * 2.2) * 0.08;
    this._set('thighL', 0.25 + legSway, 0, 0.1);
    this._set('thighR', 0.15 - legSway, 0, -0.1);
    this._set('shinL', 0.45 + legSway, 0, 0);
    this._set('shinR', 0.35 - legSway, 0, 0);
    this._set('footL', 0.5, 0, 0);
    this._set('footR', 0.4, 0, 0);
    this.t.hipsY = 1.10 + hover;
  }

  /* -------- dodge: forward roll — root rotates a full turn around X -------- */
  _dodge(t) {
    // full rotation over the action; ball pose in the middle
    this.t.rootRotX = easeInOutQuad(t) * Math.PI * 2;
    const ball = Math.sin(clamp01(t) * Math.PI); // 0 -> 1 -> 0
    this._set('torso', 1.1 * ball, 0, 0);
    this._set('chest', 0.5 * ball, 0, 0);
    this._set('neck', 0.5 * ball, 0, 0);
    this._set('head', 0.6 * ball, 0, 0);
    this._set('thighL', -1.6 * ball, 0, 0);
    this._set('thighR', -1.6 * ball, 0, 0);
    this._set('shinL', 1.9 * ball, 0, 0);
    this._set('shinR', 1.9 * ball, 0, 0);
    this._set('footL', 0.5 * ball, 0, 0);
    this._set('footR', 0.5 * ball, 0, 0);
    this._set('upperArmL', -1.4 * ball, 0, 0.3);
    this._set('upperArmR', -1.4 * ball, 0, -0.3);
    this._set('forearmL', -1.4 * ball, 0, 0);
    this._set('forearmR', -1.4 * ball, 0, 0);
    this.t.hipsY = 1.06 - 0.35 * ball;
  }

  /* -------- hurt: flinch back -------- */
  _hurt(t) {
    // snap back fast, recover slow
    const k = t < 0.25 ? easeOutCubic(t / 0.25) : 1 - easeInOutQuad((t - 0.25) / 0.75);
    this._set('torso', -0.45 * k, 0.1 * k, 0);
    this._set('chest', -0.3 * k, 0, 0);
    this._set('neck', -0.35 * k, 0, 0);
    this._set('head', -0.5 * k, 0.15 * k, 0);
    this._set('jaw', 0.4 * k, 0, 0);
    this._set('upperArmL', -0.5 * k, 0.4 * k, 0.5 * k);
    this._set('upperArmR', -0.5 * k, -0.4 * k, -0.5 * k);
    this._set('forearmL', -0.9 * k, 0, 0);
    this._set('forearmR', -0.9 * k, 0, 0);
    this._set('thighL', -0.2 * k, 0, 0);
    this._set('thighR', 0.15 * k, 0, 0);
    this._set('shinL', 0.35 * k, 0, 0);
    this._set('shinR', 0.2 * k, 0, 0);
    this.t.hipsY = 1.06 - 0.06 * k;
    this.t.rootZ = -0.12 * k; // pushed backwards
  }

  /* -------- dead: fall to knees, then topple onto the back -------- */
  _dead(t) {
    const kneel = clamp01(t / 0.4);          // 0..1 over first 40%
    const topple = clamp01((t - 0.45) / 0.4); // then fall backwards
    const ke = easeInCubic(kneel);
    const tp = easeInCubic(topple);

    // sink to the knees
    this.t.hipsY = 1.06 - 0.45 * ke + 0.1 * tp;
    this._set('thighL', -1.85 * ke - 0.2 * tp, 0, 0.08);
    this._set('thighR', -1.85 * ke - 0.2 * tp, 0, -0.08);
    this._set('shinL', 2.1 * ke - 0.3 * tp, 0, 0);
    this._set('shinR', 2.1 * ke - 0.3 * tp, 0, 0);
    this._set('footL', -0.5 * ke + 0.4 * tp, 0, 0);
    this._set('footR', -0.5 * ke + 0.4 * tp, 0, 0);

    // slump forward, then arch backwards onto the ground
    this._set('torso', 0.55 * ke - 0.9 * tp, 0, 0);
    this._set('chest', 0.3 * ke - 0.35 * tp, 0, 0);
    this._set('neck', 0.35 * ke - 0.5 * tp, 0, 0);
    this._set('head', 0.45 * ke - 0.55 * tp, 0, 0.1 * tp);
    this._set('jaw', 0.3 + 0.2 * tp, 0, 0);

    // arms drop: first limp forward, then flung out behind
    this._set('upperArmL', -0.3 * ke - 0.6 * tp, 0, 0.3 + 0.7 * tp);
    this._set('upperArmR', -0.3 * ke - 0.6 * tp, 0, -0.3 - 0.7 * tp);
    this._set('forearmL', -0.4 * ke + 0.2 * tp, 0, 0);
    this._set('forearmR', -0.4 * ke + 0.2 * tp, 0, 0);
    this._set('handL', 0.2, 0, 0);
    this._set('handR', 0.2, 0, 0);

    // lie the root down: rotate around X backwards and drop
    this.t.rootRotX = -Math.PI / 2 * tp;
    this.t.rootY = -0.55 * tp;
    this.t.rootZ = -0.35 * tp;
  }

  /* ---------------- cloak flutter ---------------- */
  _animateCloak(dt, speed, time, s) {
    const mesh = this.cloakMesh;
    if (!mesh) return;
    const base = mesh.userData.basePositions;
    const pos = mesh.geometry.attributes.position;
    const arr = pos.array;
    this._cloakTime += dt * (1.5 + speed * 2.5);
    const ct = this._cloakTime;

    // flutter amplitude grows with speed; also billow when airborne / actions
    const action = s.action || 'none';
    let amp = 0.02 + Math.min(speed, 1.4) * 0.09;
    if (!s.grounded) amp += 0.06;
    if (action === 'ultimate' || action === 'lightning') amp += 0.05;
    if (action === 'dodge') amp += 0.04;

    for (let i = 0; i < arr.length; i += 3) {
      const bx = base[i];
      const by = base[i + 1];
      const bz = base[i + 2];
      // v: 0 at the top (attached), 1 at the free bottom edge
      const v = clamp01(-by / 1.05);
      const sway = Math.sin(ct * 2.0 + by * 4.0 + bx * 3.0) * amp * v;
      const flap = Math.sin(ct * 3.1 + bx * 6.0) * amp * 0.6 * v * v;
      arr[i] = bx + sway * 0.4;
      arr[i + 1] = by + Math.abs(sway) * 0.15 * v;
      arr[i + 2] = bz - flap - v * v * (0.10 + speed * 0.22); // billow backwards
    }
    pos.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }

  /* ---------------- hair & beard secondary motion ---------------- */
  _animateHair(dt, speed, time, s) {
    const t = time;
    const amp = 0.03 + Math.min(speed, 1.4) * 0.06;
    const locks = this.hairLocks;
    for (let i = 0; i < locks.length; i++) {
      const lock = locks[i];
      const phase = t * 2.4 + i * 1.3;
      lock.rotation.x = 0.06 + Math.sin(phase) * amp;
      lock.rotation.z = Math.sin(phase * 0.7 + i) * amp * 0.5;
    }
    // beard sways gently with the head
    const beard = this.parts.beard;
    beard.rotation.x = Math.sin(t * 1.8) * 0.03 + Math.min(speed, 1.4) * 0.05;
  }

  /* ---------------- jaw: idle clench / action roar ---------------- */
  _animateJaw(time, action, at) {
    const jaw = this.parts.jaw;
    let open = 0;
    if (action === 'lightning' || action === 'ultimate') {
      open = 0.28 + Math.sin(time * 10) * 0.04;
    } else if (action === 'hurt') {
      open = 0.35 * (1 - at);
    } else if (action === 'dead') {
      open = 0.3;
    } else if (action === 'attack3' || action === 'slam') {
      open = at > 0.35 && at < 0.75 ? 0.22 : 0;
    }
    jaw.rotation.x = dampNum(jaw.rotation.x, open, 12, 1 / 60);
  }
}