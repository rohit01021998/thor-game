import * as THREE from 'three';
import { Q } from '../core/quality.js';

/**
 * HUD — all 2D interface for THUNDERBORN.
 *
 * Owns: vitals bars (hp with delayed ghost, stamina, thunder), ability slots,
 * combo counter, wave/score readouts, boss bar, center message banner,
 * circular rotating minimap, screen switching (loading/menu/pause/gameover/victory),
 * and the low-hp vignette.
 *
 * Public API (per SPEC.md):
 *   constructor(ctx)
 *   update(dt)
 *   message(text, duration = 2.5, big = false)
 *   showScreen(name)   // 'loading' | 'menu' | 'pause' | 'gameover' | 'victory' | null
 *   setBoss(enemy|null)
 *   setFinalScore(score, stats)
 */
export class HUD {
  constructor(ctx) {
    this.ctx = ctx;

    // ---- DOM references (ids exactly as defined in index.html) ----
    this.hudEl = document.getElementById('hud');
    this.hpFill = document.getElementById('hp-fill');
    this.hpGhost = document.getElementById('hp-ghost');
    this.hpText = document.getElementById('hp-text');
    this.staminaFill = document.getElementById('stamina-fill');
    this.thunderBar = document.getElementById('thunder-bar');
    this.thunderFill = document.getElementById('thunder-fill');
    this.thunderText = document.getElementById('thunder-text');
    this.waveText = document.getElementById('wave-text');
    this.enemiesText = document.getElementById('enemies-text');
    this.scoreText = document.getElementById('score-text');
    this.comboEl = document.getElementById('combo');
    this.comboCount = document.getElementById('combo-count');
    this.bossBar = document.getElementById('boss-bar');
    this.bossName = document.getElementById('boss-name');
    this.bossFill = document.getElementById('boss-fill');
    this.bossGhost = document.getElementById('boss-ghost');
    this.messageEl = document.getElementById('message');
    this.hammerStatus = document.getElementById('hammer-status');
    this.vignette = document.getElementById('vignette');
    this.minimapCanvas = document.getElementById('minimap');
    this.damageLayer = document.getElementById('damage-layer');

    // ---- Touch device support (SPEC2) ----
    this.isTouch = !!Q.isTouch;
    if (this.isTouch) {
      // body.touch drives all touch-specific CSS (hides the desktop ability
      // bar, shows the pause button / rotate hint, touch controls table).
      document.body.classList.add('touch');
    }
    this.pauseBtn = document.getElementById('pause-btn');
    if (this.pauseBtn) {
      this.pauseBtn.addEventListener('click', () => {
        if (this.ctx.audio) this.ctx.audio.play('uiClick');
        if (this.ctx.game && typeof this.ctx.game.pause === 'function') {
          this.ctx.game.pause();
        }
      });
    }
    this.rotateHint = document.getElementById('rotate-hint');

    // Ability slots: map data-key -> { el, cdEl }
    this.abilityEls = {};
    const abilityDivs = document.querySelectorAll('#abilities .ability');
    for (const el of abilityDivs) {
      this.abilityEls[el.dataset.key] = {
        el,
        cdEl: el.querySelector('.ab-cd')
      };
    }

    // ---- Screens ----
    this.screens = {
      loading: document.getElementById('loading-screen'),
      menu: document.getElementById('menu-screen'),
      pause: document.getElementById('pause-screen'),
      gameover: document.getElementById('gameover-screen'),
      victory: document.getElementById('victory-screen')
    };
    this.currentScreen = 'loading';

    // ---- Message queue ----
    this.messageQueue = [];
    this.activeMessage = null; // { text, duration, elapsed, big }

    // ---- Bar animation state ----
    this.displayHp = 1;          // 0..1 fraction, damped toward actual
    this.ghostHp = 1;            // delayed "damage ghost" fraction
    this.ghostHoldTimer = 0;     // seconds the ghost waits before draining
    this.displayStamina = 1;
    this.displayThunder = 0;
    this.lastHp = 1;
    this.displayBossHp = 1;
    this.ghostBossHp = 1;
    this.ghostBossHold = 0;
    this.lastBossHp = 1;

    // ---- Boss ----
    this.boss = null;

    // ---- Minimap ----
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    this.minimapRadius = 60;     // world units shown around the player
    this._mmTmp = new THREE.Vector3();
    this._mmProj = new THREE.Vector3();

    // ---- Misc cached values ----
    this._lastScore = -1;
    this._lastWave = -1;
    this._lastEnemies = -1;
    this._lastCombo = -1;
    this._lastHammerHeld = null;
    this._lowHpApplied = false;
    this._godstormApplied = false;
    this._time = 0;

    // Start with the HUD hidden behind the loading screen.
    this.hudEl.classList.add('hidden');
  }

