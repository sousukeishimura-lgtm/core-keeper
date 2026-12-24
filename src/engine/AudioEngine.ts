import { BiomeId } from '../types/world';

type MusicThemeKey =
  | 'cavern_warm'
  | 'stone_mystery'
  | 'jade_organic'
  | 'sunken_crystal'
  | 'desert_tense'
  | 'void_frontier'
  | 'boss_battle';

interface MusicThemeSpec {
  stepMs: number;
  droneHz: number;
  droneFilterHz: number;
  droneGain: number;
  melodyWave: OscillatorType;
  bassWave: OscillatorType;
  melodyFilterHz: number;
  melodyDecaySec: number;
  melodyGain: number;
  bassGain: number;
  bellOvertoneRatio?: number;
  /** Positive Hz values or 0 for rest */
  melodyPattern: readonly number[];
  bassPattern: readonly number[];
}

const MUSIC_THEMES: Record<MusicThemeKey, MusicThemeSpec> = {
  // Primordial Dirt / Red Clay / Inner Chasm: warm calm pentatonic marimba/triangle
  cavern_warm: {
    stepMs: 560,
    droneHz: 55.0,
    droneFilterHz: 145,
    droneGain: 0.065,
    melodyWave: 'triangle',
    bassWave: 'sine',
    melodyFilterHz: 920,
    melodyDecaySec: 0.42,
    melodyGain: 0.15,
    bassGain: 0.12,
    melodyPattern: [220, 0, 261.63, 293.66, 0, 329.63, 293.66, 0, 220, 0, 392, 329.63, 0, 293.66, 261.63, 0],
    bassPattern: [110, 0, 0, 0, 130.81, 0, 0, 0, 98, 0, 0, 0, 110, 0, 0, 0],
  },
  // Ancient Stone / Great Barrier: mysterious minor arpeggio
  stone_mystery: {
    stepMs: 440,
    droneHz: 51.91,
    droneFilterHz: 165,
    droneGain: 0.075,
    melodyWave: 'triangle',
    bassWave: 'triangle',
    melodyFilterHz: 1150,
    melodyDecaySec: 0.34,
    melodyGain: 0.14,
    bassGain: 0.11,
    melodyPattern: [220, 261.63, 329.63, 311.13, 261.63, 0, 246.94, 293.66, 329.63, 392, 329.63, 0, 261.63, 246.94, 220, 0],
    bassPattern: [110, 0, 0, 110, 98, 0, 0, 0, 103.83, 0, 0, 0, 98, 0, 82.41, 0],
  },
  // Jade Forest: calm organic sine melody + soft ambient pad feel
  jade_organic: {
    stepMs: 600,
    droneHz: 65.41,
    droneFilterHz: 190,
    droneGain: 0.06,
    melodyWave: 'sine',
    bassWave: 'sine',
    melodyFilterHz: 1300,
    melodyDecaySec: 0.65,
    melodyGain: 0.14,
    bassGain: 0.1,
    melodyPattern: [293.66, 0, 369.99, 440, 0, 523.25, 440, 0, 392, 0, 329.63, 293.66, 0, 369.99, 329.63, 0],
    bassPattern: [146.83, 0, 0, 0, 130.81, 0, 0, 0, 110, 0, 0, 0, 130.81, 0, 0, 0],
  },
  // Sunken Sea: crystalline high bell tones
  sunken_crystal: {
    stepMs: 520,
    droneHz: 61.74,
    droneFilterHz: 175,
    droneGain: 0.06,
    melodyWave: 'sine',
    bassWave: 'sine',
    melodyFilterHz: 2400,
    melodyDecaySec: 0.78,
    melodyGain: 0.12,
    bassGain: 0.09,
    bellOvertoneRatio: 2.0,
    melodyPattern: [523.25, 0, 659.25, 783.99, 0, 987.77, 783.99, 0, 587.33, 0, 698.46, 880, 0, 783.99, 659.25, 0],
    bassPattern: [130.81, 0, 0, 0, 146.83, 0, 0, 0, 123.47, 0, 0, 0, 110, 0, 0, 0],
  },
  // Scorching Desert: tense Phrygian low pulse + dry pluck
  desert_tense: {
    stepMs: 360,
    droneHz: 61.74,
    droneFilterHz: 185,
    droneGain: 0.075,
    melodyWave: 'sawtooth',
    bassWave: 'triangle',
    melodyFilterHz: 760,
    melodyDecaySec: 0.22,
    melodyGain: 0.11,
    bassGain: 0.14,
    melodyPattern: [246.94, 261.63, 311.13, 0, 261.63, 246.94, 220, 0, 246.94, 261.63, 329.63, 311.13, 261.63, 0, 246.94, 0],
    bassPattern: [123.47, 0, 123.47, 130.81, 123.47, 0, 110, 0, 123.47, 0, 130.81, 0, 110, 0, 98, 0],
  },
  // Starlight Frontier / Fossil Passage / Void Reach: floating ominous synth arpeggio
  void_frontier: {
    stepMs: 410,
    droneHz: 46.25,
    droneFilterHz: 155,
    droneGain: 0.085,
    melodyWave: 'triangle',
    bassWave: 'sawtooth',
    melodyFilterHz: 1350,
    melodyDecaySec: 0.48,
    melodyGain: 0.13,
    bassGain: 0.09,
    bellOvertoneRatio: 1.5,
    melodyPattern: [277.18, 329.63, 415.3, 493.88, 0, 466.16, 415.3, 329.63, 277.18, 0, 369.99, 440, 554.37, 0, 493.88, 369.99],
    bassPattern: [92.5, 0, 0, 0, 103.83, 0, 0, 0, 82.41, 0, 0, 0, 87.31, 0, 0, 0],
  },
  // Boss Fight: driving fast tempo bass pulse + urgent minor/diminished arpeggio
  boss_battle: {
    stepMs: 185,
    droneHz: 55.0,
    droneFilterHz: 230,
    droneGain: 0.09,
    melodyWave: 'sawtooth',
    bassWave: 'sawtooth',
    melodyFilterHz: 1450,
    melodyDecaySec: 0.16,
    melodyGain: 0.13,
    bassGain: 0.16,
    melodyPattern: [220, 261.63, 311.13, 329.63, 311.13, 261.63, 246.94, 311.13, 220, 329.63, 392, 415.3, 392, 329.63, 311.13, 261.63],
    bassPattern: [110, 110, 0, 110, 130.81, 0, 110, 98, 110, 110, 0, 123.47, 130.81, 0, 116.54, 98],
  },
};

