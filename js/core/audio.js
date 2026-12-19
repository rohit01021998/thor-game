// js/core/audio.js — Thunderborn audio system.
// All sounds are synthesized with WebAudio: oscillators, filtered noise, envelopes.
// Signal graph:
//   voice outputs -> sfxBus / musicBus / ambientBus -> masterGain -> DynamicsCompressor -> destination
//   sfxBus also feeds a ConvolverNode reverb (generated decaying-noise impulse) for a sense of space.
// Never throws if WebAudio is unavailable — every public method degrades to a no-op.

const MAX_VOICES = 24;          // simultaneous voice cap to avoid overload
const NOISE_SECONDS = 2.0;      // length of the cached white-noise buffer
const REVERB_SECONDS = 2.2;     // generated impulse response length
const REVERB_MIX = 0.28;        // wet amount for sfx bus

export class AudioSys {
  constructor(ctx) {
    this.ctx = ctx;                 // shared ctx (camera used for positional audio)
    this.audioCtx = null;           // lazily created in init()
    this.ready = false;
    this.masterVolume = 0.8;
    this.stormLevel = 0;

    // nodes (created in init)
    this.masterGain = null;
    this.compressor = null;
    this.sfxBus = null;
    this.musicBus = null;
    this.ambientBus = null;
    this.reverb = null;
    this.reverbGain = null;
    this.noiseBuffer = null;

    // voice management
    this.activeVoices = 0;
    this.voiceCleanup = [];

    // ambience state
    this.ambience = null;           // { nodes, gains, timers }
    this.rumbleTimer = null;

    // per-sfx rate limiting (name -> last play time) to avoid machine-gun stacking
    this.lastPlayed = Object.create(null);

    // bound SFX synth functions
    this.synths = {
      swing: this.synSwing.bind(this),
      hit: this.synHit.bind(this),
      heavyHit: this.synHeavyHit.bind(this),
      thunder: this.synThunder.bind(this),
      lightning: this.synLightning.bind(this),
      throw: this.synThrow.bind(this),
      hammerSpin: this.synHammerSpin.bind(this),
      catch: this.synCatch.bind(this),
      hurt: this.synHurt.bind(this),
      enemyHurt: this.synEnemyHurt.bind(this),
      enemyDie: this.synEnemyDie.bind(this),
      jump: this.synJump.bind(this),
      land: this.synLand.bind(this),
      slam: this.synSlam.bind(this),
      pickup: this.synPickup.bind(this),
      heal: this.synHeal.bind(this),
      dodge: this.synDodge.bind(this),
      footstep: this.synFootstep.bind(this),
      wolfHowl: this.synWolfHowl.bind(this),
      giantRoar: this.synGiantRoar.bind(this),
      bossRoar: this.synBossRoar.bind(this),
      iceShatter: this.synIceShatter.bind(this),
      rockImpact: this.synRockImpact.bind(this),
      ultimate: this.synUltimate.bind(this),
      uiClick: this.synUIClick.bind(this),
    };
  }

  // ------------------------------------------------------------------
  // Lifecycle
  // ------------------------------------------------------------------