  // ============================================================
  // Public API
  // ============================================================

  /**
   * Queue a center banner message. Messages play one at a time.
   * @param {string} text
   * @param {number} duration seconds
   * @param {boolean} big larger font
   */
  message(text, duration = 2.5, big = false) {
    this.messageQueue.push({ text, duration, big });
  }

  /**
   * Show exactly one screen (or none). #hud is visible only for null / 'pause'.
   * @param {'loading'|'menu'|'pause'|'gameover'|'victory'|null} name
   */
  showScreen(name) {
    for (const key of Object.keys(this.screens)) {
      const el = this.screens[key];
      if (!el) continue;
      if (key === name) el.classList.remove('hidden');
      else el.classList.add('hidden');
    }
    this.currentScreen = name;
    const hudVisible = (name === null || name === 'pause');
    if (hudVisible) this.hudEl.classList.remove('hidden');
    else this.hudEl.classList.add('hidden');
    // Touch: pause button + rotate hint only while actually playing.
    if (this.isTouch) {
      const playing = (name === null);
      if (this.pauseBtn) this.pauseBtn.classList.toggle('visible', playing);
      if (this.rotateHint) this.rotateHint.classList.toggle('active', playing);
    }
  }

  /**
   * Show/hide the boss bar.
   * @param {object|null} enemy enemy with .name, .hp, .maxHp — or null to hide
   */
  setBoss(enemy) {
    this.boss = enemy || null;
    if (this.boss) {
      this.bossName.textContent = this.boss.name || 'Hrungnir, the Stone-Hearted';
      this.bossBar.classList.add('visible');
      this.displayBossHp = 1;
      this.ghostBossHp = 1;
      this.ghostBossHold = 0;
      this.lastBossHp = 1;
      this.bossFill.style.transform = 'scaleX(1)';
      this.bossGhost.style.transform = 'scaleX(1)';
    } else {
      this.bossBar.classList.remove('visible');
    }
  }

  /**
   * Fill the gameover / victory score + stats readouts.
   * @param {number} score
   * @param {{kills?: number, time?: number, wave?: number}} stats
   */
  setFinalScore(score, stats = {}) {
    const statsText = this._formatStats(stats);
    const finalScore = document.getElementById('final-score');
    const finalStats = document.getElementById('final-stats');
    const victoryScore = document.getElementById('victory-score');
    const victoryStats = document.getElementById('victory-stats');
    if (finalScore) finalScore.textContent = this._formatNumber(score);
    if (finalStats) finalStats.innerHTML = statsText;
    if (victoryScore) victoryScore.textContent = this._formatNumber(score);
    if (victoryStats) victoryStats.innerHTML = statsText;
  }

  /**
   * Per-frame update. Reads player/game/enemies lazily (they may not exist yet).
   * @param {number} dt
   */
  update(dt) {
    this._time += dt;
    this._updateMessages(dt);
    this._updateVitals(dt);
    this._updateAbilities();
    this._updateWaveScore();
    this._updateCombo();
    this._updateBoss(dt);
    this._updateHammerStatus();
    this._updateVignette();
    this._updateMinimap();
  }

