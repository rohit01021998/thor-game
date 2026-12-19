// ============================================================================
// THUNDERBORN: The Wrath of Thor — js/main.js
// Game orchestrator: renderer (quality-tiered + UnrealBloom composer), shared
// ctx, async asset loading sequence, main loop, game states, waves, scoring,
// time-scale (hitstop / slow-mo), screen buttons, menu camera, touch support.
// ============================================================================

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { Q } from './core/quality.js';
import { AudioSys } from './core/audio.js';
import { Input } from './core/input.js';
import { Effects } from './fx/effects.js';
import { World } from './world/world.js';
import { HUD } from './ui/hud.js';
import { Player } from './entities/player.js';
import { Hammer } from './entities/hammer.js';
import { EnemyManager } from './entities/enemies.js';
import { PickupManager } from './entities/pickups.js';
import { loadThorAssets } from './entities/thorMixamo.js';
import { loadMjolnirAssets } from './entities/mjolnir.js';
import { loadRigAssets } from './entities/rigFactory.js';
import { loadBossAssets, getBossHeartLight, Hrungnir } from './entities/boss.js';
import { Draugr, FrostWolf, FrostGiant } from './entities/enemies.js';
import { ShadowWraith, MuspelBrute, NidhoggWyrm } from './entities/enemies2.js';
import { TouchControls } from './ui/touch.js';

// ---------------------------------------------------------------------------
// Wave definitions (per SPEC: js/main.js — Waves)
// ---------------------------------------------------------------------------
const WAVES = [
  {
    title: 'The Dead Awaken',
    sting: 'waveStart',
    storm: 0.35,
    // Each entry: { type, count }
    composition: [
      { type: 'draugr', count: 6 },
    ],
  },
  {
    title: 'Wolves of Winter',
    sting: 'waveStart',
    storm: 0.50,
    composition: [
      { type: 'draugr', count: 5 },
      { type: 'wolf', count: 5 },
      { type: 'wraith', count: 2 },
    ],
  },
  {
    title: 'Jötnar March',
    sting: 'waveStart',
    storm: 0.65,
    composition: [
      { type: 'draugr', count: 6 },
      { type: 'wolf', count: 4 },
      { type: 'giant', count: 2 },
      { type: 'wyrm', count: 1 },
      { type: 'wraith', count: 2 },
    ],
  },
  {
    title: 'The Frost Host',
    sting: 'waveStart',
    storm: 0.80,
    composition: [
      { type: 'draugr', count: 8 },
      { type: 'wolf', count: 6 },
      { type: 'giant', count: 3 },
      { type: 'brute', count: 2 },
      { type: 'wyrm', count: 1 },
      { type: 'wraith', count: 3 },
    ],
  },
  {
    title: 'Hrungnir, the Stone-Hearted',
    sting: 'boss',
    storm: 1.0,
    composition: [
      { type: 'boss', count: 1 },
      { type: 'draugr', count: 4 },
    ],
  },
];

const MAX_ALIVE_AT_ONCE = 10;   // spawn batches: never more than this alive
const SPAWN_INTERVAL = 0.7;     // seconds between individual spawns in a batch
const INTERMISSION_TIME = 5.0;  // seconds between waves
const FIRST_WAVE_DELAY = 2.0;   // seconds after start/restart before wave 1

export class Game {
  /**
   * @param {object} ctx shared context object (created here, passed everywhere)
   */
  constructor(ctx) {
    this.ctx = ctx;

    // --- public game state (read by HUD & other modules) ---
    this.state = 'loading';   // 'loading' | 'menu' | 'playing' | 'paused' | 'gameover' | 'victory'
    this.wave = 0;
    this.score = 0;
    this.kills = 0;
    this.playTime = 0;        // total seconds spent in 'playing'

    // --- time scale (hitstop / boss slow-mo) ---
    this.timeScale = 1;
    this.timeScaleTimer = 0;

    // --- wave flow ---
    this.spawnQueue = [];       // array of enemy type strings still to spawn
    this.spawnTimer = 0;        // countdown to next spawn
    this.intermission = 0;      // > 0 while counting down to next wave
    this.startDelay = 0;        // > 0 while waiting to begin wave 1 after start/restart
    this.pendingVictory = 0;    // > 0 while waiting to show victory screen

    // --- misc ---
    this.autostart = typeof location !== 'undefined' &&
      location.search.includes('autostart');
    this.menuAngle = 0;
    this._loopErrorLogged = false;

    // --- Boss cinematic intro flag (SPEC3): while true the playing loop
    //     skips player input handling and the player camera (the boss
    //     drives ctx.camera directly). Set/cleared by Hrungnir in boss.js.
    this.cinematic = false;

    // Bound loop handle so we can (theoretically) cancel it.
    this._rafId = 0;
    this._lastTime = 0;
  }

