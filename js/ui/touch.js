// js/ui/touch.js — on-screen touch controls for THUNDERBORN (SPEC2 mobile).
// Builds a DOM overlay (#touch-ui, styles live in index.html) with:
//   - a floating virtual joystick on the left half  -> input.moveAxis
//   - drag-to-look on the right half                -> input.addLook(dx*1.6, dy*1.6)
//   - a Norse-styled button cluster (attack / throw / jump / dodge / abilities)
//   - a sprint toggle near the joystick             -> holds ShiftLeft
// All input flows through the SPEC2 virtual-input API on Input:
//   pressVirtual / releaseVirtual / virtualMouse / moveAxis / addLook.
// Multi-touch safe: every touch identifier is tracked independently, so the
// joystick, the look-drag and any number of buttons work simultaneously.
import { Q } from '../core/quality.js';

// Look sensitivity multiplier applied to touch drag deltas (per SPEC2).
const LOOK_SCALE = 1.6;
// Joystick geometry (px).
const JOY_BASE_RADIUS = 60;   // base diameter 120 px
const JOY_KNOB_RADIUS = 28;   // knob diameter 56 px
const JOY_MAX_RADIUS = 55;    // knob travel clamp

// Button definitions. `code` keys go through pressVirtual/releaseVirtual;
// `mouse` buttons go through virtualMouse. `ability` slots mirror the
// desktop ability bar cooldown state from ctx.player.getAbilityStates().
const BUTTONS = [
  { id: 'attack',    label: 'ATTACK',    glyph: 'ᛏ', size: 92, mouse: 0, cls: 'tbtn-attack' },
  { id: 'throw',     label: 'THROW',     glyph: 'ᚺ', size: 72, mouse: 2, cls: 'tbtn-throw' },
  { id: 'jump',      label: 'JUMP',      glyph: 'ᛄ', size: 68, code: 'Space' },
  { id: 'dodge',     label: 'DODGE',     glyph: 'ᛒ', size: 64, code: 'KeyC' },
  { id: 'lightning', label: 'LIGHTNING', glyph: 'ᛉ', size: 64, code: 'KeyE', ability: 'E' },
  { id: 'slam',      label: 'SLAM',      glyph: 'ᛟ', size: 64, code: 'KeyQ', ability: 'Q' },
  { id: 'wrath',     label: 'WRATH',     glyph: 'ᚦ', size: 64, code: 'KeyR', ability: 'R' },
  { id: 'godstorm',  label: 'GODSTORM',  glyph: 'ᛊ', size: 64, code: 'KeyF', ability: 'F' },
];

export class TouchControls {
  /**
   * @param {object} ctx  shared ctx (input, player, game, audio available).
   */
  constructor(ctx) {
    this.ctx = ctx;
    this.input = ctx.input;
    this.visible = false;

    // --- touch identifier tracking (multi-touch safe) ---
    this._joyTouchId = null;      // touch driving the joystick
    this._lookTouchId = null;     // touch driving the look drag
    this._joyOrigin = { x: 0, y: 0 };   // where the joystick thumb landed
    this._lookLast = { x: 0, y: 0 };    // last look-drag position
    this._sprintTouchIds = new Set();   // touches holding the sprint toggle

    // --- DOM ---
    this._buildDom();

    // --- bound handlers (kept so they could be removed if ever needed) ---
    this._onTouchStart = this._handleTouchStart.bind(this);
    this._onTouchMove = this._handleTouchMove.bind(this);
    this._onTouchEnd = this._handleTouchEnd.bind(this);
    this._onTouchCancel = this._handleTouchEnd.bind(this);

    // Touch listeners on the overlay root with passive:false + preventDefault
    // so the page never scrolls / zooms / double-taps while playing.
    // (Buttons stopPropagation on pointerdown, so button touches never reach
    // these handlers — no elementFromPoint guessing needed.)
    this.root.addEventListener('touchstart', this._onTouchStart, { passive: false });
    this.root.addEventListener('touchmove', this._onTouchMove, { passive: false });
    this.root.addEventListener('touchend', this._onTouchEnd, { passive: false });
    this.root.addEventListener('touchcancel', this._onTouchCancel, { passive: false });

    // Buttons: pointer events give us press feedback + hold state without
    // interfering with the touch tracking above (buttons stopPropagation).
    this._bindButtons();

    // Safety: if the window loses focus mid-touch, release everything.
    this._onBlur = () => this._releaseAll();
    window.addEventListener('blur', this._onBlur);

    // Start hidden; main.js calls setVisible(state === 'playing').
    this.setVisible(false);
  }