  // ============================================================
  // Messages
  // ============================================================

  _updateMessages(dt) {
    const el = this.messageEl;
    if (this.activeMessage) {
      const m = this.activeMessage;
      m.elapsed += dt;
      const t = m.elapsed / m.duration;
      if (t >= 1) {
        // Done: hide and pull next from queue.
        el.style.opacity = '0';
        el.classList.remove('big');
        this.activeMessage = null;
      } else {
        // Fade in over first 12%, hold, fade out over last 20%.
        let alpha;
        if (t < 0.12) alpha = t / 0.12;
        else if (t > 0.8) alpha = (1 - t) / 0.2;
        else alpha = 1;
        el.style.opacity = String(alpha);
        const scale = 0.94 + 0.06 * Math.min(1, t / 0.12);
        el.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      }
    }
    if (!this.activeMessage && this.messageQueue.length > 0) {
      const next = this.messageQueue.shift();
      this.activeMessage = { ...next, elapsed: 0 };
      el.textContent = next.text;
      if (next.big) el.classList.add('big');
      else el.classList.remove('big');
      el.style.opacity = '0';
    }
  }

  // ============================================================
  // Vitals: hp (with ghost), stamina, thunder
  // ============================================================

  _updateVitals(dt) {
    const player = this.ctx.player;
    if (!player) return;

    const maxHp = player.maxHp || 100;
    const hpFrac = THREE.MathUtils.clamp(player.hp / maxHp, 0, 1);
    const stamFrac = THREE.MathUtils.clamp(player.stamina / (player.maxStamina || 100), 0, 1);
    const thFrac = THREE.MathUtils.clamp(player.thunder / (player.maxThunder || 100), 0, 1);

    // --- HP: fill damps quickly; ghost waits then drains slowly ---
    this.displayHp = THREE.MathUtils.damp(this.displayHp, hpFrac, 14, dt);
    if (hpFrac < this.lastHp - 0.0005) {
      // Fresh damage: snap ghost to old value, hold briefly.
      this.ghostHoldTimer = 0.45;
    }
    this.lastHp = hpFrac;
    if (this.ghostHoldTimer > 0) {
      this.ghostHoldTimer -= dt;
    } else if (this.ghostHp > hpFrac) {
      this.ghostHp = Math.max(hpFrac, this.ghostHp - dt * 0.55);
    } else if (this.ghostHp < hpFrac) {
      this.ghostHp = hpFrac; // healing: ghost follows immediately
    }
    this.hpFill.style.transform = `scaleX(${this.displayHp.toFixed(4)})`;
    this.hpGhost.style.transform = `scaleX(${this.ghostHp.toFixed(4)})`;
    this.hpText.textContent = `${Math.max(0, Math.ceil(player.hp))} / ${maxHp}`;

    // --- Stamina ---
    this.displayStamina = THREE.MathUtils.damp(this.displayStamina, stamFrac, 16, dt);
    this.staminaFill.style.transform = `scaleX(${this.displayStamina.toFixed(4)})`;

    // --- Thunder ---
    this.displayThunder = THREE.MathUtils.damp(this.displayThunder, thFrac, 12, dt);
    this.thunderFill.style.transform = `scaleX(${this.displayThunder.toFixed(4)})`;
    const full = thFrac >= 0.999;
    if (full) this.thunderBar.classList.add('full');
    else this.thunderBar.classList.remove('full');
    this.thunderText.textContent = full
      ? (this.isTouch ? 'THUNDER — WRATH / GODSTORM READY' : 'THUNDER — R / F READY')
      : `THUNDER ${Math.floor(thFrac * 100)}`;
  }

  // ============================================================
  // Ability slots
  // ============================================================

