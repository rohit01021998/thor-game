// ============================================================================
// THUNDERBORN — js/core/quality.js
// One-shot device/quality detection (SPEC2). Imported once at module load by
// main.js, hud.js and effects.js. URL override: ?quality=low|medium|high
// ============================================================================

// Unmasked WebGL renderer string ('' if unavailable).
function detectGpu() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' });
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
    const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
    return name;
  } catch (e) { return ''; }
}

function detectQuality() {
  const isTouch = ('ontouchstart' in window) ||
    (navigator.maxTouchPoints > 0 &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches);
  const isMobile = isTouch &&
    Math.min(screen.width, screen.height) < 900;

  // Tier selection: URL override wins; mobile defaults to low (medium only on
  // high-density, many-core devices); desktop defaults to high.
  let tier = null;
  const gpu = detectGpu();
  const gpuClass = /swiftshader|llvmpipe|software|basic render|raphael|mendocino|radeon\(tm\) graphics|vega [3-8]\b|uhd graphics|hd graphics/i.test(gpu) ? 'weak'
    : /intel|iris|apple m1\b/i.test(gpu) ? 'integrated' : 'discrete';
  try {
    const params = new URLSearchParams(location.search);
    const forced = params.get('quality');
    if (forced === 'low' || forced === 'medium' || forced === 'high') tier = forced;
  } catch (e) { /* location unavailable (e.g. odd embedding) — ignore */ }

  if (!tier) {
    if (isMobile) {
      const dpr = window.devicePixelRatio || 1;
      const cores = navigator.hardwareConcurrency || 4;
      tier = (dpr >= 3 && cores >= 8) ? 'medium' : 'low';
    } else {
      // Integrated / software GPUs can't run 'high' smoothly (e.g. Chrome on
      // Linux often picks the CPU's iGPU instead of the discrete card).
      tier = gpuClass === 'weak' ? 'low' : gpuClass === 'integrated' ? 'medium' : 'high';
    }
  }

  const dpr = window.devicePixelRatio || 1;

  const TABLE = {
    high: {
      pixelRatio: Math.min(dpr, 2),
      shadows: true, shadowMapSize: 2048,
      antialias: true,
      bloom: true, bloomStrength: 0.9, bloomHalfRes: false,
      grassCount: 6000, treeCount: 350, rockModelCount: 40, fernCount: 120,
      rainCount: 4000, maxPointLights: 6,
      hdrRes: '2k', terrainSegments: 256,
    },
    medium: {
      pixelRatio: Math.min(dpr, 1.5),
      shadows: true, shadowMapSize: 1024,
      antialias: true,
      bloom: true, bloomStrength: 0.8, bloomHalfRes: true,
      grassCount: 3000, treeCount: 220, rockModelCount: 24, fernCount: 60,
      rainCount: 2000, maxPointLights: 4,
      hdrRes: '1k', terrainSegments: 192,
    },
    low: {
      pixelRatio: Math.min(dpr, 1.0),
      shadows: true, shadowMapSize: 512,
      antialias: false,
      bloom: true, bloomStrength: 0.7, bloomHalfRes: true,
      grassCount: 1200, treeCount: 120, rockModelCount: 12, fernCount: 25,
      rainCount: 900, maxPointLights: 2,
      hdrRes: '1k', terrainSegments: 128,
    },
  };

  return Object.assign({ tier, isTouch, isMobile, gpu, gpuClass }, TABLE[tier]);
}

export const Q = detectQuality();