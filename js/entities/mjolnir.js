import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { Q } from '../core/quality.js';

/* ============================================================================
 * THUNDERBORN — js/entities/mjolnir.js  (worker W5)
 * High-detail Mjölnir: forged-steel head with flared striking faces, raised
 * central band, engraved knotwork + Elder Futhark runes (bump + emissive),
 * short leather-wrapped handle with helical strap, iron collar, faceted
 * pommel and a flattened leather wrist loop.
 *
 * Public API (SPEC2):
 *   export async function loadMjolnirAssets()  // PBR maps; never throws
 *   export function createMjolnir()            // THREE.Group, origin at grip
 *                                               // center, handle along +Y,
 *                                               // total length ~0.62, head on
 *                                               // top, userData.runeMaterial
 *
 * Layout (local Y, meters):
 *   pommel cap  y -0.185 .. -0.150   (sphere r 0.035)
 *   pommel body y -0.150 .. -0.100   (8-sided faceted cylinder)
 *   handle      y -0.100 .. +0.220   (r 0.024 -> 0.021, leather)
 *   strap wrap  y -0.085 .. +0.205   (helix tube r 0.006, radius 0.026)
 *   collar      y +0.220 .. +0.270   (forged iron, joins handle to head)
 *   head core   y +0.270 .. +0.470   (0.36 x 0.20 x 0.20 rounded box)
 *   faces       y +0.2525 .. +0.4875 (0.025 thick, 0.215 x 0.215, both ends)
 *   band        y +0.260 .. +0.480   (0.12 wide around the middle)
 *   wrist loop  hangs from the pommel cap (flattened torus)
 *
 * Draw calls: 4 meshes (head+band+faces merged, handle, iron, leather).
 * All parts overlap or touch exactly — no gaps, no z-fighting.
 * ==========================================================================*/

/* ---------------------------------------------------------------------------
 * Asset cache (loaded once by loadMjolnirAssets; optional — never throws).
 * -------------------------------------------------------------------------*/
const ASSETS = {
  metal: null,   // { diff, nor, rough, metal }
  leather: null, // { diff, nor, rough }
  loaded: false
};

function loadTexture(url, srgb) {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(
      url,
      (tex) => {
        tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = 8;
        resolve(tex);
      },
      undefined,
      reject
    );
  });
}

/**
 * Load the Mjölnir PBR maps (metal_plate_02 + brown_leather).
 * Optional: any failure just leaves that map null (procedural fallbacks are
 * used). Never throws. Safe to call multiple times.
 */
export async function loadMjolnirAssets() {
  if (ASSETS.loaded) return;
  ASSETS.loaded = true;

  const metal = { diff: null, nor: null, rough: null, metal: null };
  const leather = { diff: null, nor: null, rough: null };

  const jobs = [
    loadTexture('assets/tex/metal_plate_02/diff.jpg', true).then((t) => { metal.diff = t; }).catch(() => {}),
    loadTexture('assets/tex/metal_plate_02/nor.jpg', false).then((t) => { metal.nor = t; }).catch(() => {}),
    loadTexture('assets/tex/metal_plate_02/rough.jpg', false).then((t) => { metal.rough = t; }).catch(() => {}),
    loadTexture('assets/tex/metal_plate_02/metal.jpg', false).then((t) => { metal.metal = t; }).catch(() => {}),
    loadTexture('assets/tex/brown_leather/diff.jpg', true).then((t) => { leather.diff = t; }).catch(() => {}),
    loadTexture('assets/tex/brown_leather/nor.jpg', false).then((t) => { leather.nor = t; }).catch(() => {}),
    loadTexture('assets/tex/brown_leather/rough.jpg', false).then((t) => { leather.rough = t; }).catch(() => {})
  ];
  await Promise.allSettled(jobs);

  ASSETS.metal = metal;
  ASSETS.leather = leather;
}

/* ---------------------------------------------------------------------------
 * Procedural fallback textures (used only when the PBR maps are missing).
 * -------------------------------------------------------------------------*/