  _updateAbilities() {
    const player = this.ctx.player;
    if (!player || typeof player.getAbilityStates !== 'function') return;
    const states = player.getAbilityStates();
    if (!states) return;
    for (const s of states) {
      const slot = this.abilityEls[s.key];
      if (!slot) continue;
      // Cooldown overlay: height% = cdFrac (0..1 remaining)
      const cd = THREE.MathUtils.clamp(s.cdFrac || 0, 0, 1);
      slot.cdEl.style.height = `${(cd * 100).toFixed(1)}%`;
      if (s.ready) slot.el.classList.remove('unavailable');
      else slot.el.classList.add('unavailable');
    }
  }

  // ============================================================
  // Wave / score / combo readouts
  // ============================================================

  _updateWaveScore() {
    const game = this.ctx.game;
    if (!game) return;

    const wave = game.wave || 0;
    if (wave !== this._lastWave) {
      this._lastWave = wave;
      this.waveText.textContent = wave > 0 ? `WAVE ${wave}` : 'THE STORM GATHERS';
    }

    let enemies = 0;
    if (this.ctx.enemies && typeof this.ctx.enemies.aliveCount === 'function') {
      enemies = this.ctx.enemies.aliveCount();
    }
    if (enemies !== this._lastEnemies) {
      this._lastEnemies = enemies;
      this.enemiesText.textContent = enemies > 0
        ? `Foes remaining: ${enemies}`
        : 'The field is clear...';
    }

    const score = game.score || 0;
    if (score !== this._lastScore) {
      this._lastScore = score;
      this.scoreText.textContent = this._formatNumber(score);
    }
  }

  _updateCombo() {
    const player = this.ctx.player;
    if (!player) return;
    const hits = player.comboHits || 0;
    if (hits !== this._lastCombo) {
      this._lastCombo = hits;
      this.comboCount.textContent = String(hits);
      if (hits >= 2) {
        this.comboEl.classList.add('visible');
        // Little pop on each new hit.
        this.comboCount.style.transform = 'scale(1.25)';
        clearTimeout(this._comboPopTimer);
        this._comboPopTimer = setTimeout(() => {
          this.comboCount.style.transform = 'scale(1)';
        }, 90);
      } else {
        this.comboEl.classList.remove('visible');
      }
    }
  }

  // ============================================================
  // Boss bar
  // ============================================================

  _updateBoss(dt) {
    if (!this.boss) return;
    const maxHp = this.boss.maxHp || 1;
    const frac = THREE.MathUtils.clamp(this.boss.hp / maxHp, 0, 1);

    this.displayBossHp = THREE.MathUtils.damp(this.displayBossHp, frac, 10, dt);
    if (frac < this.lastBossHp - 0.0005) this.ghostBossHold = 0.5;
    this.lastBossHp = frac;
    if (this.ghostBossHold > 0) {
      this.ghostBossHold -= dt;
    } else if (this.ghostBossHp > frac) {
      this.ghostBossHp = Math.max(frac, this.ghostBossHp - dt * 0.35);
    } else {
      this.ghostBossHp = frac;
    }
    this.bossFill.style.transform = `scaleX(${this.displayBossHp.toFixed(4)})`;
    this.bossGhost.style.transform = `scaleX(${this.ghostBossHp.toFixed(4)})`;
  }

  // ============================================================
  // Hammer status line
  // ============================================================

  _updateHammerStatus() {
    const player = this.ctx.player;
    if (!player) return;
    const held = !!player.hammerHeld;
    if (held !== this._lastHammerHeld) {
      this._lastHammerHeld = held;
      if (held) {
        this.hammerStatus.textContent = 'Mjölnir in hand';
        this.hammerStatus.classList.remove('thrown');
      } else {
        this.hammerStatus.textContent = this.isTouch
          ? 'Mjölnir is away — tap THROW to recall'
          : 'Mjölnir is away — Right Click to recall';
        this.hammerStatus.classList.add('thrown');
      }
    }
  }

  // ============================================================
  // Low-hp vignette
  // ============================================================