  // ==========================================================================
  // Scoring
  // ==========================================================================

  /**
   * Add score, multiplied by the current hit-chain combo multiplier.
   * @param {number} n base points
   */
  addScore(n) {
    const player = this.ctx.player;
    const comboHits = player ? (player.comboHits || 0) : 0;
    const multiplier = 1 + Math.min(comboHits, 50) / 50;
    this.score += Math.round(n * multiplier);
  }

  // ==========================================================================
  // Time scale (hitstop / slow motion)
  // ==========================================================================

  /**
   * Set a temporary time scale (e.g. 0.05 for hitstop, 0.25 for boss death).
   * @param {number} s time scale
   * @param {number} duration real seconds before snapping back to 1
   */
  setTimeScale(s, duration) {
    this.timeScale = s;
    this.timeScaleTimer = duration;
  }

  // ==========================================================================
  // Death / victory hooks (called by Player / EnemyManager)
  // ==========================================================================

  onPlayerDeath() {
    if (this.state !== 'playing') return;
    this.state = 'gameover';
    if (document.exitPointerLock && this.ctx.input.locked) {
      document.exitPointerLock();
    }
    this.ctx.audio.play('thunder', { volume: 0.8 });
    this.ctx.hud.setFinalScore(this.score, {
      kills: this.kills,
      time: this.playTime,
      wave: this.wave,
    });
    this.ctx.hud.showScreen('gameover');
  }

  onBossDefeated() {
    if (this.state !== 'playing') return;
    // Dramatic slow-mo, then the victory screen a few seconds later.
    this.setTimeScale(0.25, 2.5);
    this.pendingVictory = 4.0;
    this.ctx.audio.playMusicSting('victory');
  }

  // ==========================================================================
  // State transitions
  // ==========================================================================

  _setState(state) {
    this.state = state;
    if (this.ctx.touch) this.ctx.touch.setVisible(state === 'playing');
  }

  showMenu() {
    this._setState('menu');
    this.ctx.hud.showScreen('menu');
  }

  startGame() {
    const ctx = this.ctx;
    this._setState('playing');
    ctx.hud.showScreen(null);
    ctx.hud.setBoss(null);

    // Reset run stats.
    this.score = 0;
    this.kills = 0;
    this.playTime = 0;
    this.wave = 0;
    this.spawnQueue.length = 0;
    this.spawnTimer = 0;
    this.intermission = 0;
    this.pendingVictory = 0;
    this.timeScale = 1;
    this.timeScaleTimer = 0;
    this.cinematic = false;

    // Reset entities.
    ctx.enemies.clearAll();
    ctx.pickups.clear();
    ctx.effects.clear();
    ctx.player.reset();
    ctx.hammer.reset();

    // Begin wave 1 shortly.
    this.startDelay = FIRST_WAVE_DELAY;
    ctx.hud.message('The storm gathers over the Runestone Circle...', 2.2, false);
  }

  pause() {
    if (this.state !== 'playing') return;
    this._setState('paused');
    this.ctx.hud.showScreen('pause');
  }

  resume() {
    if (this.state !== 'paused') return;
    this._setState('playing');
    this.ctx.hud.showScreen(null);
    if (!this.autostart && !Q.isTouch) this.ctx.input.requestLock();
  }

  togglePause() {
    if (this.state === 'playing') this.pause();
    else if (this.state === 'paused') this.resume();
  }

  // ==========================================================================
  // Waves
  // ==========================================================================

