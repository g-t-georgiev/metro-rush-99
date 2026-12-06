import type { SoundBus, SoundDefinition, StationDefinition } from '@metro/content';
import { clamp } from '@metro/sim/engine/math';
import { MusicPlayer } from './music';
import { placeNode, PlayOptions, SoundHandle, SoundPlayer, SoundPlayerOptions, SoundPosition, SpatialOptions } from './soundPlayer';

/**
 * The moments the game makes a sound. A theme maps each cue to a sound
 * definition (`theme.sounds`), so the game asks for "horn", not for oscillators.
 * Anything that is not a cue is looked up as a sound id (a car's own engine).
 */
export const SoundCue = {
  Engine: 'engine',
  EngineHeavy: 'engine-heavy',
  Screech: 'screech',
  Scuff: 'scuff',
  Siren: 'siren',
  Impact: 'impact',
  ImpactHeavy: 'impact-heavy',
  Smash: 'smash',
  Splash: 'splash',
  TyreRoll: 'tyre-roll',
  TyreDirt: 'tyre-dirt',
  TyreWade: 'tyre-wade',
  RadioTune: 'radio-tune',
  Horn: 'horn',
  Checkpoint: 'checkpoint',
  Finish: 'finish',
} as const;
export type SoundCue = (typeof SoundCue)[keyof typeof SoundCue];

/** Finds the sound a cue (or sound id) plays; undefined leaves it silent. */
export type SoundResolver = (cue: string) => SoundDefinition | undefined;

/** The mixer's channels: the master plus one per bus (roadmap 4.5). */
export type MixerChannel = 'master' | SoundBus;
export const MIXER_CHANNELS: readonly MixerChannel[] = ['master', 'engines', 'sfx', 'sirens', 'ui', 'music'];

/** Master output level at a master volume of 1. */
const MASTER_GAIN = 0.28;
const BUSES: readonly SoundBus[] = ['engines', 'sfx', 'sirens', 'ui', 'music'];
/** Impacts above this intensity (0..1) crunch metal instead of thudding. */
const HEAVY_IMPACT = 0.38;

/** Surfaces the player's tyres can be on, as the physics names them. */
export type TyreSurface = 'asphalt' | 'sidewalk' | 'grass' | 'water';

/** What the player's own car sounds like this step. */
export interface DriveSound {
  /** Sound id (or cue) of the car's engine. */
  engine: string;
  /** 0 idle .. 1 redline. */
  rpm: number;
  throttle: number;
  /** m/s, unsigned. */
  speedMs: number;
  /** Sliding sideways (drift, handbrake). */
  skidding: boolean;
  surface: TyreSurface;
  /** Any wheel on the ground. */
  grounded: boolean;
}

/** The player's car parked or the game paused: idle engine, no tyres. */
export function idleDrive(engine: string): DriveSound {
  return { engine, rpm: 0.14, throttle: 0, speedMs: 0, skidding: false, surface: 'asphalt', grounded: true };
}

/**
 * A looping sound out in the world (another car's engine, a police siren),
 * placed each step. Emitters are matched by `key` from step to step.
 */
export interface SoundEmitter {
  key: string | number;
  /** Sound id or cue. */
  sound: string;
  x: number;
  y: number;
  z: number;
  params?: Record<string, number>;
  /** Play level; 1 by default. */
  gain?: number;
  /** How it fades with distance; read when the sound starts. */
  spatial?: SpatialOptions;
}

export interface AudioEngineOptions extends SoundPlayerOptions {
  /** Makes the context; defaults to the browser's AudioContext. */
  createContext?: () => AudioContext | null;
}

interface LiveEmitter {
  sound: string;
  handle: SoundHandle;
  seen: boolean;
}