  _updateVignette() {
    const player = this.ctx.player;
    if (!player) return;
    const maxHp = player.maxHp || 100;
    const low = player.alive !== false && (player.hp / maxHp) < 0.3;
    if (low !== this._lowHpApplied) {
      this._lowHpApplied = low;
      if (low) this.vignette.classList.add('low-hp');
      else this.vignette.classList.remove('low-hp');
    }
    // Godstorm (SPEC4): subtle blue screen vignette while active.
    const storm = !!player.godstormActive;
    if (storm !== this._godstormApplied) {
      this._godstormApplied = storm;
      if (storm) this.vignette.classList.add('godstorm');
      else this.vignette.classList.remove('godstorm');
    }
  }

  // ============================================================
  // Minimap
  // ============================================================

  _updateMinimap() {
    const g = this.minimapCtx;
    // Size the backing store to the element's CSS size (handles the 110 px
    // touch/small-screen minimap and devicePixelRatio crispness).
    const cssSize = this.minimapCanvas.clientWidth || this.minimapCanvas.width;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const backing = Math.max(1, Math.round(cssSize * dpr));
    if (this.minimapCanvas.width !== backing) {
      this.minimapCanvas.width = backing;
      this.minimapCanvas.height = backing;
    }
    const size = this.minimapCanvas.width; // backing pixels
    const half = size / 2;
    const R = half - 4;
    const worldR = this.minimapRadius;
    const scale = R / worldR;

    g.clearRect(0, 0, size, size);

    // Clip to circle.
    g.save();
    g.beginPath();
    g.arc(half, half, R, 0, Math.PI * 2);
    g.clip();

    // Background.
    g.fillStyle = 'rgba(10, 14, 22, 0.55)';
    g.fillRect(0, 0, size, size);

    const player = this.ctx.player;
    const camera = this.ctx.camera;
    if (!player || !camera) { g.restore(); return; }

    const px = player.position.x;
    const pz = player.position.z;

    // Rotation so camera forward is up on the minimap.
    // Camera forward projected on XZ plane:
    camera.getWorldDirection(this._mmTmp);
    const camYaw = Math.atan2(this._mmTmp.x, this._mmTmp.z);
    // World direction (dx, dz) maps to screen: rotate by -camYaw so that
    // the camera-forward direction points up (-y on canvas).
    const cos = Math.cos(-camYaw);
    const sin = Math.sin(-camYaw);
    // Screen mapping: forward (sin(camYaw), cos(camYaw)) -> (0, -1)
    const toScreen = (wx, wz, out) => {
      const dx = wx - px;
      const dz = wz - pz;
      // Rotate into camera space: forward = up.
      const fx = dx * Math.sin(camYaw) + dz * Math.cos(camYaw);   // along forward
      const rx = dx * Math.cos(camYaw) - dz * Math.sin(camYaw);   // along right
      out.x = half + rx * scale;
      out.y = half - fx * scale;
      return out;
    };
    const pt = { x: 0, y: 0 };

    // --- Runestone circle (ring of radius 22 around origin) ---
    const originPt = toScreen(0, 0, pt);
    g.strokeStyle = 'rgba(126, 200, 255, 0.55)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(originPt.x, originPt.y, 22 * scale, 0, Math.PI * 2);
    g.stroke();
    // Altar dot at center of the circle.
    g.fillStyle = 'rgba(212, 169, 69, 0.9)';
    g.beginPath();
    g.arc(originPt.x, originPt.y, 3, 0, Math.PI * 2);
    g.fill();
    // Stone markers.
    g.fillStyle = 'rgba(160, 175, 200, 0.7)';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const sp = toScreen(Math.sin(a) * 22, Math.cos(a) * 22, pt);
      g.fillRect(sp.x - 1.5, sp.y - 1.5, 3, 3);
    }