  startWave(n) {
    const ctx = this.ctx;
    this.wave = n;
    const def = WAVES[n - 1];
    if (!def) return;

    // Build the spawn queue (boss first so he rises dramatically).
    this.spawnQueue.length = 0;
    for (const group of def.composition) {
      for (let i = 0; i < group.count; i++) this.spawnQueue.push(group.type);
    }
    this.spawnTimer = 0.5;
    this.intermission = 0;

    ctx.hud.message(`Wave ${n} — ${def.title}`, 3, true);
    ctx.audio.playMusicSting(def.sting);
    ctx.world.setStorm(def.storm);
    if (def.sting === 'boss') {
      ctx.effects.flash('#ffd9a0', 0.5, 0.6);
      ctx.world.stormFlash();
    }
  }

  _spawnNextEnemy() {
    const ctx = this.ctx;
    const type = this.spawnQueue.shift();
    if (!type) return;

    // Pick a random spawn point with a little spread; avoid piling everyone
    // on the exact same spot.
    const points = ctx.world.spawnPoints;
    const base = points[(Math.random() * points.length) | 0];
    const pos = new THREE.Vector3(
      base.x + (Math.random() - 0.5) * 8,
      0,
      base.z + (Math.random() - 0.5) * 8
    );
    pos.y = ctx.world.getHeight(pos.x, pos.z);
    ctx.enemies.spawn(type, pos);
  }