function makeCanvasTexture(size, drawFn) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d');
  drawFn(g, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function fallbackMetalDiff() {
  return makeCanvasTexture(256, (g, w, h) => {
    g.fillStyle = '#7d838c';
    g.fillRect(0, 0, w, h);
    // hammered-steel mottling
    for (let i = 0; i < 700; i++) {
      const x = Math.random() * w;
      const y = Math.random() * h;
      const r = 2 + Math.random() * 9;
      const shade = 0.8 + Math.random() * 0.4;
      const c = Math.floor(125 * shade);
      g.fillStyle = `rgba(${c},${c + 4},${c + 9},0.35)`;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
    // faint scratches
    g.strokeStyle = 'rgba(40,44,50,0.3)';
    g.lineWidth = 1;
    for (let i = 0; i < 40; i++) {
      g.beginPath();
      let x = Math.random() * w;
      let y = Math.random() * h;
      g.moveTo(x, y);
      for (let s = 0; s < 3; s++) {
        x += (Math.random() - 0.5) * 40;
        y += (Math.random() - 0.5) * 40;
        g.lineTo(x, y);
      }
      g.stroke();
    }
  });
}

function fallbackLeatherDiff() {
  return makeCanvasTexture(128, (g, w, h) => {
    g.fillStyle = '#5d4128';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 500; i++) {
      const x = Math.random() * w;
      const y = Math.random() * h;
      const r = 1 + Math.random() * 4;
      const shade = 0.75 + Math.random() * 0.5;
      const rr = Math.floor(93 * shade);
      const gg = Math.floor(65 * shade);
      const bb = Math.floor(40 * shade);
      g.fillStyle = `rgba(${rr},${gg},${bb},0.5)`;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
  });
}

/* ---------------------------------------------------------------------------
 * Engraving canvas: knotwork borders + Elder Futhark runes.
 * Drawn once, used as (a) bumpMap (recessed engraving) and (b) emissiveMap
 * (only the rune glyphs glow — the knotwork stays dark).
 *
 * Head UV layout (box-projected, repeat 1.5, see boxProjectUV):
 *   side faces (±Z): u = (x + 0.18) * 1.5 -> canvas x 0.27..0.81,
 *                    v = (y - 0.27) * 1.5 -> canvas y 0.30..0.60
 *   end faces (±X):  u = (z + 0.10) * 1.5 -> canvas x 0.15..0.45,
 *                    v = (y - 0.27) * 1.5 -> canvas y 0.30..0.60
 *   top/bottom:      u = (x + 0.18) * 1.5, v = (z + 0.10) * 1.5
 *                    -> canvas x 0.27..0.81, y 0.40..0.70
 * The central band (x -0.06..+0.06) maps to canvas x 0.45..0.63.
 * -------------------------------------------------------------------------*/

const RUNE_FONT = '"Segoe UI Historic","Noto Sans Runic",serif';

function drawEngraving() {
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');

  // --- bump map: mid-grey base, dark engraved lines -----------------------
  g.fillStyle = '#808080';
  g.fillRect(0, 0, W, H);

  // side-face regions (canvas coords)
  const sideX0 = 0.27 * W, sideX1 = 0.81 * W;
  const sideY0 = 0.30 * H, sideY1 = 0.60 * H;
  // end-face regions
  const endX0 = 0.15 * W, endX1 = 0.45 * W;
  const bandX0 = 0.45 * W, bandX1 = 0.63 * W;

  const groove = (fn, width) => {
    // dark groove + light bevel highlight for a carved look
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = '#2a2a2a';
    g.lineWidth = width;
    fn();
    g.strokeStyle = 'rgba(230,230,230,0.55)';
    g.lineWidth = Math.max(1, width * 0.4);
    g.save();
    g.translate(-1.5, -1.5);
    fn();
    g.restore();
  };

  // interlace knotwork border around each side face
  const knotBorder = (x0, y0, x1, y1) => {
    const inset = 10;
    const bx0 = x0 + inset, by0 = y0 + inset, bx1 = x1 - inset, by1 = y1 - inset;
    // frame lines
    groove(() => {
      g.beginPath();
      g.rect(bx0, by0, bx1 - bx0, by1 - by0);
      g.stroke();
    }, 5);
    // interlacing sine braid along top and bottom edges
    const braid = (yBase, amp, phase) => {
      groove(() => {
        g.beginPath();
        const steps = 48;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const x = bx0 + t * (bx1 - bx0);
          const y = yBase + Math.sin(t * Math.PI * 6 + phase) * amp;
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
      }, 4);
    };
    const midY = (by0 + by1) * 0.5;
    const amp = Math.min(14, (by1 - by0) * 0.32);
    braid(midY - amp * 0.6, amp * 0.5, 0);
    braid(midY + amp * 0.6, amp * 0.5, Math.PI);
    // corner rivet dots
    g.fillStyle = '#3a3a3a';
    for (const [cx, cy] of [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]]) {
      g.beginPath();
      g.arc(cx, cy, 6, 0, Math.PI * 2);
      g.fill();
    }
  };

  knotBorder(sideX0, sideY0, sideX1, sideY1);
  knotBorder(endX0, sideY0, bandX0, sideY1);
  knotBorder(bandX1, sideY0, sideX1, sideY1);

  // vertical divider grooves at the band edges on the side faces
  groove(() => {
    g.beginPath();
    g.moveTo(bandX0, sideY0 + 6);
    g.lineTo(bandX0, sideY1 - 6);
    g.moveTo(bandX1, sideY0 + 6);
    g.lineTo(bandX1, sideY1 - 6);
    g.stroke();
  }, 4);

  // --- rune glyphs: 'ÞÓR' on the side faces, 'ᛗᛃᛟᛚᚾᛁᚱ' on the band --------
  const drawRunes = (text, cx, cy, size, spacing) => {
    g.font = `${size}px ${RUNE_FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const total = (text.length - 1) * spacing;
    for (let i = 0; i < text.length; i++) {
      const x = cx - total * 0.5 + i * spacing;
      // engraved (bump): dark glyph with light bevel
      g.fillStyle = '#242424';
      g.fillText(text[i], x, cy);
      g.fillStyle = 'rgba(235,235,235,0.5)';
      g.fillText(text[i], x - 1.5, cy - 1.5);
    }
  };

  const sideMidY = (sideY0 + sideY1) * 0.5;
  // side faces: ÞÓR centered on each face region
  drawRunes('ÞÓR', (sideX0 + bandX0) * 0.5, sideMidY, 46, 52);
  drawRunes('ÞÓR', (bandX1 + sideX1) * 0.5, sideMidY, 46, 52);
  // central band: full name, vertical strip (rotated 90°)
  g.save();
  g.translate((bandX0 + bandX1) * 0.5, sideMidY);
  g.rotate(-Math.PI / 2);
  drawRunes('ᛗᛃᛟᛚᚾᛁᚱ', 0, 0, 34, 30);
  g.restore();

  // top/bottom faces: light hammered texture only (no engraving needed)
  for (let i = 0; i < 260; i++) {
    const x = 0.27 * W + Math.random() * (0.54 * W);
    const y = 0.40 * H + Math.random() * (0.30 * H);
    const r = 1 + Math.random() * 3;
    const shade = Math.random() < 0.5 ? 100 : 160;
    g.fillStyle = `rgba(${shade},${shade},${shade},0.25)`;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }

  // --- emissive map: black base, only the rune glyphs glow ----------------
  const eCanvas = document.createElement('canvas');
  eCanvas.width = W;
  eCanvas.height = H;
  const e = eCanvas.getContext('2d');
  e.fillStyle = '#000000';
  e.fillRect(0, 0, W, H);
  const drawGlowRunes = (text, cx, cy, size, spacing) => {
    e.font = `${size}px ${RUNE_FONT}`;
    e.textAlign = 'center';
    e.textBaseline = 'middle';
    const total = (text.length - 1) * spacing;
    for (let i = 0; i < text.length; i++) {
      const x = cx - total * 0.5 + i * spacing;
      e.shadowColor = '#9fdcff';
      e.shadowBlur = 10;
      e.fillStyle = '#bfe8ff';
      e.fillText(text[i], x, cy);
      e.shadowBlur = 0;
    }
  };
  drawGlowRunes('ÞÓR', (sideX0 + bandX0) * 0.5, sideMidY, 46, 52);
  drawGlowRunes('ÞÓR', (bandX1 + sideX1) * 0.5, sideMidY, 46, 52);
  e.save();
  e.translate((bandX0 + bandX1) * 0.5, sideMidY);
  e.rotate(-Math.PI / 2);
  drawGlowRunes('ᛗᛃᛟᛚᚾᛁᚱ', 0, 0, 34, 30);
  e.restore();

  const bumpTex = new THREE.CanvasTexture(canvas);
  bumpTex.wrapS = THREE.RepeatWrapping;
  bumpTex.wrapT = THREE.RepeatWrapping;
  bumpTex.anisotropy = 4;

  const emissiveTex = new THREE.CanvasTexture(eCanvas);
  emissiveTex.wrapS = THREE.RepeatWrapping;
  emissiveTex.wrapT = THREE.RepeatWrapping;
  emissiveTex.colorSpace = THREE.SRGBColorSpace;
  emissiveTex.anisotropy = 4;

  return { bumpTex, emissiveTex };
}

/* ---------------------------------------------------------------------------
 * Box-projected UVs so the metal texture is never stretched.
 * For every triangle, project onto the dominant-normal axis plane and scale
 * by `repeat` (meters -> UV units).
 * -------------------------------------------------------------------------*/
function boxProjectUV(geometry, repeat) {
  geometry.computeVertexNormals();
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const uv = new Float32Array((pos.count) * 2);
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    const nz = Math.abs(nor.getZ(i));
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    let u, v;
    if (nx >= ny && nx >= nz) { u = z; v = y; }        // ±X faces
    else if (ny >= nx && ny >= nz) { u = x; v = z; }   // ±Y faces
    else { u = x; v = y; }                             // ±Z faces
    uv[i * 2] = u * repeat;
    uv[i * 2 + 1] = v * repeat;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

/* ---------------------------------------------------------------------------
 * Geometry helpers (all geometries are pre-transformed so they can be merged)
 * -------------------------------------------------------------------------*/

function roundedBox(w, h, d, radius) {
  const seg = Q.tier === 'low' ? 2 : 3;
  return new RoundedBoxGeometry(w, h, d, seg, radius);
}

function translate(geo, x, y, z) {
  geo.translate(x, y, z);
  return geo;
}

/* ---------------------------------------------------------------------------
 * createMjolnir()
 * Returns THREE.Group. Origin at the grip center, handle along +Y, total
 * length ~0.62 (y -0.185 .. +0.4875), head on top. userData.runeMaterial is
 * the head material (emissiveMap-driven rune glow, intensity 0 at rest).
 * -------------------------------------------------------------------------*/
export function createMjolnir() {
  const hammer = new THREE.Group();
  hammer.name = 'mjolnir';

  const metal = ASSETS.metal || { diff: null, nor: null, rough: null, metal: null };
  const leather = ASSETS.leather || { diff: null, nor: null, rough: null };

  /* ---------------- head material (rune glow lives here) ----------------- */
  const { bumpTex, emissiveTex } = drawEngraving();
  bumpTex.repeat.set(1.5, 1.5);
  emissiveTex.repeat.set(1.5, 1.5);

  const headMat = new THREE.MeshStandardMaterial({
    map: metal.diff || fallbackMetalDiff(),
    color: 0xd0d4da, // tinted dark steel
    normalMap: metal.nor || null,
    normalScale: new THREE.Vector2(0.6, 0.6),
    roughnessMap: metal.rough || null,
    roughness: 0.42,
    metalnessMap: metal.metal || null,
    metalness: 0.85,
    bumpMap: bumpTex,
    bumpScale: 0.004,
    emissive: 0x66ccff,
    emissiveMap: emissiveTex,
    emissiveIntensity: 0, // driven by hammer.js / player.js
    envMapIntensity: 2.4
  });

  /* ---------------- head geometry: core + faces + band (merged) ---------- */
  const HEAD_Y = 0.37; // head center

  // core: 0.36 x 0.20 x 0.20 rounded box
  const core = translate(roundedBox(0.36, 0.20, 0.20, 0.012), 0, HEAD_Y, 0);
  boxProjectUV(core, 1.5);

  // flared striking faces: 0.025 thick, 0.215 x 0.215, protruding past core
  const faceL = translate(roundedBox(0.025, 0.215, 0.215, 0.008), 0.1875, HEAD_Y, 0);
  boxProjectUV(faceL, 1.5);
  const faceR = translate(roundedBox(0.025, 0.215, 0.215, 0.008), -0.1875, HEAD_Y, 0);
  boxProjectUV(faceR, 1.5);

  // raised central band: 0.12 wide around the middle of the head
  const band = translate(roundedBox(0.12, 0.22, 0.22, 0.01), 0, HEAD_Y, 0);
  boxProjectUV(band, 1.5);

  const headGeo = BufferGeometryUtils.mergeGeometries([core, faceL, faceR, band], false);
  core.dispose(); faceL.dispose(); faceR.dispose(); band.dispose();
  const headMesh = new THREE.Mesh(headGeo, headMat);
  headMesh.castShadow = true;
  hammer.add(headMesh);

  /* ---------------- handle (leather) -------------------------------------- */
  // tapered cylinder r 0.024 (bottom) -> 0.021 (top), y -0.100 .. +0.220
  const handleGeo = new THREE.CylinderGeometry(0.021, 0.024, 0.32, 14, 1);
  translate(handleGeo, 0, 0.06, 0);
  const handleMat = new THREE.MeshStandardMaterial({
    map: leather.diff || fallbackLeatherDiff(),
    color: 0x9a7a55,
    normalMap: leather.nor || null,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: leather.rough || null,
    roughness: 0.9,
    metalness: 0,
    envMapIntensity: 1.1
  });
  const handleMesh = new THREE.Mesh(handleGeo, handleMat);
  handleMesh.castShadow = true;
  hammer.add(handleMesh);

  /* ---------------- iron parts (collar + pommel, merged) ------------------ */
  // forged collar joining handle to head: 0.05 tall, overlaps both
  const collarGeo = new THREE.CylinderGeometry(0.034, 0.040, 0.05, 14, 1);
  translate(collarGeo, 0, 0.245, 0);
  // faceted pommel body: 8-sided cylinder, y -0.150 .. -0.100
  const pommelGeo = new THREE.CylinderGeometry(0.030, 0.036, 0.05, 8, 1);
  translate(pommelGeo, 0, -0.125, 0);
  const ironGeo = BufferGeometryUtils.mergeGeometries([collarGeo, pommelGeo], false);
  collarGeo.dispose(); pommelGeo.dispose();
  const ironMat = new THREE.MeshStandardMaterial({
    color: 0x8a909a,
    roughness: 0.42,
    metalness: 0.9,
    envMapIntensity: 2.0
  });
  const ironMesh = new THREE.Mesh(ironGeo, ironMat);
  ironMesh.castShadow = true;
  hammer.add(ironMesh);

  /* ---------------- leather parts (strap wrap + pommel cap + loop) -------- */
  // helical strap wrap: 6 turns, tube radius 0.006, helix radius 0.026 so the
  // tube overlaps the handle surface (handle r 0.021..0.024) everywhere.
  const turns = 6;
  const wrapY0 = -0.085;
  const wrapY1 = 0.205;
  class HelixCurve extends THREE.Curve {
    getPoint(t, target = new THREE.Vector3()) {
      const angle = t * turns * Math.PI * 2;
      const y = wrapY0 + t * (wrapY1 - wrapY0);
      return target.set(Math.cos(angle) * 0.026, y, Math.sin(angle) * 0.026);
    }
  }
  const wrapGeo = new THREE.TubeGeometry(new HelixCurve(), Q.tier === 'low' ? 96 : 160, 0.006, 8, false);

  // pommel cap: small sphere closing the bottom of the faceted pommel
  const capGeo = new THREE.SphereGeometry(0.035, 12, 8);
  translate(capGeo, 0, -0.15, 0);

  // wrist loop: flattened torus hanging from the pommel cap
  const loopGeo = new THREE.TorusGeometry(0.042, 0.008, 8, 20);
  loopGeo.scale(1, 1, 0.55); // flatten along the loop's local Z (thickness)
  // orient: loop plane in YZ (hangs down), top of the torus embedded in the cap
  const loopQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2, 0));
  const loopMat4 = new THREE.Matrix4().compose(
    new THREE.Vector3(0, -0.196, 0), loopQuat, new THREE.Vector3(1, 1, 1)
  );
  loopGeo.applyMatrix4(loopMat4);

  const strapMat = new THREE.MeshStandardMaterial({
    map: leather.diff || fallbackLeatherDiff(),
    color: 0x6e5233, // slightly darker than the handle wrap
    normalMap: leather.nor || null,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughnessMap: leather.rough || null,
    roughness: 0.92,
    metalness: 0,
    envMapIntensity: 0.5
  });
  const leatherGeo = BufferGeometryUtils.mergeGeometries([wrapGeo, capGeo, loopGeo], false);
  wrapGeo.dispose(); capGeo.dispose(); loopGeo.dispose();
  const leatherMesh = new THREE.Mesh(leatherGeo, strapMat);
  leatherMesh.castShadow = true;
  hammer.add(leatherMesh);

  /* ---------------- contract data ---------------------------------------- */
  hammer.userData.runeMaterial = headMat;
  hammer.userData.headLocalY = HEAD_Y; // head center in mesh space (for trails)
  return hammer;
}