    // --- Enemies: red dots (giants bigger, boss large pulsing) ---
    const enemies = this.ctx.enemies;
    if (enemies && enemies.list) {
      for (const e of enemies.list) {
        if (!e.alive) continue;
        const ep = toScreen(e.position.x, e.position.z, pt);
        if (ep.x < -8 || ep.x > size + 8 || ep.y < -8 || ep.y > size + 8) continue;
        if (e.isBoss) {
          const pulse = 5 + Math.sin(this._time * 6) * 2;
          g.fillStyle = 'rgba(255, 90, 30, 0.95)';
          g.beginPath();
          g.arc(ep.x, ep.y, pulse, 0, Math.PI * 2);
          g.fill();
          g.strokeStyle = 'rgba(255, 180, 80, 0.8)';
          g.lineWidth = 1.5;
          g.beginPath();
          g.arc(ep.x, ep.y, pulse + 3, 0, Math.PI * 2);
          g.stroke();
        } else if (e.type === 'giant') {
          g.fillStyle = 'rgba(255, 60, 60, 0.95)';
          g.beginPath();
          g.arc(ep.x, ep.y, 4.5, 0, Math.PI * 2);
          g.fill();
        } else {
          g.fillStyle = 'rgba(255, 70, 70, 0.9)';
          g.beginPath();
          g.arc(ep.x, ep.y, 2.5, 0, Math.PI * 2);
          g.fill();
        }
      }
    }

    // --- Pickups: gold (mead) / cyan (rune) dots ---
    const pickups = this.ctx.pickups;
    if (pickups && pickups.list) {
      for (const p of pickups.list) {
        const pp = toScreen(p.position.x, p.position.z, pt);
        if (pp.x < -6 || pp.x > size + 6 || pp.y < -6 || pp.y > size + 6) continue;
        g.fillStyle = p.type === 'mead' ? 'rgba(230, 180, 70, 0.95)' : 'rgba(90, 220, 255, 0.95)';
        g.beginPath();
        g.arc(pp.x, pp.y, 2.5, 0, Math.PI * 2);
        g.fill();
      }
    }

    // --- Hammer: white dot when thrown ---
    const hammer = this.ctx.hammer;
    if (hammer && hammer.mesh && hammer.state !== 'held') {
      const hp3 = hammer.mesh.position;
      const hpt = toScreen(hp3.x, hp3.z, pt);
      g.fillStyle = 'rgba(255, 255, 255, 0.95)';
      g.beginPath();
      g.arc(hpt.x, hpt.y, 3, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(160, 210, 255, 0.8)';
      g.lineWidth = 1;
      g.beginPath();
      g.arc(hpt.x, hpt.y, 5, 0, Math.PI * 2);
      g.stroke();
    }

    // --- Player: blue arrow at center, pointing up (camera forward) ---
    g.save();
    g.translate(half, half);
    g.fillStyle = 'rgba(110, 180, 255, 1)';
    g.strokeStyle = 'rgba(220, 240, 255, 0.9)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, -8);
    g.lineTo(5.5, 6);
    g.lineTo(0, 3);
    g.lineTo(-5.5, 6);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();

    g.restore();

    // Rune ring decoration (drawn outside the clip so it stays crisp).
    g.strokeStyle = 'rgba(212, 169, 69, 0.35)';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(half, half, R - 1, 0, Math.PI * 2);
    g.stroke();
  }

  // ============================================================
  // Helpers
  // ============================================================

  _formatNumber(n) {
    try {
      return Math.floor(n).toLocaleString('en-US');
    } catch (e) {
      return String(Math.floor(n));
    }
  }

  _formatStats(stats) {
    const kills = stats.kills != null ? stats.kills : 0;
    const time = stats.time != null ? stats.time : 0;
    const wave = stats.wave != null ? stats.wave : (this.ctx.game ? this.ctx.game.wave : 0);
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    const timeStr = `${mins}:${String(secs).padStart(2, '0')}`;
    return `Foes slain: <strong style="color:#f2cf6b">${kills}</strong><br>` +
           `Wave reached: <strong style="color:#f2cf6b">${wave}</strong><br>` +
           `Battle time: <strong style="color:#f2cf6b">${timeStr}</strong>`;
  }
}