  init() {
    if (this.ready) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return; // no WebAudio: everything stays a no-op
      const ac = new AC();
      this.audioCtx = ac;

      // master chain: buses -> masterGain -> compressor -> destination
      this.masterGain = ac.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.compressor = ac.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 22;
      this.compressor.ratio.value = 8;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.22;

      this.masterGain.connect(this.compressor);
      this.compressor.connect(ac.destination);

      // sub-buses
      this.sfxBus = ac.createGain();
      this.sfxBus.gain.value = 1.0;
      this.sfxBus.connect(this.masterGain);

      this.musicBus = ac.createGain();
      this.musicBus.gain.value = 0.9;
      this.musicBus.connect(this.masterGain);

      this.ambientBus = ac.createGain();
      this.ambientBus.gain.value = 0.85;
      this.ambientBus.connect(this.masterGain);

      // reverb: generated decaying-noise impulse
      this.reverb = ac.createConvolver();
      this.reverb.buffer = this._makeImpulse(ac, REVERB_SECONDS);
      this.reverbGain = ac.createGain();
      this.reverbGain.gain.value = REVERB_MIX;
      this.sfxBus.connect(this.reverb);
      this.reverb.connect(this.reverbGain);
      this.reverbGain.connect(this.masterGain);

      // cached white-noise buffer (shared by every noise voice)
      this.noiseBuffer = this._makeNoiseBuffer(ac, NOISE_SECONDS);

      this.ready = true;
    } catch (e) {
      // AudioContext missing/blocked: silent mode forever.
      this.ready = false;
    }
  }

  _resume() {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
  }

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------

  play(name, opts = {}) {
    if (!this.ready) return;
    const synth = this.synths[name];
    if (!synth) return;

    const ac = this.audioCtx;
    const now = ac.currentTime;

    // rate limit rapid-fire sounds so spamming doesn't blow out the mix
    const minGap = this._minGapFor(name);
    if (minGap > 0) {
      const last = this.lastPlayed[name] || -1;
      if (now - last < minGap) return;
      this.lastPlayed[name] = now;
    }

    // voice cap
    if (this.activeVoices >= MAX_VOICES) return;

    this._resume();

    const volume = opts.volume !== undefined ? opts.volume : 1;
    const pitch = opts.pitch !== undefined ? opts.pitch : 1;

    // positional: attenuate by distance to camera + simple stereo pan
    let outBus = this.sfxBus;
    if (opts.position && this.ctx && this.ctx.camera) {
      const cam = this.ctx.camera.position;
      const p = opts.position;
      const dx = p.x - cam.x, dy = p.y - cam.y, dz = p.z - cam.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const atten = 1 / (1 + dist * 0.045);
      if (atten < 0.02) return; // inaudible, skip entirely
      const pan = this._panFor(dx, dz);
      outBus = this._positionalBus(pan, atten);
    }

    try {
      synth(outBus, volume, pitch, now);
    } catch (e) {
      // a synth failure must never break the game
    }
  }

  startAmbience() {
    if (!this.ready || this.ambience) return;
    this._resume();
    const ac = this.audioCtx;
    const t = ac.currentTime;

    const nodes = {};
    const gains = {};

    // --- low wind: looped noise through a slowly-LFO'd lowpass ---
    const windSrc = ac.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;
    windSrc.playbackRate.value = 0.35;

    const windFilter = ac.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 320;
    windFilter.Q.value = 1.2;

    const windGain = ac.createGain();
    windGain.gain.value = 0.10;

    // slow LFO modulating wind filter cutoff + gain swell
    const windLfo = ac.createOscillator();
    windLfo.type = 'sine';
    windLfo.frequency.value = 0.07;
    const windLfoGain = ac.createGain();
    windLfoGain.gain.value = 160;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(windFilter.frequency);

    const windLfo2 = ac.createOscillator();
    windLfo2.type = 'sine';
    windLfo2.frequency.value = 0.043;
    const windLfo2Gain = ac.createGain();
    windLfo2Gain.gain.value = 0.045;
    windLfo2.connect(windLfo2Gain);
    windLfo2Gain.connect(windGain.gain);

    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(this.ambientBus);

    // --- rain hiss: looped noise, bandpass high, gentle ---
    const rainSrc = ac.createBufferSource();
    rainSrc.buffer = this.noiseBuffer;
    rainSrc.loop = true;
    rainSrc.playbackRate.value = 0.9;

    const rainFilter = ac.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 4200;
    rainFilter.Q.value = 0.5;

    const rainGain = ac.createGain();
    rainGain.gain.value = 0.02; // grows with storm level

    rainSrc.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(this.ambientBus);

    // --- deep drone chord: two detuned saws through a lowpass ---
    const droneFilter = ac.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 240;
    droneFilter.Q.value = 0.8;

    const droneGain = ac.createGain();
    droneGain.gain.value = 0.0;
    droneGain.gain.setValueAtTime(0.0, t);
    droneGain.gain.linearRampToValueAtTime(0.05, t + 4.0); // slow fade in

    const droneA = ac.createOscillator();
    droneA.type = 'sawtooth';
    droneA.frequency.value = 55; // A1
    const droneB = ac.createOscillator();
    droneB.type = 'sawtooth';
    droneB.frequency.value = 55.7; // detuned
    const droneC = ac.createOscillator();
    droneC.type = 'sawtooth';
    droneC.frequency.value = 82.4; // E2, fifth for depth
    const droneCGain = ac.createGain();
    droneCGain.gain.value = 0.5;

    droneA.connect(droneFilter);
    droneB.connect(droneFilter);
    droneC.connect(droneCGain);
    droneCGain.connect(droneFilter);
    droneFilter.connect(droneGain);
    droneGain.connect(this.ambientBus);

    // slow shimmer on the drone filter
    const droneLfo = ac.createOscillator();
    droneLfo.type = 'sine';
    droneLfo.frequency.value = 0.031;
    const droneLfoGain = ac.createGain();
    droneLfoGain.gain.value = 90;
    droneLfo.connect(droneLfoGain);
    droneLfoGain.connect(droneFilter.frequency);

    windSrc.start(t);
    windLfo.start(t);
    windLfo2.start(t);
    rainSrc.start(t);
    droneA.start(t);
    droneB.start(t);
    droneC.start(t);
    droneLfo.start(t);

    nodes.windSrc = windSrc; nodes.windLfo = windLfo; nodes.windLfo2 = windLfo2;
    nodes.rainSrc = rainSrc; nodes.droneA = droneA; nodes.droneB = droneB;
    nodes.droneC = droneC; nodes.droneLfo = droneLfo;
    nodes.windFilter = windFilter; nodes.rainFilter = rainFilter;
    gains.windGain = windGain; gains.rainGain = rainGain; gains.droneGain = droneGain;

    // occasional distant rumble
    this.rumbleTimer = setInterval(() => {
      if (!this.ready || !this.ambience) return;
      if (Math.random() < 0.55) this._distantRumble();
    }, 9000);

    this.ambience = { nodes, gains };
  }

  stopAmbience() {
    if (!this.ambience) return;
    const ac = this.audioCtx;
    const t = ac.currentTime;
    const { nodes, gains } = this.ambience;

    // fade out then stop
    try {
      gains.windGain.gain.cancelScheduledValues(t);
      gains.rainGain.gain.cancelScheduledValues(t);
      gains.droneGain.gain.cancelScheduledValues(t);
      gains.windGain.gain.setValueAtTime(gains.windGain.gain.value, t);
      gains.rainGain.gain.setValueAtTime(gains.rainGain.gain.value, t);
      gains.droneGain.gain.setValueAtTime(gains.droneGain.gain.value, t);
      gains.windGain.gain.linearRampToValueAtTime(0, t + 1.2);
      gains.rainGain.gain.linearRampToValueAtTime(0, t + 1.2);
      gains.droneGain.gain.linearRampToValueAtTime(0, t + 1.2);
    } catch (e) { /* ignore */ }

    const stopAt = t + 1.3;
    for (const key of ['windSrc', 'windLfo', 'windLfo2', 'rainSrc', 'droneA', 'droneB', 'droneC', 'droneLfo']) {
      try { nodes[key].stop(stopAt); } catch (e) { /* ignore */ }
    }

    if (this.rumbleTimer) {
      clearInterval(this.rumbleTimer);
      this.rumbleTimer = null;
    }
    this.ambience = null;
  }

  setStorm(level) {
    this.stormLevel = Math.max(0, Math.min(1, level || 0));
    if (!this.ready || !this.ambience) return;
    const t = this.audioCtx.currentTime;
    const { gains, nodes } = this.ambience;
    try {
      // rain hiss grows strongly with storm
      gains.rainGain.gain.setTargetAtTime(0.02 + this.stormLevel * 0.10, t, 1.5);
      // wind gets louder and brighter
      gains.windGain.gain.setTargetAtTime(0.10 + this.stormLevel * 0.10, t, 1.5);
      nodes.windFilter.frequency.setTargetAtTime(320 + this.stormLevel * 500, t, 1.5);
      // drone swells a touch
      gains.droneGain.gain.setTargetAtTime(0.05 + this.stormLevel * 0.03, t, 2.0);
    } catch (e) { /* ignore */ }
  }

  setMasterVolume(v) {
    this.masterVolume = Math.max(0, Math.min(1, v));
    if (this.ready && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.audioCtx.currentTime, 0.05);
    }
  }

  playMusicSting(kind) {
    if (!this.ready) return;
    this._resume();
    const ac = this.audioCtx;
    const t = ac.currentTime + 0.02;
    try {
      if (kind === 'waveStart') this._stingWaveStart(t);
      else if (kind === 'boss') this._stingBoss(t);
      else if (kind === 'victory') this._stingVictory(t);
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // Internals: buffers, buses, voice tracking
  // ------------------------------------------------------------------

  _makeNoiseBuffer(ac, seconds) {
    const len = Math.floor(ac.sampleRate * seconds);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  _makeImpulse(ac, seconds) {
    const len = Math.floor(ac.sampleRate * seconds);
    const buf = ac.createBuffer(2, len, ac.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        // decaying noise with a slight early-reflection character
        const t = i / len;
        const decay = Math.pow(1 - t, 2.6);
        data[i] = (Math.random() * 2 - 1) * decay;
      }
      // a few discrete early reflections for a "hall of stone" feel
      const taps = [0.011, 0.023, 0.041, 0.067, 0.093];
      for (let k = 0; k < taps.length; k++) {
        const idx = Math.floor(taps[k] * ac.sampleRate) + (ch * 37);
        if (idx < len) data[idx] += (0.5 - k * 0.08) * (ch === 0 ? 1 : -1);
      }
    }
    return buf;
  }

  // simple stereo pan from a world-space offset relative to camera
  _panFor(dx, dz) {
    // camera forward is roughly -Z rotated by yaw; use a crude screen-right axis
    const cam = this.ctx.camera;
    const yaw = cam.rotation ? cam.rotation.y : 0;
    // right vector in world space for yaw around Y
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const lateral = dx * rx + dz * rz;
    const dist = Math.sqrt(dx * dx + dz * dz) + 0.001;
    return Math.max(-0.85, Math.min(0.85, lateral / (dist + 6)));
  }

  _positionalBus(pan, atten) {
    const ac = this.audioCtx;
    const g = ac.createGain();
    g.gain.value = atten;
    if (ac.createStereoPanner) {
      const p = ac.createStereoPanner();
      p.pan.value = pan;
      g.connect(p);
      p.connect(this.sfxBus);
    } else {
      g.connect(this.sfxBus);
    }
    // auto-disconnect after a while (voices are short)
    const cleanup = () => { try { g.disconnect(); } catch (e) {} };
    setTimeout(cleanup, 6000);
    return g;
  }

  _minGapFor(name) {
    switch (name) {
      case 'footstep': return 0.12;
      case 'hammerSpin': return 0.10;
      case 'swing': return 0.08;
      case 'hit': return 0.03;
      case 'enemyHurt': return 0.05;
      case 'lightning': return 0.05;
      case 'uiClick': return 0.05;
      default: return 0;
    }
  }

  _trackVoice(sources, endTime) {
    this.activeVoices++;
    const done = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    };
    const timer = setTimeout(() => {
      done();
      const i = this.voiceCleanup.indexOf(timer);
      if (i >= 0) this.voiceCleanup.splice(i, 1);
    }, Math.max(50, (endTime - this.audioCtx.currentTime) * 1000 + 200));
    this.voiceCleanup.push(timer);
    // safety: if sources exist, also free on their end
    if (sources && sources.length) {
      let freed = false;
      const last = sources[sources.length - 1];
      last.onended = () => {
        if (!freed) { freed = true; done(); clearTimeout(timer); }
      };
    }
  }

  // ------------------------------------------------------------------
  // Synth helpers
  // ------------------------------------------------------------------

  // create a noise source from the cached buffer with random offset
  _noise(dest, { rate = 1, loop = false } = {}) {
    const ac = this.audioCtx;
    const src = ac.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = rate;
    src.loop = loop;
    src.connect(dest);
    return src;
  }

  _noiseBurst(dest, t, dur, { rate = 1, attack = 0.002 } = {}) {
    const src = this._noise(dest, { rate });
    const offset = Math.random() * (NOISE_SECONDS - dur - 0.05);
    src.start(t, Math.max(0, offset));
    src.stop(t + dur);
    return src;
  }

  _env(param, t, peak, attack, decay, sustainLevel = 0, sustainTime = 0, release = 0.01) {
    param.setValueAtTime(0.0001, t);
    param.linearRampToValueAtTime(peak, t + attack);
    if (sustainLevel > 0) {
      param.linearRampToValueAtTime(sustainLevel * peak, t + attack + sustainTime);
      param.setValueAtTime(sustainLevel * peak, t + attack + sustainTime);
      param.exponentialRampToValueAtTime(0.0001, t + attack + sustainTime + release);
    } else {
      param.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    }
  }

  _osc(type, freq, dest, t, dur) {
    const ac = this.audioCtx;
    const o = ac.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.connect(dest);
    o.start(t);
    o.stop(t + dur);
    return o;
  }

  _gain(dest, value = 1) {
    const g = this.audioCtx.createGain();
    g.gain.value = value;
    g.connect(dest);
    return g;
  }

  _filter(type, freq, q, dest) {
    const f = this.audioCtx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.connect(dest);
    return f;
  }

  // ------------------------------------------------------------------
  // SFX synths — each: (dest, volume, pitch, t)
  // ------------------------------------------------------------------

  synSwing(dest, vol, pitch, t) {
    // whoosh: bandpassed noise with a sweeping center frequency
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.5 * vol, 0.04, 0.22);

    const bp = this.audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(400 * pitch, t);
    bp.frequency.exponentialRampToValueAtTime(1800 * pitch, t + 0.14);
    bp.frequency.exponentialRampToValueAtTime(500 * pitch, t + 0.28);
    bp.connect(g);

    const src = this._noiseBurst(bp, t, 0.32, { rate: 1.1 * pitch });
    // subtle doppler-ish tonal component
    const o = this._osc('sine', 220 * pitch, this._gain(dest, 0.05 * vol), t, 0.2);
    o.frequency.exponentialRampToValueAtTime(90 * pitch, t + 0.2);
    this._trackVoice([src], t + 0.35);
  }

  synHit(dest, vol, pitch, t) {
    // meaty thud (low sine drop) + crack (short bright noise)
    const thudG = this.audioCtx.createGain();
    thudG.connect(dest);
    this._env(thudG.gain, t, 0.8 * vol, 0.003, 0.16);
    const thud = this._osc('sine', 160 * pitch, thudG, t, 0.2);
    thud.frequency.exponentialRampToValueAtTime(55 * pitch, t + 0.14);

    const crackG = this.audioCtx.createGain();
    crackG.connect(dest);
    this._env(crackG.gain, t, 0.45 * vol, 0.001, 0.07);
    const hp = this._filter('highpass', 1400, 0.8, crackG);
    const src = this._noiseBurst(hp, t, 0.09, { rate: 1.3 });

    // mid body
    const bodyG = this.audioCtx.createGain();
    bodyG.connect(dest);
    this._env(bodyG.gain, t, 0.3 * vol, 0.002, 0.1);
    const bp = this._filter('bandpass', 700 * pitch, 1.2, bodyG);
    const src2 = this._noiseBurst(bp, t, 0.12, { rate: 1.0 });

    this._trackVoice([src, src2], t + 0.25);
  }

  synHeavyHit(dest, vol, pitch, t) {
    // deeper, longer version of hit with a distorted crunch
    const thudG = this.audioCtx.createGain();
    thudG.connect(dest);
    this._env(thudG.gain, t, 1.0 * vol, 0.004, 0.3);
    const thud = this._osc('sine', 120 * pitch, thudG, t, 0.35);
    thud.frequency.exponentialRampToValueAtTime(38 * pitch, t + 0.28);

    const crunchG = this.audioCtx.createGain();
    crunchG.connect(dest);
    this._env(crunchG.gain, t, 0.5 * vol, 0.002, 0.18);
    const lp = this._filter('lowpass', 900, 2.0, crunchG);
    const src = this._noiseBurst(lp, t, 0.2, { rate: 0.8 });

    const crackG = this.audioCtx.createGain();
    crackG.connect(dest);
    this._env(crackG.gain, t + 0.01, 0.4 * vol, 0.001, 0.09);
    const hp = this._filter('highpass', 2000, 0.7, crackG);
    const src2 = this._noiseBurst(hp, t + 0.01, 0.1, { rate: 1.5 });

    this._trackVoice([src, src2], t + 0.4);
  }

  synThunder(dest, vol, pitch, t) {
    // long rolling low noise with a crackle start
    const rollG = this.audioCtx.createGain();
    rollG.connect(dest);
    this._env(rollG.gain, t, 0.9 * vol, 0.05, 2.4);
    const lp = this._filter('lowpass', 220, 0.9, rollG);
    lp.frequency.setValueAtTime(400, t);
    lp.frequency.exponentialRampToValueAtTime(120, t + 2.2);
    const src = this._noiseBurst(lp, t, 2.6, { rate: 0.5, attack: 0.05 });

    // crackle start: rapid bright pops
    for (let i = 0; i < 5; i++) {
      const ct = t + i * 0.03 + Math.random() * 0.02;
      const cg = this.audioCtx.createGain();
      cg.connect(dest);
      this._env(cg.gain, ct, (0.35 - i * 0.05) * vol, 0.001, 0.05);
      const hp = this._filter('highpass', 2500 + Math.random() * 2000, 0.8, cg);
      this._noiseBurst(hp, ct, 0.06, { rate: 1.6 });
    }

    // sub rumble
    const subG = this.audioCtx.createGain();
    subG.connect(dest);
    this._env(subG.gain, t, 0.5 * vol, 0.1, 2.0);
    const sub = this._osc('sine', 45 * pitch, subG, t, 2.3);
    sub.frequency.exponentialRampToValueAtTime(30 * pitch, t + 2.0);

    this._trackVoice([src], t + 2.8);
  }

  synLightning(dest, vol, pitch, t) {
    // sharp crackle/zap: fast high noise bursts + descending zap tone
    for (let i = 0; i < 4; i++) {
      const ct = t + i * 0.025;
      const cg = this.audioCtx.createGain();
      cg.connect(dest);
      this._env(cg.gain, ct, (0.6 - i * 0.1) * vol, 0.001, 0.06);
      const bp = this._filter('bandpass', 3000 + Math.random() * 3500, 2.5, cg);
      this._noiseBurst(bp, ct, 0.07, { rate: 1.8 });
    }
    const zapG = this.audioCtx.createGain();
    zapG.connect(dest);
    this._env(zapG.gain, t, 0.4 * vol, 0.002, 0.25);
    const zap = this._osc('sawtooth', 2400 * pitch, zapG, t, 0.3);
    zap.frequency.exponentialRampToValueAtTime(180 * pitch, t + 0.22);
    const zapLp = this._filter('lowpass', 5000, 1.0, zapG);
    zap.disconnect();
    zap.connect(zapLp);

    this._trackVoice([], t + 0.4);
  }

  synThrow(dest, vol, pitch, t) {
    // whoosh + electrical hum
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.5 * vol, 0.03, 0.3);
    const bp = this._filter('bandpass', 600, 1.4, g);
    bp.frequency.setValueAtTime(500 * pitch, t);
    bp.frequency.exponentialRampToValueAtTime(2200 * pitch, t + 0.2);
    const src = this._noiseBurst(bp, t, 0.35, { rate: 1.2 });

    // electrical hum: square with vibrato-ish detune
    const humG = this.audioCtx.createGain();
    humG.connect(dest);
    this._env(humG.gain, t + 0.05, 0.18 * vol, 0.05, 0.4);
    const hum = this._osc('square', 110 * pitch, humG, t + 0.05, 0.5);
    hum.frequency.linearRampToValueAtTime(140 * pitch, t + 0.45);
    const humLp = this._filter('lowpass', 900, 1.5, humG);
    hum.disconnect();
    hum.connect(humLp);

    this._trackVoice([src], t + 0.6);
  }

  synHammerSpin(dest, vol, pitch, t) {
    // short electric hum pulse while the hammer flies
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.14 * vol, 0.02, 0.14);
    const o1 = this._osc('sawtooth', 320 * pitch, g, t, 0.18);
    o1.frequency.linearRampToValueAtTime(360 * pitch, t + 0.15);
    const o2 = this._osc('square', 96 * pitch, this._gain(dest, 0.05 * vol), t, 0.18);
    const lp = this._filter('lowpass', 1600, 1.2, g);
    o1.disconnect();
    o1.connect(lp);
    this._trackVoice([], t + 0.25);
  }

  synCatch(dest, vol, pitch, t) {
    // metallic clank (inharmonic partials) + zap
    const partials = [523, 787, 1174, 1567, 2093];
    for (let i = 0; i < partials.length; i++) {
      const pg = this.audioCtx.createGain();
      pg.connect(dest);
      const amp = (0.25 / (i + 1)) * vol;
      this._env(pg.gain, t, amp, 0.001, 0.25 - i * 0.03);
      this._osc('sine', partials[i] * pitch * (1 + (Math.random() - 0.5) * 0.01), pg, t, 0.3);
    }
    const zapG = this.audioCtx.createGain();
    zapG.connect(dest);
    this._env(zapG.gain, t + 0.02, 0.3 * vol, 0.002, 0.12);
    const hp = this._filter('highpass', 2500, 1.0, zapG);
    const src = this._noiseBurst(hp, t + 0.02, 0.14, { rate: 1.7 });
    this._trackVoice([src], t + 0.35);
  }

  synHurt(dest, vol, pitch, t) {
    // grunt-like low formant blip: saw through two bandpass "formants"
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.5 * vol, 0.01, 0.22);
    const o = this._osc('sawtooth', 130 * pitch, g, t, 0.28);
    o.frequency.exponentialRampToValueAtTime(95 * pitch, t + 0.22);
    const f1 = this._filter('bandpass', 500, 4, g);
    const f2 = this._filter('bandpass', 1200, 6, this._gain(g, 0.5));
    o.disconnect();
    o.connect(f1);
    o.connect(f2);
    this._trackVoice([], t + 0.35);
  }

  synEnemyHurt(dest, vol, pitch, t) {
    // shorter, colder variant of hurt
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.4 * vol, 0.005, 0.15);
    const o = this._osc('square', 180 * pitch, g, t, 0.18);
    o.frequency.exponentialRampToValueAtTime(120 * pitch, t + 0.14);
    const lp = this._filter('lowpass', 1200, 1.5, g);
    o.disconnect();
    o.connect(lp);
    const ng = this.audioCtx.createGain();
    ng.connect(dest);
    this._env(ng.gain, t, 0.2 * vol, 0.002, 0.08);
    const bp = this._filter('bandpass', 900 * pitch, 2, ng);
    const src = this._noiseBurst(bp, t, 0.1, { rate: 1.1 });
    this._trackVoice([src], t + 0.25);
  }

  synEnemyDie(dest, vol, pitch, t) {
    // descending groan + crumble noise
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.45 * vol, 0.02, 0.5);
    const o = this._osc('sawtooth', 220 * pitch, g, t, 0.6);
    o.frequency.exponentialRampToValueAtTime(60 * pitch, t + 0.5);
    const lp = this._filter('lowpass', 1000, 1.2, g);
    o.disconnect();
    o.connect(lp);

    const cg = this.audioCtx.createGain();
    cg.connect(dest);
    this._env(cg.gain, t + 0.15, 0.3 * vol, 0.05, 0.45);
    const lp2 = this._filter('lowpass', 700, 0.8, cg);
    const src = this._noiseBurst(lp2, t + 0.15, 0.55, { rate: 0.7 });
    this._trackVoice([src], t + 0.75);
  }

  synJump(dest, vol, pitch, t) {
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.3 * vol, 0.01, 0.15);
    const o = this._osc('sine', 180 * pitch, g, t, 0.18);
    o.frequency.exponentialRampToValueAtTime(320 * pitch, t + 0.14);
    this._trackVoice([], t + 0.25);
  }

  synLand(dest, vol, pitch, t) {
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.55 * vol, 0.003, 0.14);
    const o = this._osc('sine', 110 * pitch, g, t, 0.16);
    o.frequency.exponentialRampToValueAtTime(50 * pitch, t + 0.12);
    const ng = this.audioCtx.createGain();
    ng.connect(dest);
    this._env(ng.gain, t, 0.25 * vol, 0.002, 0.1);
    const lp = this._filter('lowpass', 500, 0.8, ng);
    const src = this._noiseBurst(lp, t, 0.12, { rate: 0.8 });
    this._trackVoice([src], t + 0.25);
  }

  synSlam(dest, vol, pitch, t) {
    // huge boom + debris scatter
    const boomG = this.audioCtx.createGain();
    boomG.connect(dest);
    this._env(boomG.gain, t, 1.0 * vol, 0.005, 0.9);
    const boom = this._osc('sine', 90 * pitch, boomG, t, 1.0);
    boom.frequency.exponentialRampToValueAtTime(28 * pitch, t + 0.8);

    const subG = this.audioCtx.createGain();
    subG.connect(dest);
    this._env(subG.gain, t, 0.6 * vol, 0.01, 1.2);
    const sub = this._osc('sine', 42 * pitch, subG, t, 1.3);

    const crashG = this.audioCtx.createGain();
    crashG.connect(dest);
    this._env(crashG.gain, t, 0.5 * vol, 0.004, 0.5);
    const lp = this._filter('lowpass', 1200, 0.9, crashG);
    lp.frequency.setValueAtTime(3000, t);
    lp.frequency.exponentialRampToValueAtTime(300, t + 0.5);
    const src = this._noiseBurst(lp, t, 0.6, { rate: 1.0 });

    // debris ticks
    for (let i = 0; i < 6; i++) {
      const dt2 = t + 0.15 + Math.random() * 0.6;
      const dg = this.audioCtx.createGain();
      dg.connect(dest);
      this._env(dg.gain, dt2, 0.12 * vol, 0.001, 0.05);
      const bp = this._filter('bandpass', 800 + Math.random() * 2500, 3, dg);
      this._noiseBurst(bp, dt2, 0.06, { rate: 1.2 });
    }
    this._trackVoice([src], t + 1.4);
  }

  synPickup(dest, vol, pitch, t) {
    // sparkly arpeggio: quick ascending sine/triangle notes
    const notes = [660, 880, 1108, 1318, 1760];
    notes.forEach((f, i) => {
      const nt = t + i * 0.06;
      const g = this.audioCtx.createGain();
      g.connect(dest);
      this._env(g.gain, nt, 0.22 * vol, 0.005, 0.25);
      this._osc('triangle', f * pitch, g, nt, 0.3);
      // shimmer octave
      const g2 = this.audioCtx.createGain();
      g2.connect(dest);
      this._env(g2.gain, nt, 0.07 * vol, 0.005, 0.15);
      this._osc('sine', f * 2 * pitch, g2, nt, 0.2);
    });
    this._trackVoice([], t + 0.7);
  }

  synHeal(dest, vol, pitch, t) {
    // soft chime: two gentle bell partials
    const notes = [523.25, 659.25, 784];
    notes.forEach((f, i) => {
      const nt = t + i * 0.12;
      const g = this.audioCtx.createGain();
      g.connect(dest);
      this._env(g.gain, nt, 0.18 * vol, 0.01, 0.8);
      this._osc('sine', f * pitch, g, nt, 0.9);
      const g2 = this.audioCtx.createGain();
      g2.connect(dest);
      this._env(g2.gain, nt, 0.05 * vol, 0.01, 0.4);
      this._osc('sine', f * 2.76 * pitch, g2, nt, 0.5);
    });
    this._trackVoice([], t + 1.4);
  }

  synDodge(dest, vol, pitch, t) {
    // quick airy whoosh
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.35 * vol, 0.02, 0.14);
    const bp = this._filter('bandpass', 900, 1.2, g);
    bp.frequency.setValueAtTime(1400 * pitch, t);
    bp.frequency.exponentialRampToValueAtTime(400 * pitch, t + 0.16);
    const src = this._noiseBurst(bp, t, 0.2, { rate: 1.4 });
    this._trackVoice([src], t + 0.25);
  }

  synFootstep(dest, vol, pitch, t) {
    // soft thud, randomized
    const r = 0.9 + Math.random() * 0.25;
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.22 * vol * r, 0.002, 0.07);
    const o = this._osc('sine', 95 * pitch * r, g, t, 0.09);
    o.frequency.exponentialRampToValueAtTime(55 * pitch, t + 0.07);
    const ng = this.audioCtx.createGain();
    ng.connect(dest);
    this._env(ng.gain, t, 0.1 * vol * r, 0.001, 0.05);
    const lp = this._filter('lowpass', 700 + Math.random() * 400, 0.8, ng);
    const src = this._noiseBurst(lp, t, 0.06, { rate: 0.9 + Math.random() * 0.3 });
    this._trackVoice([src], t + 0.15);
  }

  synWolfHowl(dest, vol, pitch, t) {
    // sine glide with vibrato
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.35 * vol, 0.15, 0.9, 0.8, 0.5, 0.35);
    const o = this._osc('sine', 380 * pitch, g, t, 1.6);
    o.frequency.setValueAtTime(380 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(560 * pitch, t + 0.35);
    o.frequency.setValueAtTime(560 * pitch, t + 0.9);
    o.frequency.exponentialRampToValueAtTime(300 * pitch, t + 1.5);
    // vibrato
    const lfo = this.audioCtx.createOscillator();
    lfo.frequency.value = 5.5;
    const lfoG = this.audioCtx.createGain();
    lfoG.gain.value = 12;
    lfo.connect(lfoG);
    lfoG.connect(o.frequency);
    lfo.start(t);
    lfo.stop(t + 1.6);
    // breath noise layer
    const ng = this.audioCtx.createGain();
    ng.connect(dest);
    this._env(ng.gain, t, 0.06 * vol, 0.2, 1.0, 0.7, 0.4, 0.3);
    const bp = this._filter('bandpass', 900, 2, ng);
    const src = this._noiseBurst(bp, t, 1.5, { rate: 0.8 });
    this._trackVoice([src], t + 1.7);
  }

  synGiantRoar(dest, vol, pitch, t) {
    // low growl: saw + AM growl modulation
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.6 * vol, 0.08, 0.9, 0.75, 0.5, 0.3);
    const o = this._osc('sawtooth', 75 * pitch, g, t, 1.4);
    o.frequency.setValueAtTime(75 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(55 * pitch, t + 1.2);
    const lp = this._filter('lowpass', 500, 1.5, g);
    o.disconnect();
    o.connect(lp);
    // growl AM
    const am = this.audioCtx.createOscillator();
    am.type = 'square';
    am.frequency.value = 23;
    const amG = this.audioCtx.createGain();
    amG.gain.value = 0.35;
    am.connect(amG);
    amG.connect(g.gain);
    am.start(t);
    am.stop(t + 1.4);
    // rumble noise
    const ng = this.audioCtx.createGain();
    ng.connect(dest);
    this._env(ng.gain, t, 0.25 * vol, 0.1, 1.0, 0.7, 0.4, 0.3);
    const lp2 = this._filter('lowpass', 250, 0.8, ng);
    const src = this._noiseBurst(lp2, t, 1.3, { rate: 0.5 });
    this._trackVoice([src], t + 1.5);
  }

  synBossRoar(dest, vol, pitch, t) {
    // very low layered growl — three detuned oscillators + heavy AM + sub
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.8 * vol, 0.15, 1.6, 0.8, 1.0, 0.5);
    const freqs = [42, 43.5, 63];
    const oscs = [];
    for (const f of freqs) {
      const o = this._osc('sawtooth', f * pitch, g, t, 2.2);
      o.frequency.setValueAtTime(f * pitch, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.7 * pitch, t + 2.0);
      oscs.push(o);
    }
    const lp = this._filter('lowpass', 380, 2.0, g);
    for (const o of oscs) { o.disconnect(); o.connect(lp); }
    // heavy AM growl
    const am = this.audioCtx.createOscillator();
    am.type = 'square';
    am.frequency.value = 14;
    const amG = this.audioCtx.createGain();
    amG.gain.value = 0.4;
    am.connect(amG);
    amG.connect(g.gain);
    am.start(t);
    am.stop(t + 2.2);
    // stone-rumble noise
    const ng = this.audioCtx.createGain();
    ng.connect(dest);
    this._env(ng.gain, t, 0.35 * vol, 0.15, 1.8, 0.7, 0.8, 0.5);
    const lp2 = this._filter('lowpass', 180, 0.9, ng);
    const src = this._noiseBurst(lp2, t, 2.1, { rate: 0.4 });
    this._trackVoice([src], t + 2.4);
  }

  synIceShatter(dest, vol, pitch, t) {
    // glassy noise: bright bandpassed bursts + high tinkling partials
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.5 * vol, 0.002, 0.3);
    const hp = this._filter('highpass', 3000, 0.8, g);
    const src = this._noiseBurst(hp, t, 0.35, { rate: 1.6 });
    // tinkle partials
    for (let i = 0; i < 5; i++) {
      const nt = t + 0.02 + Math.random() * 0.25;
      const f = 1800 + Math.random() * 3200;
      const tg = this.audioCtx.createGain();
      tg.connect(dest);
      this._env(tg.gain, nt, 0.1 * vol, 0.001, 0.12);
      this._osc('sine', f * pitch, tg, nt, 0.15);
    }
    // low crack body
    const bg = this.audioCtx.createGain();
    bg.connect(dest);
    this._env(bg.gain, t, 0.3 * vol, 0.002, 0.15);
    const bp = this._filter('bandpass', 600, 1.5, bg);
    const src2 = this._noiseBurst(bp, t, 0.18, { rate: 1.0 });
    this._trackVoice([src, src2], t + 0.45);
  }

  synRockImpact(dest, vol, pitch, t) {
    // stony crunch + thud
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.7 * vol, 0.003, 0.25);
    const o = this._osc('sine', 100 * pitch, g, t, 0.3);
    o.frequency.exponentialRampToValueAtTime(40 * pitch, t + 0.22);
    const cg = this.audioCtx.createGain();
    cg.connect(dest);
    this._env(cg.gain, t, 0.45 * vol, 0.002, 0.22);
    const bp = this._filter('bandpass', 450, 1.0, cg);
    bp.frequency.exponentialRampToValueAtTime(180, t + 0.2);
    const src = this._noiseBurst(bp, t, 0.25, { rate: 0.8 });
    // pebble scatter
    for (let i = 0; i < 4; i++) {
      const pt = t + 0.05 + Math.random() * 0.3;
      const pg = this.audioCtx.createGain();
      pg.connect(dest);
      this._env(pg.gain, pt, 0.08 * vol, 0.001, 0.04);
      const hp = this._filter('highpass', 2000, 1, pg);
      this._noiseBurst(hp, pt, 0.05, { rate: 1.4 });
    }
    this._trackVoice([src], t + 0.5);
  }

  synUltimate(dest, vol, pitch, t) {
    // rising charge (1.2 s) into a huge blast
    // charge: rising saw + noise swell
    const chG = this.audioCtx.createGain();
    chG.connect(dest);
    chG.gain.setValueAtTime(0.0001, t);
    chG.gain.exponentialRampToValueAtTime(0.4 * vol, t + 1.1);
    chG.gain.exponentialRampToValueAtTime(0.0001, t + 1.35);
    const ch = this._osc('sawtooth', 60 * pitch, chG, t, 1.35);
    ch.frequency.exponentialRampToValueAtTime(480 * pitch, t + 1.15);
    const chLp = this._filter('lowpass', 400, 1.5, chG);
    chLp.frequency.setValueAtTime(400, t);
    chLp.frequency.exponentialRampToValueAtTime(4000, t + 1.15);
    ch.disconnect();
    ch.connect(chLp);

    const nG = this.audioCtx.createGain();
    nG.connect(dest);
    nG.gain.setValueAtTime(0.0001, t);
    nG.gain.exponentialRampToValueAtTime(0.25 * vol, t + 1.1);
    nG.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
    const nBp = this._filter('bandpass', 800, 1.0, nG);
    nBp.frequency.setValueAtTime(600, t);
    nBp.frequency.exponentialRampToValueAtTime(6000, t + 1.15);
    const nSrc = this._noise(nBp, { rate: 1.2, loop: true });
    nSrc.start(t);
    nSrc.stop(t + 1.3);

    // blast at t+1.2
    const bt = t + 1.2;
    const bG = this.audioCtx.createGain();
    bG.connect(dest);
    this._env(bG.gain, bt, 1.0 * vol, 0.005, 1.4);
    const b = this._osc('sine', 80 * pitch, bG, bt, 1.5);
    b.frequency.exponentialRampToValueAtTime(26 * pitch, bt + 1.2);
    const bLp = this._filter('lowpass', 2500, 0.8, bG);
    bLp.frequency.setValueAtTime(2500, bt);
    bLp.frequency.exponentialRampToValueAtTime(200, bt + 1.2);
    const bSrc = this._noiseBurst(bLp, bt, 1.4, { rate: 0.7 });
    // electric crackle over the blast
    for (let i = 0; i < 6; i++) {
      const ct = bt + i * 0.04;
      const cg = this.audioCtx.createGain();
      cg.connect(dest);
      this._env(cg.gain, ct, 0.25 * vol, 0.001, 0.06);
      const hp = this._filter('highpass', 3000, 1, cg);
      this._noiseBurst(hp, ct, 0.06, { rate: 1.8 });
    }
    this._trackVoice([nSrc, bSrc], bt + 1.6);
  }

  synUIClick(dest, vol, pitch, t) {
    const g = this.audioCtx.createGain();
    g.connect(dest);
    this._env(g.gain, t, 0.25 * vol, 0.001, 0.05);
    this._osc('sine', 900 * pitch, g, t, 0.06);
    const g2 = this.audioCtx.createGain();
    g2.connect(dest);
    this._env(g2.gain, t, 0.1 * vol, 0.001, 0.03);
    this._osc('square', 1800 * pitch, g2, t, 0.04);
    this._trackVoice([], t + 0.1);
  }

  // ------------------------------------------------------------------
  // Distant rumble (ambience)
  // ------------------------------------------------------------------

  _distantRumble() {
    if (!this.ready || !this.ambientBus) return;
    const ac = this.audioCtx;
    const t = ac.currentTime + Math.random() * 2;
    try {
      const g = ac.createGain();
      g.connect(this.ambientBus);
      const stormBoost = 1 + this.stormLevel * 1.5;
      this._env(g.gain, t, 0.12 * stormBoost, 0.3, 2.5);
      const lp = this._filter('lowpass', 150, 0.7, g);
      lp.frequency.setValueAtTime(220, t);
      lp.frequency.exponentialRampToValueAtTime(80, t + 2.5);
      const src = this._noiseBurst(lp, t, 2.8, { rate: 0.35 });
      // faint crackle for closer strikes
      if (Math.random() < 0.4) {
        const cg = ac.createGain();
        cg.connect(this.ambientBus);
        this._env(cg.gain, t + 0.1, 0.05 * stormBoost, 0.01, 0.4);
        const hp = this._filter('highpass', 2000, 0.8, cg);
        this._noiseBurst(hp, t + 0.1, 0.5, { rate: 1.2 });
      }
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // Music stings
  // ------------------------------------------------------------------

  _stingWaveStart(t) {
    // horn: low brass-like saw stack with slow attack
    const notes = [110, 164.8, 220]; // A2, E3, A3
    notes.forEach((f, i) => {
      const g = this.audioCtx.createGain();
      g.connect(this.musicBus);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.16 / (i + 1), t + 0.6);
      g.gain.setValueAtTime(0.16 / (i + 1), t + 1.6);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
      const o = this._osc('sawtooth', f, g, t, 2.7);
      const lp = this._filter('lowpass', 900, 1.0, g);
      o.disconnect();
      o.connect(lp);
      // slight attack pitch scoop for brass feel
      o.frequency.setValueAtTime(f * 0.97, t);
      o.frequency.linearRampToValueAtTime(f, t + 0.25);
    });
    // timpani-ish thump under it
    const tg = this.audioCtx.createGain();
    tg.connect(this.musicBus);
    this._env(tg.gain, t, 0.4, 0.005, 0.5);
    const to = this._osc('sine', 82, tg, t, 0.6);
    to.frequency.exponentialRampToValueAtTime(50, t + 0.4);
  }

  _stingBoss(t) {
    // ominous low chords + drums
    const chords = [
      [55, 65.4, 82.4],   // A1, C2, E2 (dim-ish)
      [51.9, 62.2, 77.8], // tritone drop for dread
    ];
    chords.forEach((chord, ci) => {
      const ct = t + ci * 1.4;
      chord.forEach((f, i) => {
        const g = this.audioCtx.createGain();
        g.connect(this.musicBus);
        g.gain.setValueAtTime(0.0001, ct);
        g.gain.linearRampToValueAtTime(0.12 / (i + 1), ct + 0.3);
        g.gain.setValueAtTime(0.12 / (i + 1), ct + 1.0);
        g.gain.exponentialRampToValueAtTime(0.0001, ct + 1.5);
        const o = this._osc('sawtooth', f, g, ct, 1.6);
        const lp = this._filter('lowpass', 500, 1.2, g);
        o.disconnect();
        o.connect(lp);
      });
      // drum hits
      for (let d = 0; d < 3; d++) {
        const dt = ct + d * 0.45;
        const dg = this.audioCtx.createGain();
        dg.connect(this.musicBus);
        this._env(dg.gain, dt, 0.5, 0.003, 0.35);
        const doo = this._osc('sine', 70, dg, dt, 0.4);
        doo.frequency.exponentialRampToValueAtTime(38, dt + 0.3);
        const ng = this.audioCtx.createGain();
        ng.connect(this.musicBus);
        this._env(ng.gain, dt, 0.15, 0.001, 0.1);
        const lp = this._filter('lowpass', 400, 0.8, ng);
        this._noiseBurst(lp, dt, 0.12, { rate: 0.6 });
      }
    });
  }

  _stingVictory(t) {
    // major chord arpeggio, bright and uplifting
    const notes = [261.6, 329.6, 392.0, 523.3, 659.3, 784.0]; // C major up
    notes.forEach((f, i) => {
      const nt = t + i * 0.13;
      const g = this.audioCtx.createGain();
      g.connect(this.musicBus);
      this._env(g.gain, nt, 0.16, 0.01, 0.6);
      this._osc('triangle', f, g, nt, 0.7);
      const g2 = this.audioCtx.createGain();
      g2.connect(this.musicBus);
      this._env(g2.gain, nt, 0.06, 0.01, 0.4);
      this._osc('sine', f * 2, g2, nt, 0.5);
    });
    // final sustained chord
    const ft = t + notes.length * 0.13 + 0.1;
    [523.3, 659.3, 784.0].forEach((f) => {
      const g = this.audioCtx.createGain();
      g.connect(this.musicBus);
      g.gain.setValueAtTime(0.0001, ft);
      g.gain.linearRampToValueAtTime(0.1, ft + 0.08);
      g.gain.setValueAtTime(0.1, ft + 1.2);
      g.gain.exponentialRampToValueAtTime(0.0001, ft + 2.4);
      this._osc('triangle', f, g, ft, 2.5);
    });
  }
}