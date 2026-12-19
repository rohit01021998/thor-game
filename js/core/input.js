// js/core/input.js — keyboard / mouse / pointer-lock handling for THUNDERBORN.
// Implements the Input class exactly as defined in SPEC.md, plus the SPEC2
// mobile additions: isTouch, analog moveAxis, virtual keys / mouse buttons
// and addLook() so the touch overlay (js/ui/touch.js) can drive the game.
import * as THREE from 'three';
import { Q } from './quality.js';

// Keys whose browser default behavior we suppress while the game is running.
const PREVENT_DEFAULT_CODES = new Set([
  'Space',
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

export class Input {
  /**
   * @param {HTMLElement} domElement  the canvas (renderer.domElement) that receives
   *                                  pointer lock and mouse events.
   */
  constructor(domElement) {
    this.domElement = domElement;

    // --- keyboard state -----------------------------------------------------
    // Set of KeyboardEvent.code values currently held down.
    this._keysDown = new Set();
    // Set of codes pressed THIS frame (cleared by endFrame).
    this._keysPressed = new Set();

    // --- mouse state ---------------------------------------------------------
    // Accumulated per-frame deltas / wheel / buttons, per the spec:
    // dx/dy accumulate movementX/Y per frame; wheel accumulates deltaY per frame.
    this.mouse = {
      dx: 0,
      dy: 0,
      wheel: 0,
      left: false,
      right: false,
      leftPressed: false,
      rightPressed: false,
    };

    // --- touch / virtual input (SPEC2) ---------------------------------------
    // True on touch devices (from quality detection).
    this.isTouch = !!Q.isTouch;
    // Analog movement axis set by the virtual joystick:
    // x = strafe right (-1..1), y = forward (-1..1). Zero when idle.
    this.moveAxis = { x: 0, y: 0 };
    // Virtual keys currently held via pressVirtual()/releaseVirtual().
    this._virtualKeysDown = new Set();

    // --- pointer lock --------------------------------------------------------
    this.locked = false;

    // Callback(locked) — assigned by main.js.
    this.onLockChange = null;

    // Bound handlers kept as fields so they can be removed later if needed.
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onMouseMove = this._handleMouseMove.bind(this);
    this._onMouseDown = this._handleMouseDown.bind(this);
    this._onMouseUp = this._handleMouseUp.bind(this);
    this._onWheel = this._handleWheel.bind(this);
    this._onPointerLockChange = this._handlePointerLockChange.bind(this);
    this._onBlur = this._handleBlur.bind(this);
    this._onContextMenu = this._handleContextMenu.bind(this);

    // Keyboard listeners on window so keys work regardless of focus target.
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);

    // Mouse listeners: movement/buttons on the canvas, wheel on the canvas too.
    this.domElement.addEventListener('mousedown', this._onMouseDown);
    // mouseup on window so a release outside the canvas is still captured.
    window.addEventListener('mouseup', this._onMouseUp);
    this.domElement.addEventListener('wheel', this._onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this._onContextMenu);

    // mousemove only accumulates while pointer-locked (spec requirement),
    // but we still listen on document so we never miss events.
    document.addEventListener('mousemove', this._onMouseMove);

    // Pointer lock change fires on document.
    document.addEventListener('pointerlockchange', this._onPointerLockChange);

    // Clear all keys on window blur (spec requirement).
    window.addEventListener('blur', this._onBlur);
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * True while the key identified by KeyboardEvent.code is held down.
   * @param {string} code
   * @returns {boolean}
   */
  isDown(code) {
    return this._keysDown.has(code) || this._virtualKeysDown.has(code);
  }

  /**
   * True only on the frame the key went down (auto-repeat ignored).
   * Cleared for all keys by endFrame().
   * @param {string} code
   * @returns {boolean}
   */
  wasPressed(code) {
    return this._keysPressed.has(code);
  }

  // ---------------------------------------------------------------------------
  // Virtual input (SPEC2 — used by js/ui/touch.js on touch devices)
  // ---------------------------------------------------------------------------

  /**
   * Behaves exactly like a physical key going down: isDown() becomes true and
   * wasPressed() is true for this frame only.
   * @param {string} code KeyboardEvent.code, e.g. 'Space', 'KeyE', 'ShiftLeft'
   */
  pressVirtual(code) {
    if (!this._virtualKeysDown.has(code)) {
      this._virtualKeysDown.add(code);
      this._keysPressed.add(code);
    }
  }

  /**
   * Behaves exactly like a physical key going up.
   * @param {string} code
   */
  releaseVirtual(code) {
    this._virtualKeysDown.delete(code);
  }

  /**
   * Add camera-look deltas (from touch drags) to the per-frame mouse accumulators.
   * @param {number} dx
   * @param {number} dy
   */
  addLook(dx, dy) {
    this.mouse.dx += dx || 0;
    this.mouse.dy += dy || 0;
  }

  /**
   * Set a virtual mouse button like a real click:
   * down -> button held + <button>Pressed true this frame;
   * up   -> button released.
   * @param {0|2} button 0 = left, 2 = right
   * @param {boolean} down
   */
  virtualMouse(button, down) {
    if (button === 0) {
      this.mouse.left = down;
      if (down) this.mouse.leftPressed = true;
    } else if (button === 2) {
      this.mouse.right = down;
      if (down) this.mouse.rightPressed = true;
    }
  }

  /**
   * Request pointer lock on the canvas. Safe to call repeatedly.
   */
  requestLock() {
    if (!this.locked && this.domElement.requestPointerLock) {
      this.domElement.requestPointerLock();
    }
  }

  /**
   * Called once per frame after all updates: resets per-frame accumulators.
   */
  endFrame() {
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    this.mouse.wheel = 0;
    this.mouse.leftPressed = false;
    this.mouse.rightPressed = false;
    this._keysPressed.clear();
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  /**
   * Update this.locked from document.pointerLockElement and fire onLockChange.
   */
  _handlePointerLockChange() {
    const isLocked = document.pointerLockElement === this.domElement;
    if (isLocked !== this.locked) {
      this.locked = isLocked;
      if (this.onLockChange) {
        this.onLockChange(this.locked);
      }
      // If lock was lost, drop held mouse buttons so nothing sticks.
      if (!this.locked) {
        this.mouse.left = false;
        this.mouse.right = false;
      }
    }
  }

  _handleKeyDown(event) {
    // Suppress browser defaults for Space/Tab/arrows so the page doesn't scroll
    // or move focus while playing.
    if (PREVENT_DEFAULT_CODES.has(event.code)) {
      event.preventDefault();
    }
    // Ignore auto-repeat for the "pressed this frame" set; isDown stays true.
    if (event.repeat) {
      return;
    }
    this._keysDown.add(event.code);
    this._keysPressed.add(event.code);
  }

  _handleKeyUp(event) {
    this._keysDown.delete(event.code);
  }

  _handleMouseMove(event) {
    // Only accumulate movement while pointer lock is active (spec requirement).
    if (!this.locked) {
      return;
    }
    this.mouse.dx += event.movementX || 0;
    this.mouse.dy += event.movementY || 0;
  }

  _handleMouseDown(event) {
    if (event.button === 0) {
      this.mouse.left = true;
      this.mouse.leftPressed = true;
    } else if (event.button === 2) {
      this.mouse.right = true;
      this.mouse.rightPressed = true;
    }
  }

  _handleMouseUp(event) {
    if (event.button === 0) {
      this.mouse.left = false;
    } else if (event.button === 2) {
      this.mouse.right = false;
    }
  }

  _handleWheel(event) {
    // Accumulate raw deltaY for camera zoom; prevent page scrolling.
    event.preventDefault();
    this.mouse.wheel += event.deltaY;
  }

  _handleContextMenu(event) {
    // No right-click menu on the canvas — RMB is a game action.
    event.preventDefault();
  }

  _handleBlur() {
    // Window lost focus: clear everything so keys/buttons don't stick.
    this._keysDown.clear();
    this._keysPressed.clear();
    this._virtualKeysDown.clear();
    this.moveAxis.x = 0;
    this.moveAxis.y = 0;
    this.mouse.left = false;
    this.mouse.right = false;
    this.mouse.leftPressed = false;
    this.mouse.rightPressed = false;
  }
}