  _updateWaves(dt) {
    const ctx = this.ctx;

    // Waiting to start the first wave (after start / restart).
    if (this.startDelay > 0) {
      this.startDelay -= dt;
      if (this.startDelay <= 0) {
        this.startDelay = 0;
        this.startWave(1);
      }
      return;
    }

    // Intermission between waves.
    if (this.intermission > 0) {
      this.intermission -= dt;
      const el = document.getElementById('enemies-text');
      if (el) {
        el.textContent = `Next wave in ${Math.max(1, Math.ceil(this.intermission))}...`;
      }
      if (this.intermission <= 0) {
        this.intermission = 0;
        if (this.wave < WAVES.length) this.startWave(this.wave + 1);
      }
      return;
    }

    // Spawning in batches: keep at most MAX_ALIVE_AT_ONCE foes on the field.
    if (this.spawnQueue.length > 0) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0 && ctx.enemies.aliveCount() < MAX_ALIVE_AT_ONCE) {
        this._spawnNextEnemy();
        this.spawnTimer = SPAWN_INTERVAL;
      }
      return;
    }

    // Wave cleared?
    if (ctx.enemies.aliveCount() === 0 && this.wave > 0 && this.wave < WAVES.length) {
      ctx.hud.message('Wave cleared!', 2.5, true);
      ctx.audio.play('pickup', { volume: 0.6, pitch: 0.8 });
      ctx.player.heal(30);
      this.intermission = INTERMISSION_TIME;
    }
  }

  // ==========================================================================
  // Per-frame update
  // ==========================================================================

  update(realDt) {
    const ctx = this.ctx;

    // Time scale timer runs on REAL time so hitstop durations are exact.
    if (this.timeScaleTimer > 0) {
      this.timeScaleTimer -= realDt;
      if (this.timeScaleTimer <= 0) {
        this.timeScaleTimer = 0;
        this.timeScale = 1;
      }
    }

    // Victory countdown (real time, after the boss slow-mo).
    if (this.pendingVictory > 0) {
      this.pendingVictory -= realDt;
      if (this.pendingVictory <= 0) {
        this.pendingVictory = 0;
        this._showVictory();
        return;
      }
    }

    // Esc toggles pause (works even while pointer-locked; the browser also
    // exits lock on Esc, which triggers pause via onLockChange).
    if (ctx.input.wasPressed('Escape')) {
      this.togglePause();
      ctx.input.endFrame();
      return;
    }

    if (this.state === 'playing') {
      // 0.1 cap: at 0.05 the whole game ran in slow motion below 20 fps.
      const dt = Math.min(realDt, 0.1) * this.timeScale;
      ctx.time += dt;
      this.playTime += dt;

      if (ctx.touch) ctx.touch.update(dt);
      // Boss cinematic intro (SPEC3): skip player input handling and the
      // player camera while the boss drives ctx.camera.
      if (!this.cinematic) ctx.player.update(dt);
      ctx.hammer.update(dt);
      ctx.enemies.update(dt);
      ctx.pickups.update(dt);
      ctx.world.update(dt);
      ctx.effects.update(dt);
      if (!this.cinematic) ctx.player.updateCamera(dt);
      ctx.hud.update(dt);

      this._updateWaves(dt);

      this._render();
      this._adaptResolution(realDt);
      ctx.input.endFrame();
    } else if (this.state === 'paused' || this.state === 'menu') {
      // World keeps breathing behind menus / pause screens.
      ctx.world.update(realDt);
      ctx.effects.update(realDt);
      ctx.hud.update(realDt);

      if (this.state === 'menu') this._updateMenuCamera(realDt);

      this._render();
      ctx.input.endFrame();
    } else {
      // gameover / victory / loading: still render the frozen scene.
      ctx.effects.update(realDt);
      ctx.hud.update(realDt);
      this._render();
      ctx.input.endFrame();
    }
  }

  // Render through the bloom composer when available, else plain renderer.
  _render() {
    const ctx = this.ctx;
    if (ctx.composer) ctx.composer.render();
    else ctx.renderer.render(ctx.scene, ctx.camera);
  }

  _updateMenuCamera(dt) {
    const ctx = this.ctx;
    this.menuAngle += dt * 0.12;
    const r = 30;
    const altar = ctx.world.altarPosition;
    ctx.camera.position.set(
      Math.sin(this.menuAngle) * r,
      altar.y + 12,
      Math.cos(this.menuAngle) * r
    );
    ctx.camera.lookAt(altar.x, altar.y + 3, altar.z);
  }

  _showVictory() {
    if (this.state === 'victory') return;
    this._setState('victory');
    if (document.exitPointerLock && this.ctx.input.locked) {
      document.exitPointerLock();
    }
    this.ctx.hud.setBoss(null);
    this.ctx.hud.setFinalScore(this.score, {
      kills: this.kills,
      time: this.playTime,
      wave: this.wave,
    });
    this.ctx.hud.showScreen('victory');
  }

  // ==========================================================================
  // Main loop
  // ==========================================================================

  // Adaptive resolution: weaker GPUs drop render resolution until the game
  // holds ~45+ fps; strong ones climb back to the quality tier's maximum.
  _adaptResolution(realDt) {
    this._arT = (this._arT || 0) + realDt;
    this._arN = (this._arN || 0) + 1;
    if (this._arT < 1.5) return;
    const fps = this._arN / this._arT;
    this._arT = 0; this._arN = 0;
    if (document.hidden) return;
    const r = this.ctx.renderer;
    const cur = r.getPixelRatio();
    let pr = cur;
    if (fps < 45 && pr > 0.5) pr = Math.max(0.5, pr - (fps < 30 ? 0.25 : 0.1));
    else if (fps > 57 && pr < Q.pixelRatio) pr = Math.min(Q.pixelRatio, pr + 0.1);
    if (Math.abs(pr - cur) > 1e-3) {
      r.setPixelRatio(pr);
      if (this.ctx.composer) this.ctx.composer.setPixelRatio(pr);
    }
  }

  start() {
    this._lastTime = performance.now();
    const loop = (now) => {
      this._rafId = requestAnimationFrame(loop);
      const realDt = Math.min((now - this._lastTime) / 1000, 0.1);
      this._lastTime = now;
      try {
        this.update(realDt);
      } catch (err) {
        // Never kill the loop; log once per unique message to avoid spam.
        const msg = err && err.message ? err.message : String(err);
        if (!this._loopErrorLogged) {
          this._loopErrorLogged = true;
          console.error('[THUNDERBORN] loop error:', err);
        }
        void msg;
      }
    };
    this._rafId = requestAnimationFrame(loop);
  }
}

// ============================================================================
// Bootstrap
// ============================================================================

function setLoadError(err) {
  console.error('[THUNDERBORN] init failed:', err);
  const screen = document.getElementById('loading-screen');
  if (!screen) return;
  const text = document.getElementById('loading-text') ||
    screen.querySelector('.load-text') ||
    screen.querySelector('p');
  if (!text) return;
  text.textContent = 'The forge collapsed: ' +
    (err && err.message ? err.message : String(err));
  text.style.color = '#e04040';
  text.style.letterSpacing = '1px';
  text.style.maxWidth = '80vw';
  text.style.whiteSpace = 'normal';
}