function resolveThemeKey(biomeId: BiomeId, isBossFight: boolean): MusicThemeKey {
  if (isBossFight) return 'boss_battle';
  switch (biomeId) {
    case 'primordial_dirt':
    case 'red_clay':
    case 'inner_chasm':
      return 'cavern_warm';
    case 'ancient_stone':
    case 'great_barrier':
      return 'stone_mystery';
    case 'jade_forest':
      return 'jade_organic';
    case 'sunken_sea':
      return 'sunken_crystal';
    case 'scorching_desert':
      return 'desert_tense';
    case 'starlight_frontier':
    case 'fossil_passage':
    case 'void_reach':
    default:
      return 'void_frontier';
  }
}

/**
 * Computes linear distance attenuation gain for spatial sound effects (Unit 14c P4-11).
 * Within refDistance returns 1.0; beyond maxDistance returns 0.0.
 */
export function computeSoundDistanceGain(
  dx: number,
  dy = 0,
  maxDistance = 24,
  refDistance = 3,
): number {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  const dist = Math.hypot(safeDx, safeDy);
  if (dist <= refDistance) return 1;
  if (dist >= maxDistance || maxDistance <= refDistance) return 0;
  return Math.max(0, Math.min(1, 1 - (dist - refDistance) / (maxDistance - refDistance)));
}

