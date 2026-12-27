/**
 * Procedural hearth soundscape synthesized purely with the Web Audio API.
 * Layers: deep hearth rumble, lapping flame whoosh, stochastic wood crackle,
 * resonant wood pops, warm cabin reverb, and gusting alpine wind.
 */
export class FireplaceAudio {
  constructor() {
    this.ctx = null;
    this.enabled = false;
    this.volume = 0.72;
    this.initialized = false;

    this.masterGain = null;
    this.localOutGain = null;
    this.mediaStreamDest = null;
    this.analyser = null;
    this._analyserBuf = null;
    this.localMuted = false;
    this.reverbNode = null;
    this.reverbGain = null;

    this.rumbleGain = null;
    this.rumbleFilter = null;
    this.whooshGain = null;
    this.whooshFilter = null;
    this.windGain = null;
    this.windFilterA = null;
    this.windFilterB = null;

    this.burstNoiseBuffer = null;
    this.params = {
      rumbleGain: 0.34,
      whooshGain: 0.22,
      crackleRate: 5.2,
      popRate: 0.65,
      windGain: 0.05,
      windFreq: 340,
      windGustDepth: 0.22,
    };

    this._elapsed = 0;
    this._crackleAccum = 0;
    this._popAccum = 0;
    this._nextPopWait = 1.4;
  }

  _ensureGraph() {
    if (this.initialized) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    const ctx = this.ctx;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = 0;

    // Gentle cabin warmth compressor prevents sudden click-pop bursts from clipping
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 20;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.18;

    this.masterGain.connect(compressor);

    // Lightweight analyser for live signal diagnostics
    if (typeof ctx.createAnalyser === 'function') {
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this._analyserBuf = new Float32Array(this.analyser.fftSize);
      compressor.connect(this.analyser);
    }

    // Local speaker output (muted automatically while streaming wirelessly to TV)
    this.localOutGain = ctx.createGain();
    this.localOutGain.gain.value = this.localMuted ? 0 : 1;
    compressor.connect(this.localOutGain);
    this.localOutGain.connect(ctx.destination);

    // MediaStream tap for AirPlay / Remote Playback TV streaming
    if (typeof ctx.createMediaStreamDestination === 'function') {
      this.mediaStreamDest = ctx.createMediaStreamDestination();
      compressor.connect(this.mediaStreamDest);
    }

    // Subtle 0.36s wooden A-frame cabin impulse response reverb
    this.reverbNode = ctx.createConvolver();
    this.reverbNode.buffer = this._createCabinImpulse(0.36);
    this.reverbGain = ctx.createGain();
    this.reverbGain.gain.value = 0.24;
    this.reverbNode.connect(this.reverbGain);
    this.reverbGain.connect(this.masterGain);

    // Noise buffers (peak-normalized so rumble, flame whoosh, and wind sit clearly audible)
    const brownBuf = this._createBrownNoise(4.0);
    const pinkBuf = this._createPinkNoise(4.0);
    this.burstNoiseBuffer = this._createWhiteNoise(0.35);

    // 1. Hearth Rumble (low-passed Brownian noise tuned for laptop, phone, and TV speakers)
    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = brownBuf;
    rumbleSrc.loop = true;

    const rumbleLow = ctx.createBiquadFilter();
    rumbleLow.type = 'lowpass';
    rumbleLow.frequency.value = 145;
    rumbleLow.Q.value = 0.85;

    this.rumbleFilter = ctx.createBiquadFilter();
    this.rumbleFilter.type = 'peaking';
    this.rumbleFilter.frequency.value = 82;
    this.rumbleFilter.gain.value = 5.0;
    this.rumbleFilter.Q.value = 1.1;

    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = this.params.rumbleGain;

    rumbleSrc.connect(rumbleLow);
    rumbleLow.connect(this.rumbleFilter);
    this.rumbleFilter.connect(this.rumbleGain);
    this.rumbleGain.connect(this.masterGain);
    rumbleSrc.start();

    // 2. Flame Lapping / Whoosh (bandpassed pink noise)
    const whooshSrc = ctx.createBufferSource();
    whooshSrc.buffer = pinkBuf;
    whooshSrc.loop = true;

    this.whooshFilter = ctx.createBiquadFilter();
    this.whooshFilter.type = 'bandpass';
    this.whooshFilter.frequency.value = 265;
    this.whooshFilter.Q.value = 1.05;

    this.whooshGain = ctx.createGain();
    this.whooshGain.gain.value = this.params.whooshGain;

    whooshSrc.connect(this.whooshFilter);
    this.whooshFilter.connect(this.whooshGain);
    this.whooshGain.connect(this.masterGain);
    whooshSrc.start();

    // 3. Exterior Alpine Wind (dual sweeping bandpassed pink noise)
    const windSrcA = ctx.createBufferSource();
    windSrcA.buffer = pinkBuf;
    windSrcA.loop = true;

    this.windFilterA = ctx.createBiquadFilter();
    this.windFilterA.type = 'bandpass';
    this.windFilterA.frequency.value = 340;
    this.windFilterA.Q.value = 2.6;

    const windSrcB = ctx.createBufferSource();
    windSrcB.buffer = brownBuf;
    windSrcB.loop = true;

    this.windFilterB = ctx.createBiquadFilter();
    this.windFilterB.type = 'bandpass';
    this.windFilterB.frequency.value = 690;
    this.windFilterB.Q.value = 3.2;

    const windMixB = ctx.createGain();
    windMixB.gain.value = 0.42;

    this.windGain = ctx.createGain();
    this.windGain.gain.value = this.params.windGain;

    windSrcA.connect(this.windFilterA);
    this.windFilterA.connect(this.windGain);
    windSrcB.connect(this.windFilterB);
    this.windFilterB.connect(windMixB);
    windMixB.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrcA.start();
    windSrcB.start();

    this.initialized = true;
  }