/**
 * The game's audio: one AudioContext, a bus per mixer channel, the player's
 * driving loops (engine, tyre screech, rolling and surface noise), placed
 * loops out in the world (`updateEmitters`) and the radio (`MusicPlayer`).
 * What each cue sounds like comes from content through `resolve`. The
 * listener is the camera (`setListener`).
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private readonly buses = new Map<SoundBus, GainNode>();
  private player: SoundPlayer | null = null;
  private music: MusicPlayer | null = null;

  private engine: SoundHandle | null = null;
  private engineSound: string | null = null;
  private screech: SoundHandle | null = null;
  private scuff: SoundHandle | null = null;
  private roll: SoundHandle | null = null;
  private dirt: SoundHandle | null = null;
  private wade: SoundHandle | null = null;
  private readonly emitters = new Map<string | number, LiveEmitter>();

  public muted = false;
  private masterVolume = 1;
  private readonly busVolumes = new Map<SoundBus, number>();
  private station: StationDefinition | null = null;
  private musicIntensity = 0;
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
      master.gain.value = this.masterLevel();
      master.connect(ctx.destination);
      this.masterGain = master;
      for (const bus of BUSES) {
        const g = ctx.createGain();
        g.gain.value = this.busVolumes.get(bus) ?? 1;
        g.connect(master);
        this.buses.set(bus, g);
      }
      this.player = new SoundPlayer(ctx, (bus) => this.buses.get(bus) ?? master, this.options);
      const sounds = Object.values(SoundCue)
        .map((cue) => this.resolve(cue))
        .filter((s): s is SoundDefinition => !!s);
      void this.player.preload(sounds);

      this.screech = this.startLoop(SoundCue.Screech, { params: { level: 0 } });
      this.scuff = this.startLoop(SoundCue.Scuff, { params: { level: 0 } });
      this.roll = this.startLoop(SoundCue.TyreRoll, { params: { speed: 0, level: 0 } });
      this.dirt = this.startLoop(SoundCue.TyreDirt, { params: { speed: 0, level: 0 } });
      this.wade = this.startLoop(SoundCue.TyreWade, { params: { speed: 0, level: 0 } });
      this.music = new MusicPlayer(ctx, this.buses.get('music') ?? master, this.options.random);
      this.music.setStation(this.station);
      this.music.setIntensity(this.musicIntensity);
      this.initialized = true;
    } catch {
      // Ignore browser audio errors
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMaster();
  }

  /** A mixer channel's volume, 0..1 (all start at 1); kept until the context exists. */
  public setVolume(channel: MixerChannel, volume: number): void {
    const v = clamp(volume, 0, 1);
    if (channel === 'master') {
      this.masterVolume = v;
      this.applyMaster();
      return;
    }
    this.busVolumes.set(channel, v);
    const g = this.buses.get(channel);
    if (g && this.ctx) g.gain.setTargetAtTime(v, this.ctx.currentTime, 0.04);
  }

  /** Where the player hears from (the camera) and which way it faces. */
  public setListener(x: number, y: number, z: number, fx: number, fy: number, fz: number): void {
    const l = this.ctx?.listener;
    if (!l) return;
    const len = Math.hypot(fx, fy, fz) || 1;
    if (l.forwardX) {
      placeNode(l as unknown as PannerNode, x, y, z);
      l.forwardX.value = fx / len;
      l.forwardY.value = fy / len;
      l.forwardZ.value = fz / len;
      l.upX.value = 0;
      l.upY.value = 1;
      l.upZ.value = 0;
    } else {
      const legacy = l as unknown as {
        setPosition(x: number, y: number, z: number): void;
        setOrientation(fx: number, fy: number, fz: number, ux: number, uy: number, uz: number): void;
      };
      legacy.setPosition(x, y, z);
      legacy.setOrientation(fx / len, fy / len, fz / len, 0, 1, 0);
    }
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

  /** Feeds the player's car into its loops; call every step. */
  public update(drive: DriveSound): void {
    if (!this.initialized) return;

    if (drive.engine !== this.engineSound) {
      this.engine?.stop();
      this.engineSound = drive.engine;
      this.engine = this.startLoop(drive.engine, { params: { rpm: drive.rpm, throttle: drive.throttle } });
      // A car whose own engine sound is missing still sounds like a car.
      if (!this.engine && drive.engine !== SoundCue.Engine) {
        this.engine = this.startLoop(SoundCue.Engine, { params: { rpm: drive.rpm, throttle: drive.throttle } });
      }
    }
    this.engine?.setParam('rpm', drive.rpm);
    this.engine?.setParam('throttle', drive.throttle);

    const levels = tyreLevels(drive);
    const speed = drive.speedMs;
    this.screech?.setParam('level', levels.screech);
    this.scuff?.setParam('level', levels.scuff);
    this.roll?.setParam('speed', speed);
    this.roll?.setParam('level', levels.roll);
    this.dirt?.setParam('speed', speed);
    this.dirt?.setParam('level', levels.dirt);
    this.wade?.setParam('speed', speed);
    this.wade?.setParam('level', levels.wade);

    this.music?.update();
  }

  /**
   * Places this step's world loops. A key seen for the first time starts its
   * sound, one seen before moves, and one missing this step stops.
   */
  public updateEmitters(emitters: readonly SoundEmitter[]): void {
    if (!this.initialized) return;
    for (const live of this.emitters.values()) live.seen = false;
    for (const e of emitters) {
      let live = this.emitters.get(e.key);
      if (live && live.sound !== e.sound) {
        live.handle.stop();
        this.emitters.delete(e.key);
        live = undefined;
      }
      if (!live) {
        const handle = this.startLoop(e.sound, { position: { x: e.x, y: e.y, z: e.z }, params: e.params, gain: e.gain, spatial: e.spatial });
        if (!handle) continue;
        live = { sound: e.sound, handle, seen: true };
        this.emitters.set(e.key, live);
        continue;
      }
      live.seen = true;
      live.handle.setPosition(e.x, e.y, e.z);
      if (e.params) for (const name in e.params) live.handle.setParam(name, e.params[name]);
      if (e.gain !== undefined) live.handle.setGain(e.gain);
    }
    for (const [key, live] of this.emitters) {
      if (live.seen) continue;
      live.handle.stop();
      this.emitters.delete(key);
    }
  }

  /** How many world loops are playing. */
  public get emitterCount(): number {
    return this.emitters.size;
  }

  /**
   * A collision: a thud for a bump, a metal crunch for a real crash.
   * `intensity` 0..1 sets which and how loud; `at` places it in the world.
   */
  public playImpact(intensity: number, at?: SoundPosition): void {
    const heavy = intensity >= HEAVY_IMPACT;
    const cue = heavy ? SoundCue.ImpactHeavy : SoundCue.Impact;
    const options: PlayOptions = { gain: clamp(heavy ? intensity : intensity * 1.4, 0.08, heavy ? 0.9 : 0.55), position: at };
    if (!this.playCue(cue, options) && heavy) this.playCue(SoundCue.Impact, options);
  }

  /** A prop knocked flying (hydrant, crate, cone). */
  public playSmash(at?: SoundPosition): void {
    this.playCue(SoundCue.Smash, { position: at });
  }

  /** A car going into the water. */
  public playSplash(at?: SoundPosition): void {
    this.playCue(SoundCue.Splash, { position: at, spatial: { refDistance: 12 } });
  }

  /**
   * A car horn. `volume` 0..1, `pitch` 1 for a car (lower for a bus). Placed
   * at `at` when given; the player's own horn has none.
   */
  public playHorn(volume: number, pitch = 1, at?: SoundPosition): void {
    if (volume <= 0.01) return;
    this.playCue(SoundCue.Horn, { gain: clamp(volume, 0, 1), pitch, position: at, spatial: { refDistance: 10 } });
  }

  public playCheckpoint(isFinish = false): void {
    this.playCue(isFinish ? SoundCue.Finish : SoundCue.Checkpoint);
  }

  /** Tunes the radio (null turns it off), with a burst of static between stations. */
  public setStation(station: StationDefinition | null): void {
    const changed = (this.station?.id ?? null) !== (station?.id ?? null);
    this.station = station;
    if (!this.music) return;
    if (changed) this.playCue(SoundCue.RadioTune);
    this.music.setStation(station);
  }

  /** The station on air, or null. */
  public get currentStation(): StationDefinition | null {
    return this.station;
  }

  /** How driven the music is: 0 cruising .. 1 police chase. */
  public setMusicIntensity(intensity: number): void {
    this.musicIntensity = clamp(intensity, 0, 1);
    this.music?.setIntensity(this.musicIntensity);
  }

  public dispose(): void {
    this.music?.dispose();
    this.music = null;
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.player = null;
    this.engine = this.screech = this.scuff = this.roll = this.dirt = this.wade = null;
    this.engineSound = null;
    this.emitters.clear();
    this.buses.clear();
    this.initialized = false;
  }

  private masterLevel(): number {
    return this.muted ? 0 : MASTER_GAIN * this.masterVolume;
  }

  private applyMaster(): void {
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterLevel(), this.ctx.currentTime, 0.04);
    }
  }
}

/**
 * How loud each tyre loop is for a drive state, 0..1: a screech when sliding
 * on the road, a dry scuff when sliding on paving, a scrub on grass (louder
 * when sliding), a wash through water, and the hum of rolling on a hard surface.
 */
export function tyreLevels(drive: DriveSound): { screech: number; scuff: number; roll: number; dirt: number; wade: number } {
  if (!drive.grounded) return { screech: 0, scuff: 0, roll: 0, dirt: 0, wade: 0 };
  const moving = clamp(drive.speedMs / 6, 0, 1);
  const hard = drive.surface === 'asphalt' || drive.surface === 'sidewalk';
  return {
    screech: drive.surface === 'asphalt' && drive.skidding ? 1 : 0,
    scuff: drive.surface === 'sidewalk' && drive.skidding ? 1 : 0,
    roll: hard ? moving * (drive.surface === 'sidewalk' ? 1 : 0.7) : 0,
    dirt: drive.surface === 'grass' ? moving * (drive.skidding ? 1 : 0.6) : 0,
    wade: drive.surface === 'water' ? moving : 0,
  };
}

function defaultContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return AudioCtx ? new AudioCtx() : null;
}