/**
 * Procedural Web Audio API synthesizer, dynamic biome/boss BGM sequencer & spatial panner
 * (zero external audio files). Automatically unlocks on first user gesture and mutes/pauses
 * when browser tab is hidden.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private droneOsc: OscillatorNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private wallBreakNoiseBuffer: AudioBuffer | null = null;
  private lastPlayTimes = new Map<string, number>();
  private muted = false;
  private tabHidden = typeof document !== 'undefined' ? document.hidden : false;
  private unlocked = false;

  // Procedural BGM scheduler state
  private currentBiomeId: BiomeId = 'primordial_dirt';
  private currentBossFight = false;
  private activeThemeKey: MusicThemeKey = 'cavern_warm';
  private bgmTimer: number | null = null;
  private bgmStepIndex = 0;

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
  }

  private handleVisibility = () => {
    this.tabHidden = document.hidden;
    this.applyGain();
    this.syncContextState();
    this.syncBgmScheduler();
  };

  private isContextSuspendedOrInterrupted(): boolean {
    if (!this.ctx) return false;
    const state = this.ctx.state as string;
    return state === 'suspended' || state === 'interrupted';
  }

  private syncContextState(): void {
    if (!this.ctx) return;
    const shouldSuspend = this.muted || this.tabHidden;
    if (shouldSuspend) {
      if (this.ctx.state === 'running') {
        void this.ctx.suspend().catch(() => {});
      }
    } else if (this.unlocked && this.isContextSuspendedOrInterrupted()) {
      void this.ctx.resume().catch(() => {});
    }
  }

  public unlock(): void {
    if (this.unlocked) {
      if (this.isContextSuspendedOrInterrupted() && this.ctx) {
        void this.ctx.resume().catch(() => {});
      }
      this.syncBgmScheduler();
      return;
    }
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      if (this.isContextSuspendedOrInterrupted()) {
        void this.ctx.resume().catch(() => {});
      }
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;
      this.masterGain.connect(this.ctx.destination);

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.value = this.muted || this.tabHidden ? 0 : 0.16;
      this.bgmGain.connect(this.masterGain);

      this.startSubterraneanDrone();
      this.wallBreakNoiseBuffer = this.buildWallBreakNoiseBuffer(this.ctx);
      this.unlocked = true;
      this.applyThemeDroneParams(MUSIC_THEMES[this.activeThemeKey]);
      this.applyGain();
      this.syncBgmScheduler();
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
    osc.frequency.value = 55;
    filter.type = 'lowpass';
    filter.frequency.value = 145;
    this.ambientGain.gain.value = 0.065;

    osc.connect(filter);
    filter.connect(this.ambientGain);
    this.ambientGain.connect(this.masterGain);
    osc.start();
  }

  private applyThemeDroneParams(spec: MusicThemeSpec): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.droneOsc) {
      this.droneOsc.frequency.setTargetAtTime(spec.droneHz, now, 0.28);
    }
    if (this.droneFilter) {
      this.droneFilter.frequency.setTargetAtTime(spec.droneFilterHz, now, 0.28);
    }
    if (this.ambientGain) {
      this.ambientGain.gain.setTargetAtTime(spec.droneGain, now, 0.28);
    }
  }

  public setMusicContext(biomeId: BiomeId, isBossFight: boolean): void {
    if (biomeId === this.currentBiomeId && isBossFight === this.currentBossFight) {
      return;
    }
    this.currentBiomeId = biomeId;
    this.currentBossFight = isBossFight;
    const nextTheme = resolveThemeKey(biomeId, isBossFight);
    if (nextTheme === this.activeThemeKey) {
      return;
    }
    this.activeThemeKey = nextTheme;
    this.bgmStepIndex = 0;
    this.applyThemeDroneParams(MUSIC_THEMES[nextTheme]);
    this.restartBgmScheduler();
  }

  private stopBgmTimer(): void {
    if (this.bgmTimer !== null) {
      window.clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  private restartBgmScheduler(): void {
    this.stopBgmTimer();
    this.syncBgmScheduler();
  }

  private syncBgmScheduler(): void {
    const shouldRun = this.unlocked && !this.muted && !this.tabHidden && this.ctx !== null;
    if (!shouldRun) {
      this.stopBgmTimer();
      return;
    }
    if (this.bgmTimer !== null || typeof window === 'undefined') {
      return;
    }
    const spec = MUSIC_THEMES[this.activeThemeKey];
    this.bgmTimer = window.setInterval(() => {
      this.triggerBgmStep();
    }, spec.stepMs);
  }

  private triggerBgmStep(): void {
    if (!this.ctx || !this.bgmGain || this.muted || this.tabHidden) return;
    if (this.ctx.state !== 'running') return;

    const spec = MUSIC_THEMES[this.activeThemeKey];
    const now = this.ctx.currentTime;
    const idx = this.bgmStepIndex++;

    const melFreq = spec.melodyPattern[idx % spec.melodyPattern.length];
    if (melFreq > 0) {
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      osc.type = spec.melodyWave;
      osc.frequency.setValueAtTime(melFreq, now);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(spec.melodyFilterHz, now);

      const attack = this.activeThemeKey === 'boss_battle' ? 0.008 : 0.02;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(spec.melodyGain, now + attack);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + attack + spec.melodyDecaySec);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.bgmGain);
      this.bindAutoDisconnect(osc, [osc, filter, gain]);
      osc.start(now);
      osc.stop(now + attack + spec.melodyDecaySec + 0.03);

      // Subtle harmonic bell overtone for sunken sea / starlight void themes
      if (spec.bellOvertoneRatio) {
        const overOsc = this.ctx.createOscillator();
        const overGain = this.ctx.createGain();
        overOsc.type = 'sine';
        overOsc.frequency.setValueAtTime(melFreq * spec.bellOvertoneRatio, now);
        overGain.gain.setValueAtTime(0.0001, now);
        overGain.gain.linearRampToValueAtTime(spec.melodyGain * 0.35, now + 0.015);
        overGain.gain.exponentialRampToValueAtTime(0.0006, now + spec.melodyDecaySec * 0.85);
        overOsc.connect(overGain);
        overGain.connect(this.bgmGain);
        this.bindAutoDisconnect(overOsc, [overOsc, overGain]);
        overOsc.start(now);
        overOsc.stop(now + spec.melodyDecaySec * 0.9);
      }
    }

    const bassFreq = spec.bassPattern[idx % spec.bassPattern.length];
    if (bassFreq > 0) {
      const bassOsc = this.ctx.createOscillator();
      const bassFilter = this.ctx.createBiquadFilter();
      const bassGain = this.ctx.createGain();
      bassOsc.type = spec.bassWave;
      bassOsc.frequency.setValueAtTime(bassFreq, now);

      bassFilter.type = 'lowpass';
      bassFilter.frequency.setValueAtTime(this.activeThemeKey === 'boss_battle' ? 320 : 210, now);

      const bassDur = Math.min(0.45, (spec.stepMs / 1000) * 1.15);
      bassGain.gain.setValueAtTime(0.0001, now);
      bassGain.gain.linearRampToValueAtTime(spec.bassGain, now + 0.012);
      bassGain.gain.exponentialRampToValueAtTime(0.0008, now + bassDur);

      bassOsc.connect(bassFilter);
      bassFilter.connect(bassGain);
      bassGain.connect(this.bgmGain);
      this.bindAutoDisconnect(bassOsc, [bassOsc, bassFilter, bassGain]);
      bassOsc.start(now);
      bassOsc.stop(now + bassDur + 0.03);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain();
    this.syncContextState();
    this.syncBgmScheduler();
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private applyGain(): void {
    if (!this.masterGain || !this.ctx) return;
    const silent = this.muted || this.tabHidden;
    const target = silent ? 0 : 0.42;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.04);
    if (this.bgmGain) {
      this.bgmGain.gain.setTargetAtTime(silent ? 0 : 0.16, this.ctx.currentTime, 0.08);
    }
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
        if (node === this.masterGain || node === this.bgmGain) continue;
        try {
          node.disconnect();
        } catch {
          // ignore already-disconnected nodes
        }
      }
    };
  }

  public playDash(): void {
    if (!this.canPlay('dash', 80) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    if (!this.wallBreakNoiseBuffer) {
      this.wallBreakNoiseBuffer = this.buildWallBreakNoiseBuffer(this.ctx);
    }
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.wallBreakNoiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.4, now);
    filter.frequency.setValueAtTime(1650, now);
    filter.frequency.exponentialRampToValueAtTime(340, now + 0.14);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    this.bindAutoDisconnect(noise, [noise, filter, gain]);
    noise.start(now);

    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.12);
    oscGain.gain.setValueAtTime(0.11, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(oscGain);
    oscGain.connect(this.masterGain);
    this.bindAutoDisconnect(osc, [osc, oscGain]);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playMineHit(pitch: number, resisted: boolean, relX = 0, relY = 0): void {
    const distGain = computeSoundDistanceGain(relX, relY);
    if (distGain <= 0.001) return;
    if (!this.canPlay('mineHit', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const jitter = 0.94 + Math.random() * 0.12;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = resisted ? 'triangle' : 'square';
    osc.frequency.setValueAtTime((resisted ? 520 : 190) * pitch * jitter, now);
    osc.frequency.exponentialRampToValueAtTime((resisted ? 340 : 68) * pitch, now + 0.09);

    gain.gain.setValueAtTime((resisted ? 0.16 : 0.22) * distGain, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);

    osc.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(osc, [osc, gain, dest]);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playWallBreak(pitch: number, relX = 0, relY = 0): void {
    const distGain = computeSoundDistanceGain(relX, relY);
    if (distGain <= 0.001) return;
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
    gain.gain.setValueAtTime(0.32 * distGain, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(noise, [noise, filter, gain, dest]);
    noise.start(now);
  }

  public playPlaceBlock(isTorch = false, relX = 0, relY = 0): void {
    const distGain = computeSoundDistanceGain(relX, relY);
    if (distGain <= 0.001) return;
    if (!this.canPlay('placeBlock', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = isTorch ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(isTorch ? 420 : 140, now);
    osc.frequency.exponentialRampToValueAtTime(isTorch ? 680 : 95, now + 0.08);
    gain.gain.setValueAtTime(0.22 * distGain, now);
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

  public playSwordSwing(relX = 0, relY = 0): void {
    const distGain = computeSoundDistanceGain(relX, relY);
    if (distGain <= 0.001) return;
    if (!this.canPlay('swordSwing', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.09);
    gain.gain.setValueAtTime(0.16 * distGain, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain);
    gain.connect(dest);
    this.bindAutoDisconnect(osc, [osc, gain, dest]);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playEnemyHit(isCrit: boolean, relX = 0, relY = 0): void {
    const distGain = computeSoundDistanceGain(relX, relY);
    if (distGain <= 0.001) return;
    if (!this.canPlay('enemyHit', 35) || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const dest = this.createPanner(relX);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isCrit ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(isCrit ? 620 : 280, now);
    osc.frequency.exponentialRampToValueAtTime(isCrit ? 220 : 95, now + 0.11);
    gain.gain.setValueAtTime((isCrit ? 0.24 : 0.18) * distGain, now);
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
    this.stopBgmTimer();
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
    if (this.bgmGain) {
      try {
        this.bgmGain.disconnect();
      } catch {
        // ignore
      }
      this.bgmGain = null;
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
