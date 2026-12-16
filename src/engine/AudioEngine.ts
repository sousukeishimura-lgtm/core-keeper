/**
 * Procedural Web Audio API synthesizer & spatial panner (zero external audio files).
 * Automatically unlocks on first user gesture and mutes when browser tab is hidden.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private droneOsc: OscillatorNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private wallBreakNoiseBuffer: AudioBuffer | null = null;
  private lastPlayTimes = new Map<string, number>();
  private muted = false;
  private tabHidden = false;
  private unlocked = false;

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
  }

  private handleVisibility = () => {
    this.tabHidden = document.hidden;
    this.applyGain();
  };

  public unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;
      this.masterGain.connect(this.ctx.destination);

      this.startSubterraneanDrone();
      this.wallBreakNoiseBuffer = this.buildWallBreakNoiseBuffer(this.ctx);
      this.unlocked = true;
      this.applyGain();
    } catch {
      // Audio unavailable in headless or restricted context
    }
  }

  private buildWallBreakNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.18));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.35));
    }
    return buffer;
  }

  private canPlay(soundKey: string, cooldownMs = 35): boolean {
    if (!this.ctx || !this.masterGain || this.muted || this.tabHidden) return false;
    if (this.ctx.state !== 'running') return false;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const prevMs = this.lastPlayTimes.get(soundKey);
    if (prevMs !== undefined && nowMs - prevMs < cooldownMs) {
      return false;
    }
    this.lastPlayTimes.set(soundKey, nowMs);
    return true;
  }

  private startSubterraneanDrone(): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    this.ambientGain = this.ctx.createGain();
    this.droneOsc = osc;
    this.droneFilter = filter;

    osc.type = 'triangle';
    osc.frequency.value = 54;
    filter.type = 'lowpass';
    filter.frequency.value = 140;
    this.ambientGain.gain.value = 0.08;

    osc.connect(filter);
    filter.connect(this.ambientGain);
    this.ambientGain.connect(this.masterGain);
    osc.start();
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private applyGain(): void {
    if (!this.masterGain || !this.ctx) return;
    const target = this.muted || this.tabHidden ? 0 : 0.42;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
  }

  private createPanner(panX: number): AudioNode {
    if (!this.ctx || !this.masterGain) throw new Error('Audio not initialized');
    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.85, Math.min(0.85, panX * 0.14));
      panner.connect(this.masterGain);
      return panner;
    }
    return this.masterGain;
  }

  private bindAutoDisconnect(source: AudioScheduledSourceNode, nodes: AudioNode[]): void {
    source.onended = () => {
      for (const node of nodes) {
        if (node === this.masterGain) continue;
        try {
          node.disconnect();
        } catch {
          // ignore already-disconnected nodes
        }
      }
    };
  }

  public playMineHit(pitch: number, resisted: boolean, relX = 0): void {
    if (!this.canPlay('mineHit', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const jitter = 0.94 + Math.random() * 0.12;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = resisted ? 'triangle' : 'square';
    osc.frequency.setValueAtTime((resisted ? 520 : 190) * pitch * jitter, now);
    osc.frequency.exponentialRampToValueAtTime((resisted ? 340 : 68) * pitch, now + 0.09);

    gain.gain.setValueAtTime(resisted ? 0.16 : 0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);

    osc.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(osc, [osc, gain, dest]);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playWallBreak(pitch: number, relX = 0): void {
    if (!this.canPlay('wallBreak', 40) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);

    if (!this.wallBreakNoiseBuffer) {
      this.wallBreakNoiseBuffer = this.buildWallBreakNoiseBuffer(this.ctx);
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.wallBreakNoiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(750 * pitch, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.17);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(noise, [noise, filter, gain, dest]);
    noise.start(now);
  }

  public playPlaceBlock(isTorch = false, relX = 0): void {
    if (!this.canPlay('placeBlock', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = isTorch ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(isTorch ? 420 : 140, now);
    osc.frequency.exponentialRampToValueAtTime(isTorch ? 680 : 95, now + 0.08);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(osc, [osc, gain, dest]);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  public playPickup(): void {
    if (!this.canPlay('pickup', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now);
    osc.frequency.setValueAtTime(880, now + 0.055);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.masterGain);
    this.bindAutoDisconnect(osc, [osc, gain]);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playFootstep(): void {
    if (!this.canPlay('footstep', 50) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92 + Math.random() * 24, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.04);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
    osc.connect(gain);
    gain.connect(this.masterGain);
    this.bindAutoDisconnect(osc, [osc, gain]);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  public playSwordSwing(relX = 0): void {
    if (!this.canPlay('swordSwing', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.09);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(osc, [osc, gain, dest]);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playEnemyHit(isCrit: boolean, relX = 0): void {
    if (!this.canPlay('enemyHit', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isCrit ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(isCrit ? 620 : 280, now);
    osc.frequency.exponentialRampToValueAtTime(isCrit ? 220 : 95, now + 0.11);
    gain.gain.setValueAtTime(isCrit ? 0.24 : 0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(osc, [osc, gain, dest]);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  public playShieldBlock(): void {
    if (!this.canPlay('shieldBlock', 40) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(310, now + 0.14);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.masterGain);
    this.bindAutoDisconnect(osc, [osc, gain]);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playPlayerHurt(): void {
    if (!this.canPlay('playerHurt', 45) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(58, now + 0.18);
    gain.gain.setValueAtTime(0.26, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(gain);
    gain.connect(this.masterGain);
    this.bindAutoDisconnect(osc, [osc, gain]);
    osc.start(now);
    osc.stop(now + 0.21);
  }

  public playBossRoar(): void {
    if (!this.canPlay('bossRoar', 120) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(44, now + 0.42);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    osc.connect(gain);
    gain.connect(this.masterGain);
    this.bindAutoDisconnect(osc, [osc, gain]);
    osc.start(now);
    osc.stop(now + 0.46);
  }

  public playCraftChime(): void {
    if (!this.canPlay('craftChime', 45) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.055);
      gain.gain.setValueAtTime(0.14, now + i * 0.055);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.16);
      osc.connect(gain);
      gain.connect(this.masterGain);
      this.bindAutoDisconnect(osc, [osc, gain]);
      osc.start(now + i * 0.055);
      osc.stop(now + i * 0.055 + 0.17);
    });
  }

  public playCoreAwaken(): void {
    if (!this.canPlay('coreAwaken', 120) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const notes = [261.63, 392.0, 523.25, 783.99];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.09);
      gain.gain.setValueAtTime(0.2, now + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.09 + 0.45);
      osc.connect(gain);
      gain.connect(this.masterGain);
      this.bindAutoDisconnect(osc, [osc, gain]);
      osc.start(now + i * 0.09);
      osc.stop(now + i * 0.09 + 0.46);
    });
  }

  public dispose(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
    if (this.droneOsc) {
      try {
        this.droneOsc.stop();
        this.droneOsc.disconnect();
      } catch {
        // ignore
      }
      this.droneOsc = null;
    }
    if (this.droneFilter) {
      try {
        this.droneFilter.disconnect();
      } catch {
        // ignore
      }
      this.droneFilter = null;
    }
    if (this.ambientGain) {
      try {
        this.ambientGain.disconnect();
      } catch {
        // ignore
      }
      this.ambientGain = null;
    }
    if (this.masterGain) {
      try {
        this.masterGain.disconnect();
      } catch {
        // ignore
      }
      this.masterGain = null;
    }
    this.wallBreakNoiseBuffer = null;
    this.lastPlayTimes.clear();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.unlocked = false;
  }
}