  // ==========================================================================
  // Public API
  // ==========================================================================

  /**
   * Show / hide the whole touch overlay. Also releases any held input so
   * nothing sticks across state changes.
   * @param {boolean} v
   */
  setVisible(v) {
    if (v === this.visible) return;
    this.visible = v;
    this.root.classList.toggle('visible', v);
    if (!v) this._releaseAll();
  }

  /**
   * Per-frame update (called by main before player.update).
   * Refreshes ability cooldown overlays + hammer button label.
   * @param {number} dt
   */
  update(dt) {
    void dt;
    if (!this.visible) return;
    this._updateAbilityStates();
    this._updateThrowLabel();
  }

  // ==========================================================================
  // DOM construction
  // ==========================================================================

  _buildDom() {
    const root = document.createElement('div');
    root.id = 'touch-ui';

    // --- look zone (right half, behind the buttons) ---
    const lookZone = document.createElement('div');
    lookZone.id = 'touch-look-zone';
    root.appendChild(lookZone);

    // --- joystick (left side) ---
    const joy = document.createElement('div');
    joy.id = 'touch-joystick';
    const joyBase = document.createElement('div');
    joyBase.className = 'joy-base';
    const joyRing = document.createElement('div');
    joyRing.className = 'joy-ring';
    const joyKnob = document.createElement('div');
    joyKnob.className = 'joy-knob';
    joyKnob.textContent = 'ᚠ';
    joyBase.appendChild(joyRing);
    joyBase.appendChild(joyKnob);
    joy.appendChild(joyBase);
    root.appendChild(joy);

    // --- sprint toggle (near the joystick) ---
    const sprint = document.createElement('div');
    sprint.id = 'touch-sprint';
    sprint.className = 'tbtn';
    sprint.dataset.btn = 'sprint';
    sprint.innerHTML =
      '<div class="tbtn-glyph">ᛋ</div><div class="tbtn-label">SPRINT</div>';
    root.appendChild(sprint);
    this._sprintBtn = sprint;

    // --- button cluster (bottom right) ---
    const cluster = document.createElement('div');
    cluster.id = 'touch-buttons';
    // Layout (landscape phone):
    //   row 1:      [GODSTORM] [WRATH] [SLAM] [LIGHTNING]
    //   row 2:       [JUMP] [DODGE]
    //   row 3 (bottom): [THROW] [ATTACK big]
    const rows = [
      ['godstorm', 'wrath', 'slam', 'lightning'],
      ['jump', 'dodge'],
      ['throw', 'attack'],
    ];
    const byId = {};
    for (const def of BUTTONS) byId[def.id] = def;
    for (const row of rows) {
      const rowEl = document.createElement('div');
      rowEl.className = 'tbtn-row';
      for (const id of row) {
        const def = byId[id];
        const btn = document.createElement('div');
        btn.className = 'tbtn ' + def.cls;
        btn.dataset.btn = def.id;
        btn.style.width = def.size + 'px';
        btn.style.height = def.size + 'px';
        const glyph = document.createElement('div');
        glyph.className = 'tbtn-glyph';
        glyph.textContent = def.glyph;
        const label = document.createElement('div');
        label.className = 'tbtn-label';
        label.textContent = def.label;
        btn.appendChild(glyph);
        btn.appendChild(label);
        let cd = null;
        if (def.ability) {
          // Cooldown sweep overlay, same visual language as the desktop bar.
          cd = document.createElement('div');
          cd.className = 'tbtn-cd';
          btn.appendChild(cd);
          btn.dataset.ability = def.ability;
        }
        rowEl.appendChild(btn);
        def.el = btn;
        def.cdEl = def.ability ? cd : null;
      }
      cluster.appendChild(rowEl);
    }
    root.appendChild(cluster);

    document.body.appendChild(root);
    this.root = root;
    this.joyEl = joy;
    this.joyBaseEl = joyBase;
    this.joyKnobEl = joyKnob;
    this.lookZoneEl = lookZone;
  }