  _createWhiteNoise(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  _createBrownNoise(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let last = 0;
      let maxAbs = 0.001;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        last = (last + 0.024 * white) / 1.024;
        data[i] = last;
        const a = Math.abs(last);
        if (a > maxAbs) maxAbs = a;
      }
      const norm = 0.85 / maxAbs;
      for (let i = 0; i < len; i++) {
        data[i] *= norm;
      }
    }
    return buf;
  }

  _createPinkNoise(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      let maxAbs = 0.001;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const s = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
        data[i] = s;
        const a = Math.abs(s);
        if (a > maxAbs) maxAbs = a;
        b6 = white * 0.115926;
      }
      const norm = 0.85 / maxAbs;
      for (let i = 0; i < len; i++) {
        data[i] *= norm;
      }
    }
    return buf;
  }

  _createCabinImpulse(seconds) {
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * seconds);
    const buf = this.ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, 2.7);
        const w = (Math.random() * 2 - 1) * env;
        // Warm low-pass damping mimics cedar timber walls
        lp = lp * 0.55 + w * 0.45;
        data[i] = lp * 0.72;
      }
    }
    return buf;
  }

  _setPlaybackAudioSession() {
    if (typeof navigator !== 'undefined' && 'audioSession' in navigator) {
      try {
        navigator.audioSession.type = 'playback';
      } catch {
        // Ignore browsers with read-only audioSession
      }
    }
  }

  ensureReadySync() {
    this._setPlaybackAudioSession();
    this._ensureGraph();
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.enabled = true;
    this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.18);
    return true;
  }

  async enable() {
    this._setPlaybackAudioSession();
    this._ensureGraph();
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.enabled = true;
    this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.22);
    return true;
  }

  disable() {
    this.enabled = false;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.16);
    }
  }

  async toggle() {
    if (this.enabled) {
      this.disable();
      return false;
    }
    return this.enable();
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, Number(val) || 0));
    if (this.enabled && this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.06);
    }
  }

  getMediaStream() {
    this._ensureGraph();
    return this.mediaStreamDest ? this.mediaStreamDest.stream : null;
  }

  setLocalOutputMuted(muted) {
    this.localMuted = Boolean(muted);
    if (!this.ctx || !this.localOutGain) return;
    this.localOutGain.gain.setTargetAtTime(this.localMuted ? 0 : 1, this.ctx.currentTime, 0.06);
  }

  getAudioMetrics() {
    let rms = 0;
    if (this.analyser && this._analyserBuf && this.ctx && this.ctx.state === 'running') {
      this.analyser.getFloatTimeDomainData(this._analyserBuf);
      let sum = 0;
      for (let i = 0; i < this._analyserBuf.length; i++) {
        sum += this._analyserBuf[i] * this._analyserBuf[i];
      }
      rms = Math.sqrt(sum / this._analyserBuf.length);
    }
    const audioTrack = this.mediaStreamDest ? this.mediaStreamDest.stream.getAudioTracks()[0] : null;
    return {
      state: this.ctx ? this.ctx.state : 'uninitialized',
      enabled: this.enabled,
      volume: this.volume,
      rms: Number(rms.toFixed(5)),
      localMuted: this.localMuted,
      hasMediaStream: Boolean(this.mediaStreamDest),
      audioTrackState: audioTrack ? audioTrack.readyState : 'none',
    };
  }

  setPresetParams(audioParams) {
    if (!audioParams) return;
    this.params.rumbleGain = audioParams.rumbleGain;
    this.params.whooshGain = audioParams.whooshGain;
    this.params.crackleRate = audioParams.crackleRate;
    this.params.popRate = audioParams.popRate;
    this.params.windGain = audioParams.windGain;
    this.params.windFreq = audioParams.windFreq;
    this.params.windGustDepth = audioParams.windGustDepth;
  }

  _playCrackle(intensity = 1) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = this.burstNoiseBuffer;
    const startOffset = Math.random() * 0.25;
    const duration = 0.002 + Math.random() * 0.006;

    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 2600 + Math.random() * 5200;
    hp.Q.value = 1.6 + Math.random() * 2.5;

    const gain = ctx.createGain();
    const peak = (0.10 + Math.random() * 0.24) * intensity;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.0008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    const panner = ctx.createStereoPanner();
    panner.pan.value = (Math.random() - 0.5) * 0.65;

    src.connect(hp);
    hp.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain);
    if (Math.random() < 0.45) {
      panner.connect(this.reverbNode);
    }

    src.onended = () => {
      src.disconnect();
      hp.disconnect();
      gain.disconnect();
      panner.disconnect();
    };
    src.start(now, startOffset, duration + 0.01);
  }

  _playWoodPop(intensity = 1) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Resonant woody pitch-drop body
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    const baseFreq = 260 + Math.random() * 260;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(68 + Math.random() * 42, now + 0.028);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.0001, now);
    oscGain.gain.exponentialRampToValueAtTime(0.22 * intensity, now + 0.0025);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);

    const panner = ctx.createStereoPanner();
    panner.pan.value = (Math.random() - 0.5) * 0.45;

    osc.connect(oscGain);
    oscGain.connect(panner);
    panner.connect(this.masterGain);
    panner.connect(this.reverbNode);
    osc.onended = () => {
      osc.disconnect();
      oscGain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.055);

    // Crisp dry snap transient
    const snap = ctx.createBufferSource();
    snap.buffer = this.burstNoiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1750 + Math.random() * 2600;
    bp.Q.value = 1.9;

    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.exponentialRampToValueAtTime(0.32 * intensity, now + 0.0012);
    snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.014);

    snap.connect(bp);
    bp.connect(snapGain);
    snapGain.connect(panner);
    snap.onended = () => {
      snap.disconnect();
      bp.disconnect();
      snapGain.disconnect();
      panner.disconnect();
    };
    snap.start(now, Math.random() * 0.2, 0.022);
  }

  triggerSparkBurst(intensity = 1) {
    if (!this.enabled || !this.ctx) return;
    this._playWoodPop(0.9 * intensity);
    const count = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < count; i++) {
      const delayMs = i * (18 + Math.random() * 35);
      setTimeout(() => {
        this._playCrackle((0.85 + Math.random() * 0.65) * intensity);
      }, delayMs);
    }
  }

  update(dt, stokeBoost = 0) {
    if (!this.initialized || !this.enabled || !this.ctx) return;
    this._elapsed += dt;
    const now = this.ctx.currentTime;
    const t = this._elapsed;

    // Gentle organic breathing on rumble & flames
    const rumbleBreath = 1 + 0.14 * Math.sin(t * 0.68) + 0.08 * Math.sin(t * 1.43);
    const whooshBreath = 1 + 0.22 * Math.sin(t * 1.12 + 0.8) + 0.14 * Math.sin(t * 2.7);
    const stokeMul = 1 + stokeBoost * 0.65;

    this.rumbleGain.gain.setTargetAtTime(this.params.rumbleGain * rumbleBreath * stokeMul, now, 0.09);
    this.whooshGain.gain.setTargetAtTime(this.params.whooshGain * whooshBreath * stokeMul, now, 0.08);
    this.whooshFilter.frequency.setTargetAtTime(
      235 + 75 * Math.sin(t * 0.9) + stokeBoost * 115,
      now,
      0.12
    );

    // Gusting exterior wind curves
    const gustSlow = 0.5 + 0.5 * Math.sin(t * 0.31 + Math.sin(t * 0.13) * 1.4);
    const gustMid = 0.5 + 0.5 * Math.sin(t * 0.77 + 2.1);
    const gustFactor = 1 - this.params.windGustDepth * 0.5 + this.params.windGustDepth * (0.65 * gustSlow + 0.35 * gustMid);

    this.windGain.gain.setTargetAtTime(this.params.windGain * gustFactor, now, 0.14);
    this.windFilterA.frequency.setTargetAtTime(
      this.params.windFreq * (0.78 + 0.42 * gustSlow),
      now,
      0.18
    );
    this.windFilterB.frequency.setTargetAtTime(
      this.params.windFreq * (1.72 + 0.55 * gustMid),
      now,
      0.22
    );

    // Stochastic Poisson crackle impulses
    const effectiveCrackle = this.params.crackleRate * (1 + stokeBoost * 1.8);
    this._crackleAccum += dt * effectiveCrackle;
    while (this._crackleAccum >= 1) {
      this._crackleAccum -= 1;
      if (Math.random() < 0.78) {
        this._playCrackle(0.65 + Math.random() * 0.75 + stokeBoost * 0.35);
      }
    }

    // Stochastic wood pops
    const popSpeed = Math.max(0.15, this.params.popRate * (1 + stokeBoost * 1.1));
    this._popAccum += dt * popSpeed;
    if (this._popAccum >= this._nextPopWait) {
      this._popAccum = 0;
      this._nextPopWait = 0.55 + Math.random() * 1.9;
      this._playWoodPop(0.55 + Math.random() * 0.65);
    }
  }
}