function setLoadText(msg) {
  const screen = document.getElementById('loading-screen');
  if (!screen) return;
  const text = document.getElementById('loading-text') ||
    screen.querySelector('.load-text') ||
    screen.querySelector('p');
  if (text) text.textContent = msg;
}

function init() {
  // ------------------------------------------------------------------
  // Shared ctx — creation order per SPEC:
  // scene, camera, renderer, game, time → audio → input → effects →
  // world (+loadAssets, build) → hud → hammer → player → enemies → pickups.
  // ------------------------------------------------------------------
  const ctx = {};
  ctx.Q = Q; // quality tier info for every module (SPEC2)

  ctx.scene = new THREE.Scene();

  ctx.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1200);
  ctx.camera.position.set(0, 12, 30);

  // --- Renderer, tiered by Q (SPEC2) ---
  const canvas = document.getElementById('game');
  ctx.renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: Q.antialias,
    powerPreference: 'high-performance',
  });
  ctx.renderer.outputColorSpace = THREE.SRGBColorSpace;
  ctx.renderer.toneMapping = THREE.ACESFilmicToneMapping;
  ctx.renderer.toneMappingExposure = 1.0;
  ctx.renderer.shadowMap.enabled = Q.shadows;
  ctx.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  ctx.renderer.setPixelRatio(Q.pixelRatio);
  ctx.renderer.setSize(window.innerWidth, window.innerHeight);

  // --- Post-processing: bloom composer (SPEC2). Falls back to plain
  //     renderer.render if construction fails. ---
  ctx.composer = null;
  ctx.bloomPass = null;
  try {
    const composer = new EffectComposer(ctx.renderer);
    composer.addPass(new RenderPass(ctx.scene, ctx.camera));
    const bloomSize = Q.bloomHalfRes
      ? new THREE.Vector2(
        Math.max(1, Math.floor(window.innerWidth / 2)),
        Math.max(1, Math.floor(window.innerHeight / 2)))
      : new THREE.Vector2(window.innerWidth, window.innerHeight);
    const bloomPass = new UnrealBloomPass(
      bloomSize, Q.bloomStrength, 0.55, 0.82);
    composer.addPass(bloomPass);
    composer.addPass(new OutputPass());
    composer.setSize(window.innerWidth, window.innerHeight);
    ctx.composer = composer;
    ctx.bloomPass = bloomPass;
  } catch (err) {
    console.warn('[THUNDERBORN] composer unavailable, falling back to direct render:', err);
    ctx.composer = null;
    ctx.bloomPass = null;
  }

  ctx.time = 0;

  // Game instance (ctx.game) — created early so other modules can reach it.
  const game = new Game(ctx);
  ctx.game = game;
  window.__game = game; // debugging handle (per spec)

  // ------------------------------------------------------------------
  // Subsystems in construction order.
  // ------------------------------------------------------------------
  ctx.audio = new AudioSys(ctx);
  ctx.input = new Input(canvas);
  ctx.effects = new Effects(ctx);

  ctx.world = new World(ctx);

  ctx.hud = new HUD(ctx);

  // Touch controls exist after input & hud (SPEC2).
  if (Q.isTouch) {
    ctx.touch = new TouchControls(ctx);
    ctx.touch.setVisible(false);
  } else {
    ctx.touch = null;
  }

  // ------------------------------------------------------------------
  // Resize handling (renderer + composer + bloom).
  // ------------------------------------------------------------------
  window.addEventListener('resize', () => {
    ctx.camera.aspect = window.innerWidth / window.innerHeight;
    ctx.camera.updateProjectionMatrix();
    ctx.renderer.setSize(window.innerWidth, window.innerHeight); // keeps the adaptive pixel ratio
    if (ctx.composer) {
      ctx.composer.setSize(window.innerWidth, window.innerHeight);
      if (ctx.bloomPass && ctx.bloomPass.resolution) {
        ctx.bloomPass.resolution.set(window.innerWidth, window.innerHeight);
      }
    }
  });

  // ------------------------------------------------------------------
  // Audio must be unlocked by a user gesture: init on the first click.
  // ------------------------------------------------------------------
  let audioUnlocked = false;
  const unlockAudio = () => {
    if (audioUnlocked) return;
    audioUnlocked = true;
    ctx.audio.init();
  };
  window.addEventListener('pointerdown', unlockAudio);

  // ------------------------------------------------------------------
  // Pointer lock handling (never on touch devices; never on autostart).
  // ------------------------------------------------------------------
  ctx.input.onLockChange = (locked) => {
    if (!locked && game.state === 'playing' && !game.autostart && !Q.isTouch) {
      game.pause();
    }
  };

  // Clicking the canvas while playing but unlocked re-requests the lock.
  canvas.addEventListener('click', () => {
    if (game.state === 'playing' && !ctx.input.locked &&
        !game.autostart && !Q.isTouch) {
      ctx.input.requestLock();
    }
  });

  // Pause when the tab is hidden (SPEC2).
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && game.state === 'playing') game.pause();
  });

  // ------------------------------------------------------------------
  // Screen buttons.
  // ------------------------------------------------------------------
  const requestLockIfDesktop = () => {
    if (!game.autostart && !Q.isTouch) ctx.input.requestLock();
  };

  const startBtn = document.getElementById('start-btn');
  if (startBtn) {
    startBtn.addEventListener('click', () => {
      ctx.audio.init();
      ctx.audio.startAmbience();
      ctx.audio.play('uiClick');
      if (Q.isTouch) {
        // Best-effort fullscreen + landscape lock (SPEC2); ignore failures.
        try {
          const p = document.documentElement.requestFullscreen();
          if (p && p.catch) p.catch(() => {});
        } catch (e) { /* ignore */ }
        try {
          const p = screen.orientation && screen.orientation.lock('landscape');
          if (p && p.catch) p.catch(() => {});
        } catch (e) { /* ignore */ }
      }
      requestLockIfDesktop();
      game.startGame();
    });
  }

  const resumeBtn = document.getElementById('resume-btn');
  if (resumeBtn) {
    resumeBtn.addEventListener('click', () => {
      ctx.audio.play('uiClick');
      game.resume();
    });
  }

  const restartBtn = document.getElementById('restart-btn');
  if (restartBtn) {
    restartBtn.addEventListener('click', () => {
      ctx.audio.play('uiClick');
      requestLockIfDesktop();
      game.startGame();
    });
  }

  const retryBtn = document.getElementById('retry-btn');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      ctx.audio.play('uiClick');
      requestLockIfDesktop();
      game.startGame();
    });
  }

  const playAgainBtn = document.getElementById('play-again-btn');
  if (playAgainBtn) {
    playAgainBtn.addEventListener('click', () => {
      ctx.audio.play('uiClick');
      requestLockIfDesktop();
      game.startGame();
    });
  }

  // ------------------------------------------------------------------
  // Async loading sequence (SPEC2): world assets → Thor (throws if missing)
  // → Mjölnir → build world → create remaining entities → menu / autostart.
  // ------------------------------------------------------------------
  (async () => {
    setLoadText('Forging Midgard...');

    // 1. World assets (textures, models, HDR sky). Never fatal per SPEC2.
    if (ctx.world.loadAssets) {
      await ctx.world.loadAssets((msg) => setLoadText(msg));
    }

    // 2. Thor (Mixamo FBX). REQUIRED — throws listing missing files.
    await loadThorAssets((msg) => setLoadText(msg));

    // 2b. Mjölnir assets (never throws).
    await loadMjolnirAssets();

    // 2c. Villain rig assets (draugr / giant / boss bodies + anim clips).
    //     Never throws — on failure those enemies fall back gracefully.
    await loadRigAssets((msg) => setLoadText(msg));

    // 2d. Boss assets (rock_07 armor geometry, magma cracks, stone PBR maps).
    //     Never throws.
    await loadBossAssets((msg) => setLoadText(msg));

    // 3. Build the world now that its assets are ready.
    setLoadText('Raising the stones...');
    ctx.world.build();

    // 4. Remaining entities.
    ctx.hammer = new Hammer(ctx);
    ctx.player = new Player(ctx);
    // Explicitly attach Mjölnir to Thor's right hand (per integration notes).
    ctx.hammer.attachTo(ctx.player.handSocket);

    ctx.enemies = new EnemyManager(ctx);

    // Pre-warm: build one of each villain now (rig caches, geometry) and
    // compile every shader during loading instead of freezing mid-fight.
    // Instances are kept (not disposed) so their GPU programs stay cached.
    setLoadText('Summoning the dead...');
    getBossHeartLight(ctx.scene);
    try {
      const warm = [new Draugr(ctx), new FrostWolf(ctx), new FrostGiant(ctx), new Hrungnir(ctx),
        new ShadowWraith(ctx), new MuspelBrute(ctx), new NidhoggWyrm(ctx)];
      // Place them in view (the loading screen covers the canvas) so one real
      // render also compiles their shadow-pass shader variants.
      const fwd = new THREE.Vector3(); ctx.camera.getWorldDirection(fwd); fwd.y = 0; fwd.normalize();
      warm.forEach((e, i) => {
        e.group.visible = true;
        e.group.position.copy(ctx.camera.position).addScaledVector(fwd, 14).add(new THREE.Vector3((i - 1.5) * 3, -1.5, 0));
        if (!e.group.parent) ctx.scene.add(e.group);
      });
      // Wait (max 4 s) for villain textures, then upload them to the GPU now.
      const texs = new Set();
      for (const e of warm) e.group.traverse((o) => {
        const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        for (const m of ms) for (const k of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) if (m[k]) texs.add(m[k]);
      });
      const t0 = performance.now();
      while ([...texs].some((t) => !t.image) && performance.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 50));
      if (ctx.renderer.initTexture) for (const t of texs) if (t.image) ctx.renderer.initTexture(t);
      // Compile for the SAME target the game draws to: the composer renders the
      // scene into an off-screen buffer (no tone mapping, linear colour), and
      // those shader variants differ from drawing straight to the screen.
      const prevRT = ctx.renderer.getRenderTarget();
      if (ctx.composer) ctx.renderer.setRenderTarget(ctx.composer.readBuffer);
      if (ctx.renderer.compileAsync) await ctx.renderer.compileAsync(ctx.scene, ctx.camera);
      else ctx.renderer.compile(ctx.scene, ctx.camera);
      ctx.renderer.setRenderTarget(prevRT);
      ctx.renderer.shadowMap.needsUpdate = true;
      if (ctx.composer) ctx.composer.render(); else ctx.renderer.render(ctx.scene, ctx.camera);
      for (const e of warm) ctx.scene.remove(e.group);
      getBossHeartLight(ctx.scene); // the warm boss borrowed the shared light
      game._warmVillains = warm;
    } catch (err) { console.warn('villain pre-warm skipped:', err); }
    ctx.pickups = new PickupManager(ctx);

    // Count kills by wrapping the manager's kill handler (addScore is also
    // used for other bonuses, so we cannot count there).
    const originalHandleKill = ctx.enemies.handleKill.bind(ctx.enemies);
    ctx.enemies.handleKill = (enemy) => {
      game.kills++;
      originalHandleKill(enemy);
    };

    // ------------------------------------------------------------------
    // Loading → menu (or straight into the game for ?autostart).
    // ------------------------------------------------------------------
    ctx.hud.showScreen('loading');
    game.start(); // loop runs in 'loading' state; renders the built world

    if (game.autostart) {
      // Automated testing: begin immediately, no pointer lock, no auto-pause.
      ctx.audio.init();
      ctx.audio.startAmbience();
      game.startGame();
    } else {
      game.showMenu();
    }
  })().catch(setLoadError);
}

// Wrap the whole init; surface any error on the loading screen.
try {
  init();
} catch (err) {
  setLoadError(err);
}
// Weak/integrated GPU notice (desktop only): the usual cause of stutter is the
// browser rendering on the CPU's built-in graphics instead of the real GPU.
if (Q.gpuClass === 'weak' && !Q.isMobile) {
  const b = document.createElement('div');
  b.textContent = '⚠ Your browser is using weak/built-in graphics (' + (Q.gpu.split(',')[1] || Q.gpu).trim().slice(0, 40) +
    ') — switched to low quality. For smooth play, run the browser on your dedicated GPU.';
  b.style.cssText = 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:9999;max-width:90vw;' +
    'background:rgba(40,12,8,.88);color:#ffd9a0;padding:7px 14px;border:1px solid #a64;border-radius:6px;' +
    'font:13px sans-serif;pointer-events:none;text-align:center';
  document.body.appendChild(b);
  setTimeout(() => b.remove(), 14000);
}