  _bindButtons() {
    // Map element -> definition (sprint handled separately as a toggle).
    this._buttonDefs = new Map();
    for (const def of BUTTONS) this._buttonDefs.set(def.el, def);
    this._buttonDefs.set(this._sprintBtn, { id: 'sprint', el: this._sprintBtn });

    // Track which pointer ids are holding which button (multi-touch: two
    // thumbs can press two different buttons at once).
    this._buttonPointers = new Map(); // pointerId -> def

    const onDown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const el = e.target.closest('.tbtn');
      if (!el) return;
      const def = this._buttonDefs.get(el);
      if (!def) return;
      this._buttonPointers.set(e.pointerId, def);
      el.classList.add('pressed');
      this._pressButton(def);
    };
    const onUp = (e) => {
      const def = this._buttonPointers.get(e.pointerId);
      if (!def) return;
      this._buttonPointers.delete(e.pointerId);
      // Only release if no other finger still holds this button.
      let stillHeld = false;
      for (const d of this._buttonPointers.values()) {
        if (d === def) { stillHeld = true; break; }
      }
      def.el.classList.remove('pressed');
      if (!stillHeld) this._releaseButton(def);
    };

    // pointerdown/up/cancel on the root; buttons stopPropagation on down so
    // the joystick/look handlers never see them.
    this.root.addEventListener('pointerdown', onDown, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  _pressButton(def) {
    const input = this.input;
    if (!input) return;
    if (def.id === 'sprint') {
      // Toggle: stays held while active (spec: "holds ShiftLeft while active").
      if (!input.isDown('ShiftLeft')) input.pressVirtual('ShiftLeft');
      this._sprintActive = true;
      def.el.classList.add('active');
      if (this.ctx.audio) this.ctx.audio.play('uiClick', { volume: 0.4 });
      return;
    }
    if (def.mouse !== undefined) {
      input.virtualMouse(def.mouse, true);
    } else if (def.code) {
      input.pressVirtual(def.code);
    }
  }

  _releaseButton(def) {
    const input = this.input;
    if (!input) return;
    if (def.id === 'sprint') {
      this._sprintActive = false;
      def.el.classList.remove('active');
      input.releaseVirtual('ShiftLeft');
      return;
    }
    if (def.mouse !== undefined) {
      input.virtualMouse(def.mouse, false);
    } else if (def.code) {
      input.releaseVirtual(def.code);
    }
  }

  // ==========================================================================
  // Touch tracking (joystick + look) — identifier-based, multi-touch safe
  // ==========================================================================

  _handleTouchStart(e) {
    e.preventDefault();
    // Touches that began on a button never reach here: the button's
    // pointerdown handler calls stopPropagation(), which suppresses the
    // compatibility touch events for that pointer.
    for (const t of e.changedTouches) {
      const isLeftHalf = t.clientX < window.innerWidth * 0.5;
      if (isLeftHalf && this._joyTouchId === null) {
        // Claim this touch for the floating joystick.
        this._joyTouchId = t.identifier;
        this._joyOrigin.x = t.clientX;
        this._joyOrigin.y = t.clientY;
        this._positionJoystick(t.clientX, t.clientY, true);
      } else if (!isLeftHalf && this._lookTouchId === null) {
        // Claim this touch for the look drag.
        this._lookTouchId = t.identifier;
        this._lookLast.x = t.clientX;
        this._lookLast.y = t.clientY;
      }
      // Extra touches on either half are ignored (buttons cover the rest).
    }
  }

  _handleTouchMove(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === this._joyTouchId) {
        let dx = t.clientX - this._joyOrigin.x;
        let dy = t.clientY - this._joyOrigin.y;
        const len = Math.hypot(dx, dy);
        if (len > JOY_MAX_RADIUS) {
          const s = JOY_MAX_RADIUS / len;
          dx *= s;
          dy *= s;
        }
        this.joyKnobEl.style.transform =
          `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
        // moveAxis: y up = forward (screen y grows downward, so negate).
        const input = this.input;
        if (input) {
          input.moveAxis.x = dx / JOY_MAX_RADIUS;
          input.moveAxis.y = -dy / JOY_MAX_RADIUS;
        }
      } else if (t.identifier === this._lookTouchId) {
        const dx = t.clientX - this._lookLast.x;
        const dy = t.clientY - this._lookLast.y;
        this._lookLast.x = t.clientX;
        this._lookLast.y = t.clientY;
        const input = this.input;
        if (input) input.addLook(dx * LOOK_SCALE, dy * LOOK_SCALE);
      }
    }
  }

  _handleTouchEnd(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.identifier === this._joyTouchId) {
        this._joyTouchId = null;
        this._resetJoystick();
      } else if (t.identifier === this._lookTouchId) {
        this._lookTouchId = null;
      }
    }
  }

  // ==========================================================================
  // Joystick visuals
  // ==========================================================================

  _positionJoystick(x, y, show) {
    // Clamp the base fully on-screen so the thumb never loses it.
    const pad = JOY_BASE_RADIUS / 2 + 8;
    const cx = Math.min(Math.max(x, pad), window.innerWidth - pad);
    const cy = Math.min(Math.max(y, pad), window.innerHeight - pad);
    this.joyBaseEl.style.left = cx + 'px';
    this.joyBaseEl.style.top = cy + 'px';
    this.joyKnobEl.style.transform = 'translate(-50%, -50%)';
    this.joyEl.classList.toggle('active', !!show);
  }

  _resetJoystick() {
    const input = this.input;
    if (input) {
      input.moveAxis.x = 0;
      input.moveAxis.y = 0;
    }
    this.joyKnobEl.style.transform = 'translate(-50%, -50%)';
    this.joyEl.classList.remove('active');
  }

  // ==========================================================================
  // Per-frame UI state
  // ==========================================================================

  _updateAbilityStates() {
    const player = this.ctx.player;
    if (!player || typeof player.getAbilityStates !== 'function') return;
    const states = player.getAbilityStates();
    if (!states) return;
    for (const s of states) {
      const def = BUTTONS.find((b) => b.ability === s.key);
      if (!def || !def.el) continue;
      const cd = Math.min(Math.max(s.cdFrac || 0, 0), 1);
      def.cdEl.style.height = (cd * 100).toFixed(1) + '%';
      if (s.ready) def.el.classList.remove('unavailable');
      else def.el.classList.add('unavailable');
    }
  }

  _updateThrowLabel() {
    const hammer = this.ctx.hammer;
    const def = BUTTONS.find((b) => b.id === 'throw');
    if (!def || !def.el) return;
    const away = hammer && hammer.state !== 'held';
    const label = def.el.querySelector('.tbtn-label');
    if (label) label.textContent = away ? 'RECALL' : 'THROW';
    def.el.classList.toggle('recall', !!away);
  }

  // ==========================================================================
  // Cleanup
  // ==========================================================================

  /** Release every held virtual input (blur, state change, hide). */
  _releaseAll() {
    const input = this.input;
    if (input) {
      input.releaseVirtual('ShiftLeft');
      input.releaseVirtual('Space');
      input.releaseVirtual('KeyC');
      input.releaseVirtual('KeyE');
      input.releaseVirtual('KeyQ');
      input.releaseVirtual('KeyR');
      input.releaseVirtual('KeyF');
      input.virtualMouse(0, false);
      input.virtualMouse(2, false);
      input.moveAxis.x = 0;
      input.moveAxis.y = 0;
    }
    this._joyTouchId = null;
    this._lookTouchId = null;
    this._buttonPointers.clear();
    this._resetJoystick();
    for (const def of BUTTONS) {
      if (def.el) def.el.classList.remove('pressed');
    }
    if (this._sprintBtn) {
      this._sprintBtn.classList.remove('pressed', 'active');
    }
    this._sprintActive = false;
  }
}

// Convenience re-export so main.js can do: import { TouchControls, isTouchDevice }
export const isTouchDevice = !!Q.isTouch;