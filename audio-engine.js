/**
 * 原生 Web Audio API 音訊合成引擎（純 ESM）
 * 支援：木魚（playMuyu）、磬聲（playQing）、遠寺雨聲（'rain'）、低頻頌缽（'bowl'）
 */

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.ambientMode = 'off'; // 'off' | 'rain' | 'bowl'
    this.ambientNodes = null;
    this.sfxEnabled = true;
  }

  /** 確保 AudioContext 已建立並於使用者手勢後喚醒 */
  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setSfxEnabled(enabled) {
    this.sfxEnabled = Boolean(enabled);
  }

  isSfxEnabled() {
    return this.sfxEnabled;
  }

  /** 合成溫潤木魚聲 */
  playMuyu() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.085);

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(860, now);
    osc2.frequency.exponentialRampToValueAtTime(410, now + 0.05);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(620, now);
    filter.Q.setValueAtTime(2.6, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + 0.16);
    osc2.stop(now + 0.16);
  }

  /** 合成銅磬清鳴聲（段落／圓滿提醒） */
  playQing() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const partials = [
      { freq: 528, amp: 0.16, dur: 2.8 },
      { freq: 1056, amp: 0.07, dur: 2.0 },
      { freq: 1584, amp: 0.035, dur: 1.4 }
    ];

    partials.forEach((p) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.freq, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(p.amp, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + p.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + p.dur + 0.05);
    });
  }

  getAmbientMode() {
    return this.ambientMode;
  }

  /**
   * 切換環境音：'off' | 'rain' | 'bowl'
   */
  setAmbient(mode) {
    const validMode = mode === 'rain' || mode === 'bowl' ? mode : 'off';
    if (validMode === this.ambientMode && (validMode === 'off' || this.ambientNodes)) {
      return this.ambientMode;
    }

    this.stopAmbient();
    this.ambientMode = validMode;

    if (validMode === 'off') {
      return this.ambientMode;
    }

    const ctx = this.ensureContext();
    if (!ctx) {
      this.ambientMode = 'off';
      return this.ambientMode;
    }

    if (validMode === 'rain') {
      this.ambientNodes = this._startRain(ctx);
    } else if (validMode === 'bowl') {
      this.ambientNodes = this._startBowl(ctx);
    }

    return this.ambientMode;
  }

  stopAmbient() {
    if (!this.ambientNodes || !this.ctx) {
      this.ambientNodes = null;
      return;
    }
    const { masterGain, stopFn } = this.ambientNodes;
    const now = this.ctx.currentTime;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(masterGain.gain.value, 0.0001), now);
      masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.45);
      window.setTimeout(() => {
        try {
          stopFn();
        } catch {
          // 忽略已停止的節點
        }
      }, 520);
    } catch {
      try {
        stopFn();
      } catch {
        // 忽略
      }
    }
    this.ambientNodes = null;
  }

  _startRain(ctx) {
    const bufferSize = ctx.sampleRate * 3;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // 柔和粉紅／褐噪聲模擬遠寺雨聲
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.04 * white) / 1.04;
      lastOut = data[i];
      data[i] *= 2.8;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.setValueAtTime(950, ctx.currentTime);

    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.setValueAtTime(160, ctx.currentTime);

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(0.12, ctx.currentTime);
    lfoGain.gain.setValueAtTime(0.04, ctx.currentTime);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    masterGain.gain.linearRampToValueAtTime(0.18, ctx.currentTime + 1.2);

    lfo.connect(lfoGain);
    lfoGain.connect(masterGain.gain);

    source.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(masterGain);
    masterGain.connect(ctx.destination);

    source.start();
    lfo.start();

    return {
      masterGain,
      stopFn: () => {
        source.stop();
        lfo.stop();
        source.disconnect();
        lfo.disconnect();
        masterGain.disconnect();
      }
    };
  }

  _startBowl(ctx) {
    const now = ctx.currentTime;
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.12, now + 1.4);

    // 低頻頌缽泛音共振（110Hz 基音 + 微微拍頻）
    const oscSpecs = [
      { freq: 110, gain: 0.45 },
      { freq: 111.6, gain: 0.25 },
      { freq: 220, gain: 0.14 },
      { freq: 330.8, gain: 0.06 }
    ];

    const oscs = oscSpecs.map((spec) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(spec.freq, now);
      g.gain.setValueAtTime(spec.gain, now);
      osc.connect(g);
      g.connect(masterGain);
      osc.start(now);
      return osc;
    });

    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(0.18, now);
    lfoGain.gain.setValueAtTime(0.03, now);
    lfo.connect(lfoGain);
    lfoGain.connect(masterGain.gain);
    lfo.start(now);

    masterGain.connect(ctx.destination);

    return {
      masterGain,
      stopFn: () => {
        oscs.forEach((o) => {
          o.stop();
          o.disconnect();
        });
        lfo.stop();
        lfo.disconnect();
        masterGain.disconnect();
      }
    };
  }
}
