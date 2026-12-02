import type { SoundBus, SoundDefinition } from '@metro/content';
import { clamp } from './math';
import { PlayOptions, SoundHandle, SoundPlayer, SoundPlayerOptions } from './soundPlayer';

/**
 * The moments the game makes a sound. A theme maps each cue to a sound
 * definition (`theme.sounds`), so the game asks for "horn", not for oscillators.
 */
export const SoundCue = {
  Engine: 'engine',
  EngineHeavy: 'engine-heavy',
  Screech: 'screech',
  Siren: 'siren',
  Impact: 'impact',
  Horn: 'horn',
  Checkpoint: 'checkpoint',
  Finish: 'finish',
} as const;
export type SoundCue = (typeof SoundCue)[keyof typeof SoundCue];

/** Finds the sound a cue plays; undefined leaves the cue silent. */
export type SoundResolver = (cue: string) => SoundDefinition | undefined;

/** Master output level when not muted. */
const MASTER_GAIN = 0.28;
const BUSES: readonly SoundBus[] = ['engines', 'sfx', 'sirens', 'ui', 'music'];
/** Siren wail speed, rad/s of game time. */
const SIREN_WAIL_RATE = 5.2;

export interface AudioEngineOptions extends SoundPlayerOptions {
  /** Makes the context; defaults to the browser's AudioContext. */
  createContext?: () => AudioContext | null;
}

/**
 * The game's audio: one AudioContext, a bus per mixer channel, and the
 * driving loops (engine, tyre screech, siren) fed each frame. What each cue
 * sounds like comes from content through `resolve`.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private readonly buses = new Map<SoundBus, GainNode>();
  private player: SoundPlayer | null = null;

  private engine: SoundHandle | null = null;
  private engineCue: SoundCue | null = null;
  private screech: SoundHandle | null = null;
  private siren: SoundHandle | null = null;

  public muted = false;
  private initialized = false;

  constructor(
    private readonly resolve: SoundResolver = () => undefined,
    private readonly options: AudioEngineOptions = {},
  ) {}

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      const ctx = (this.options.createContext ?? defaultContext)();
      if (!ctx) return;
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : MASTER_GAIN;
      master.connect(ctx.destination);
      this.masterGain = master;
      for (const bus of BUSES) {
        const g = ctx.createGain();
        g.connect(master);
        this.buses.set(bus, g);
      }
      this.player = new SoundPlayer(ctx, (bus) => this.buses.get(bus) ?? master, this.options);
      const sounds = Object.values(SoundCue)
        .map((cue) => this.resolve(cue))
        .filter((s): s is SoundDefinition => !!s);
      void this.player.preload(sounds);

      this.screech = this.startLoop(SoundCue.Screech, { params: { level: 0 } });
      this.siren = this.startLoop(SoundCue.Siren, { params: { level: 0 } });
      this.initialized = true;
    } catch {
      // Ignore browser audio errors
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : MASTER_GAIN, this.ctx.currentTime, 0.04);
    }
  }

  /** A mixer channel's level, 0..1 (all start at 1). */
  public setBusGain(bus: SoundBus, gain: number): void {
    const g = this.buses.get(bus);
    if (g && this.ctx) g.gain.setTargetAtTime(clamp(gain, 0, 1), this.ctx.currentTime, 0.04);
  }

  /** Plays a cue's sound once; nothing when muted or the theme has no sound for it. */
  public playCue(cue: string, options?: PlayOptions): SoundHandle | null {
    if (!this.player || this.muted) return null;
    const sound = this.resolve(cue);
    return sound ? this.player.play(sound, options) : null;
  }

  /** Starts a cue's sound and hands back its handle; muting silences it through the master. */
  public startLoop(cue: string, options?: PlayOptions): SoundHandle | null {
    if (!this.player) return null;
    const sound = this.resolve(cue);
    return sound ? this.player.play(sound, options) : null;
  }

  public update(
    rpmNorm: number,
    throttle: number,
    isDrifting: boolean,
    isHeavyVehicle: boolean,
    policeChasing: boolean,
    elapsedTime: number,
  ): void {
    if (!this.initialized) return;

    const cue = isHeavyVehicle ? SoundCue.EngineHeavy : SoundCue.Engine;
    if (cue !== this.engineCue) {
      this.engine?.stop();
      this.engineCue = cue;
      this.engine = this.startLoop(cue, { params: { rpm: rpmNorm, throttle } });
    }
    this.engine?.setParam('rpm', rpmNorm);
    this.engine?.setParam('throttle', throttle);

    this.screech?.setParam('level', isDrifting ? 1 : 0);

    if (policeChasing) this.siren?.setParam('wail', Math.sin(elapsedTime * SIREN_WAIL_RATE));
    this.siren?.setParam('level', policeChasing ? 1 : 0);
  }

  /** A collision thud; `intensity` sets its loudness. */
  public playImpact(intensity: number): void {
    this.playCue(SoundCue.Impact, { gain: clamp(intensity, 0.08, 0.55) });
  }

  /**
   * A car horn. `volume` 0..1, `pitch` 1 for a car (lower for a bus), `pan`
   * -1 left .. 1 right.
   */
  public playHorn(volume: number, pitch = 1, pan = 0): void {
    if (volume <= 0.01) return;
    this.playCue(SoundCue.Horn, { gain: clamp(volume, 0, 1), pitch, pan });
  }

  public playCheckpoint(isFinish = false): void {
    this.playCue(isFinish ? SoundCue.Finish : SoundCue.Checkpoint);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.player = null;
    this.engine = this.screech = this.siren = null;
    this.engineCue = null;
    this.buses.clear();
    this.initialized = false;
  }
}

function defaultContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return AudioCtx ? new AudioCtx() : null;
}
