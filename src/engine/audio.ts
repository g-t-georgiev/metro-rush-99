import { SoundBus, SoundDefinition, StationDefinition, SURFACE_MATERIAL_SPECS, SurfaceMaterialID } from '@metro/content';
import { clamp } from '@metro/sim/engine/math';
import type { AcousticEnvironmentState } from '@metro/sim/game/acousticQuery';
import {
  AudioCameraPerspective,
  CameraPerspectiveEq,
  computeMultiRpmMix,
  computePerspectiveEq,
  computePerWheelAcoustics,
  createEmptyWheelMix,
  DynamicAudioGraph,
  engineProfileForSound,
  hasFullWebAudioDsp,
  MultiRpmMix,
  OverrunAndShiftController,
  PerWheelAcousticMix,
  WheelAudioSample,
} from './dynamicAudioDsp';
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
  Nitro: 'nitro',
  NitroStart: 'nitro-start',
  NitroEnd: 'nitro-end',
  Slipstream: 'slipstream',
  RadioTune: 'radio-tune',
  PoliceRadio: 'police-radio',
  Spotted: 'spotted',
  RaceOn: 'race-on',
  Horn: 'horn',
  Checkpoint: 'checkpoint',
  Finish: 'finish',
  Missed: 'missed',
} as const;
export type SoundCue = (typeof SoundCue)[keyof typeof SoundCue];

/** Finds the sound a cue (or sound id) plays; undefined leaves it silent. */
export type SoundResolver = (cue: string) => SoundDefinition | undefined;

/** The mixer's channels: the master plus one per bus (roadmap 4.5). */
export type MixerChannel = 'master' | SoundBus;
export const MIXER_CHANNELS: readonly MixerChannel[] = ['master', 'engines', 'sfx', 'sirens', 'ui', 'music', 'voice'];

/** Master output level at a master volume of 1. */
const MASTER_GAIN = 0.28;
const BUSES: readonly SoundBus[] = ['engines', 'sfx', 'sirens', 'ui', 'music', 'voice'];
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
  /** Nitro is burning; left out when nobody drives, which ends it without a sound. */
  nitro?: boolean;
  /** How much a car ahead pulls it along, 0..1. */
  tow?: number;
  /** Sliding sideways (drift, handbrake). */
  skidding: boolean;
  surface: TyreSurface;
  /** Any wheel on the ground. */
  grounded: boolean;
  /** Peak longitudinal wheelspin/lockup ratio (0..1) across grounded wheels. */
  slipRatio?: number;
  /** Peak lateral cornering slip angle (rad) across grounded wheels. */
  slipAngleRad?: number;
  /** Dominant surface material ID under driven/loaded wheels. */
  wheelSurfaceId?: SurfaceMaterialID;
  /** Rumble-strip / kerb excitation intensity (0..1). */
  kerbIntensity?: number;
  /** Guardrail / metal barrier scrape intensity (0..1). */
  scrapeIntensity?: number;
  /** Step delta in seconds for overrun/transient scheduling. */
  dt?: number;
  /** Active gear label ('R', 'N', '1'..'5', 'M1'..'M5') for shift clunk & backfire detection. */
  gear?: string;
  /** Camera perspective driving interior muffling, gear whine boost & stereo wheel width. */
  cameraMode?: AudioCameraPerspective;
  /** Optional garage upgrade tier (0..3) affecting boost & exhaust presence. */
  upgradeLevel?: number;
  /** Drivetrain layout shaping transmission/differential whine character. */
  drivetrain?: 'FWD' | 'RWD' | 'AWD';
  /** Tunnel, bridge, or skyscraper canyon spatial reflection state. */
  acoustics?: AcousticEnvironmentState;
  /** Per-wheel slip/load/surface samples for stereo L/R tire acoustics. */
  wheelTelemetry?: readonly WheelAudioSample[];
  /** Callback invoked when combustion backfire fires so VFX can emit synchronized exhaust flames. */
  onExhaustFlame?: (intensity: number) => void;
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
  /** Enables or forces the Phase 8 Web Audio DSP graph when supported (default: auto-detect context nodes). */
  enableDynamicDsp?: boolean;
  /** How much sound the browser keeps ready, s; left out: the least it can do. */
  bufferSec?: number;
  /** How far ahead the radio plans its notes, s. */
  musicAheadSec?: number;
  /** The echo between walls; left out: the usual one, all the time. */
  hall?: { sec: number; from: number };
}

export interface AudioDspSnapshot {
  mix: MultiRpmMix;
  perspective: CameraPerspectiveEq;
  acoustics: AcousticEnvironmentState;
  wheelMix: PerWheelAcousticMix;
}

const DEFAULT_ACOUSTICS: AcousticEnvironmentState = {
  kind: 'open',
  reverbWet: 0.04,
  earlyDelayMs: 48,
  dampingHz: 4600,
  wallDensity: 0,
};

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
  private nitro: SoundHandle | null = null;
  private nitroOn = false;
  private wind: SoundHandle | null = null;
  private dirt: SoundHandle | null = null;
  private wade: SoundHandle | null = null;
  private readonly emitters = new Map<string | number, LiveEmitter>();

  public muted = false;
  private masterVolume = 1;
  private readonly busVolumes = new Map<SoundBus, number>();
  private station: StationDefinition | null = null;
  private musicIntensity = 0;
  private musicShare = 1;
  private initialized = false;
  private kerbCooldown = 0;
  private kerbLeftCooldown = 0;
  private kerbRightCooldown = 0;
  private pebbleCooldown = 0;
  private scrapeCooldown = 0;
  private rewindActive = false;
  private prevRpmForLoad = 0.14;
  private readonly overrunController: OverrunAndShiftController;
  private dynamicGraph: DynamicAudioGraph | null = null;
  private readonly wheelMixScratch: PerWheelAcousticMix = createEmptyWheelMix();
  private lastDspSnapshot: AudioDspSnapshot | null = null;

  constructor(
    private readonly resolve: SoundResolver = () => undefined,
    private readonly options: AudioEngineOptions = {},
  ) {
    this.overrunController = new OverrunAndShiftController(options.random);
  }

  public getDspSnapshot(): AudioDspSnapshot | null {
    return this.lastDspSnapshot;
  }

  public get dynamicSourceCount(): number {
    return this.dynamicGraph?.activeSourceCount ?? 0;
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      const ctx = (this.options.createContext ?? (() => defaultContext(this.options.bufferSec)))();
      if (!ctx) return;
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.masterLevel();
      master.connect(ctx.destination);
      this.masterGain = master;
      for (const bus of BUSES) {
        const g = ctx.createGain();
        g.gain.value = this.busLevel(bus);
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
      this.nitro = this.startLoop(SoundCue.Nitro, { params: { level: 0 } });
      this.wind = this.startLoop(SoundCue.Slipstream, { params: { level: 0 } });
      this.music = new MusicPlayer(ctx, this.buses.get('music') ?? master, this.options.random, this.options.musicAheadSec);
      this.music.setStation(this.station);
      this.music.setIntensity(this.musicIntensity);
      if (this.options.enableDynamicDsp === true || (this.options.enableDynamicDsp !== false && hasFullWebAudioDsp(ctx))) {
        this.dynamicGraph = new DynamicAudioGraph(
          ctx,
          this.buses.get('engines') ?? master,
          this.buses.get('sfx') ?? master,
          this.options.random,
          this.options,
        );
      }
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
    if (g && this.ctx) g.gain.setTargetAtTime(this.busLevel(channel), this.ctx.currentTime, 0.04);
  }

  private busLevel(bus: SoundBus): number {
    return (this.busVolumes.get(bus) ?? 1) * (bus === 'music' ? this.musicShare : 1);
  }

  /** The radio at this share of its volume, to let a voice through; 1 for all of it. */
  public setMusicShare(share: number): void {
    this.musicShare = clamp(share, 0, 1);
    const g = this.buses.get('music');
    if (g && this.ctx) g.gain.setTargetAtTime(this.busLevel('music'), this.ctx.currentTime, 0.12);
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

  /** Sets the mixer to the last `update`; once a picture, as steps that run in one moment are never heard apart. */
  public applyMix(): void {
    const s = this.lastDspSnapshot;
    if (s) this.dynamicGraph?.update(s.mix, s.perspective, s.acoustics, s.wheelMix);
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

    this.burnNitro(drive.nitro);
    this.wind?.setParam('level', drive.tow ?? 0);
    this.wind?.heardAt(drive.tow ?? 0);

    const levels = surfaceAudioMix(drive);
    const speed = drive.speedMs;
    this.screech?.setParam('level', levels.screech);
    this.screech?.heardAt(levels.screech);
    this.scuff?.setParam('level', levels.scuff);
    this.scuff?.heardAt(levels.scuff);
    this.roll?.setParam('speed', speed);
    const roll = Math.max(levels.roll, levels.kerbThump * 0.9);
    this.roll?.setParam('level', roll);
    this.roll?.heardAt(roll);
    this.dirt?.setParam('speed', speed);
    this.dirt?.setParam('level', levels.dirt);
    this.dirt?.heardAt(levels.dirt);
    this.wade?.setParam('speed', speed);
    this.wade?.setParam('level', levels.wade);
    this.wade?.heardAt(levels.wade);

    const now = this.ctx?.currentTime ?? 0;
    const dt = drive.dt ?? 1 / 60;
    const perspective = computePerspectiveEq(drive.cameraMode ?? 'chase');
    const acoustics = drive.acoustics ?? DEFAULT_ACOUSTICS;
    const profile = engineProfileForSound(drive.engine);
    const loadDelta = dt > 1e-4 ? clamp((drive.rpm - this.prevRpmForLoad) / Math.max(dt * 4, 0.05), -1, 1) : 0;
    this.prevRpmForLoad = drive.rpm;

    const mix = computeMultiRpmMix({
      rpmNorm: drive.rpm,
      throttle: drive.throttle,
      loadDelta,
      speedMs: speed,
      upgradeLevel: drive.upgradeLevel,
      drivetrain: drive.drivetrain,
      profile,
      perspective,
    });

    let wheelMix = this.wheelMixScratch;
    if (drive.wheelTelemetry && drive.wheelTelemetry.length > 0) {
      wheelMix = computePerWheelAcoustics(drive.wheelTelemetry, speed, drive.cameraMode ?? 'chase', this.wheelMixScratch);
    } else {
      wheelMix.screechLeft = levels.screech;
      wheelMix.screechRight = levels.screech;
      wheelMix.scrubLevel = levels.scuff;
      wheelMix.gravelLeft = levels.dirt;
      wheelMix.gravelRight = levels.dirt;
      wheelMix.wetLeft = levels.wade;
      wheelMix.wetRight = levels.wade;
      wheelMix.grassLevel = 0;
      wheelMix.kerbLeft = levels.kerbThump;
      wheelMix.kerbRight = levels.kerbThump;
      wheelMix.rollLevel = levels.roll;
      wheelMix.panBias = 0;
    }

    this.lastDspSnapshot = {
      mix,
      perspective,
      acoustics,
      wheelMix: { ...wheelMix },
    };

    // Trigger overrun pops, crackles, exhaust backfires (with flame VFX), shift clunks, and wastegate flutter.
    const transients = this.overrunController.step({
      dt,
      rpmNorm: drive.rpm,
      throttle: drive.throttle,
      gear: drive.gear ?? 'N',
      speedMs: speed,
      boostPressure: mix.boostPressure,
      profile,
    });
    for (let i = 0; i < transients.length; i++) {
      const ev = transients[i];
      if (ev.kind === 'backfire') {
        this.playCue(SoundCue.ImpactHeavy, { gain: clamp(0.18 * ev.intensity, 0.08, 0.34), pitch: ev.pitch });
        drive.onExhaustFlame?.(ev.intensity);
      } else if (ev.kind === 'crackle' || ev.kind === 'overrunPop') {
        this.playCue(SoundCue.Impact, { gain: clamp(0.09 * ev.intensity, 0.03, 0.16), pitch: ev.pitch });
      } else if (ev.kind === 'shiftClunk') {
        this.playCue(SoundCue.Impact, { gain: clamp(0.11 * ev.intensity, 0.04, 0.18), pitch: ev.pitch * perspective.gearWhineBoost });
      } else if (ev.kind === 'wastegateFlutter') {
        this.playCue(SoundCue.RadioTune, { gain: clamp(0.08 * ev.intensity, 0.03, 0.14), pitch: 1.65 * ev.pitch });
      }
    }

    if (drive.wheelTelemetry && drive.wheelTelemetry.length > 0) {
      if (wheelMix.kerbLeft > 0.15 && now >= this.kerbLeftCooldown) {
        this.kerbLeftCooldown = now + 0.085;
        this.playCue(SoundCue.Impact, {
          gain: clamp(wheelMix.kerbLeft * 0.13, 0.03, 0.12),
          pitch: 0.5,
          pan: -0.78 * perspective.stereoWidth,
        });
      }
      if (wheelMix.kerbRight > 0.15 && now >= this.kerbRightCooldown) {
        this.kerbRightCooldown = now + 0.085;
        this.playCue(SoundCue.Impact, {
          gain: clamp(wheelMix.kerbRight * 0.13, 0.03, 0.12),
          pitch: 0.54,
          pan: 0.78 * perspective.stereoWidth,
        });
      }
      const gravelMax = Math.max(wheelMix.gravelLeft, wheelMix.gravelRight);
      if (gravelMax > 0.2 && now >= this.pebbleCooldown) {
        const pan = wheelMix.gravelRight > wheelMix.gravelLeft ? 0.65 : -0.65;
        this.pebbleCooldown = now + clamp(0.14 - gravelMax * 0.07, 0.05, 0.14);
        this.playCue(SoundCue.Smash, {
          gain: clamp(gravelMax * 0.08, 0.02, 0.09),
          pitch: 1.85,
          pan: pan * perspective.stereoWidth,
        });
      }
    } else if (levels.kerbThump > 0.15 && now >= this.kerbCooldown) {
      this.kerbCooldown = now + 0.085;
      this.playCue(SoundCue.Impact, { gain: clamp(levels.kerbThump * 0.14, 0.03, 0.12), pitch: 0.52 });
    }
    if (levels.scrape > 0.15 && now >= this.scrapeCooldown) {
      this.scrapeCooldown = now + 0.14;
      this.playCue(SoundCue.Smash, { gain: clamp(levels.scrape * 0.25, 0.06, 0.24), pitch: 1.48 });
    }

    this.music?.update();
  }

  /** A kick as it lights, a roar while it burns, a puff as it goes out. */
  private burnNitro(on: boolean | undefined): void {
    if (on && !this.nitroOn) this.playCue(SoundCue.NitroStart);
    else if (on === false && this.nitroOn) this.playCue(SoundCue.NitroEnd);
    this.nitroOn = !!on;
    this.nitro?.setParam('level', on ? 1 : 0);
    this.nitro?.heardAt(on ? 1 : 0);
  }

  /**
   * Places this step's world loops. A key seen for the first time starts its
   * sound, one seen before moves, and one missing this step stops. Only one
   * starts a call, as each takes a moment to build; the others follow.
   */
  public updateEmitters(emitters: readonly SoundEmitter[]): void {
    if (!this.initialized) return;
    for (const live of this.emitters.values()) live.seen = false;
    let started = false;
    for (const e of emitters) {
      let live = this.emitters.get(e.key);
      if (live && live.sound !== e.sound) {
        live.handle.stop();
        this.emitters.delete(e.key);
        live = undefined;
      }
      if (!live) {
        if (started) continue;
        started = true;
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

  /** Someone on the sidewalk crying out: `sound` is their voice, `pitch` higher for shorter people, at full volume up to `nearM` away. */
  public playShout(sound: string, volume: number, pitch: number, at: SoundPosition, nearM: number): void {
    this.playCue(sound, { gain: Math.max(0, volume), pitch, position: at, spatial: { refDistance: nearM } });
  }

  public playCheckpoint(isFinish = false): void {
    this.playCue(isFinish ? SoundCue.Finish : SoundCue.Checkpoint);
  }

  /** A slalom gate: a short tick when it is passed, a low one when it is missed. */
  public playSlalomGate(missed: boolean): void {
    if (missed) this.playCue(SoundCue.Missed);
    else this.playCue(SoundCue.Checkpoint, { pitch: 1.5 });
  }

  /** The crackle before a line over the police radio; an urgent one is higher. */
  public playPoliceRadio(urgent: boolean): void {
    this.playCue(SoundCue.PoliceRadio, { pitch: urgent ? 1.2 : 1 });
  }

  /** Two short whoops of a siren: the police have seen the player. */
  public playSpotted(): void {
    this.playCue(SoundCue.Spotted);
  }

  /** A rising tone: a race with a street racer is on. */
  public playRaceOn(): void {
    this.playCue(SoundCue.RaceOn);
  }

  /** Preloads audio assets for a sound id or cue (used during garage vehicle hover). */
  public preloadSound(cueOrId: string): void {
    if (!this.player) return;
    const sound = this.resolve(cueOrId);
    if (sound) void this.player.preload([sound]);
  }

  /** Ducks & detunes driving audio cleanly while scrubbing backward through Rewind. */
  public setRewindMode(active: boolean): void {
    if (this.rewindActive === active) return;
    this.rewindActive = active;
    if (active) {
      this.playCue(SoundCue.RadioTune, { gain: 0.4, pitch: 0.68 });
      this.screech?.setParam('level', 0);
      this.scuff?.setParam('level', 0);
      this.roll?.setParam('level', 0);
      this.dirt?.setParam('level', 0);
      this.wade?.setParam('level', 0);
      this.engine?.setParam('rpm', 0.18);
      this.engine?.setParam('throttle', 0.15);
    }
    if (!this.ctx) return;
    const scale = active ? 0.35 : 1;
    for (const bus of ['engines', 'sfx', 'sirens'] as const) {
      const g = this.buses.get(bus);
      if (g) g.gain.setTargetAtTime((this.busVolumes.get(bus) ?? 1) * scale, this.ctx.currentTime, 0.05);
    }
  }

  public playSwapEffect(): void {
    this.playCue(SoundCue.RadioTune, { gain: 0.32, pitch: 1.25 });
  }

  public playFastTravelWhoosh(): void {
    this.playCue(SoundCue.RadioTune, { gain: 0.38, pitch: 0.85 });
  }

  public playGearShift(upshift = true, at?: SoundPosition): void {
    this.playCue(SoundCue.Impact, {
      gain: upshift ? 0.16 : 0.12,
      pitch: upshift ? 1.55 : 0.94,
      position: at,
      spatial: { refDistance: 10 },
    });
  }

  public playExhaustBackfire(at?: SoundPosition, intensity = 1): void {
    const gain = clamp(0.28 * intensity, 0.12, 0.45);
    if (!this.playCue(SoundCue.ImpactHeavy, { gain, pitch: 0.78, position: at, spatial: { refDistance: 12 } })) {
      this.playCue(SoundCue.Impact, { gain, pitch: 0.78, position: at, spatial: { refDistance: 12 } });
    }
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
    this.dynamicGraph?.dispose();
    this.dynamicGraph = null;
    this.overrunController.reset();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.player = null;
    this.engine = this.screech = this.scuff = this.roll = this.dirt = this.wade = this.nitro = this.wind = null;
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

/**
 * Continuous Phase 2 audio mix driven by per-wheel `SurfaceMaterialID`, slip ratio,
 * slip angle, kerb rumble excitation, and barrier scrape intensity. Falls back cleanly
 * to `tyreLevels(drive)` when extended slip telemetry is omitted.
 */
export function surfaceAudioMix(drive: DriveSound): {
  screech: number;
  scuff: number;
  roll: number;
  dirt: number;
  wade: number;
  kerbThump: number;
  scrape: number;
} {
  const base = tyreLevels(drive);
  if (!drive.grounded) {
    return { ...base, kerbThump: 0, scrape: clamp(drive.scrapeIntensity ?? 0, 0, 1) };
  }
  const hasSlipData = drive.wheelSurfaceId !== undefined || drive.slipRatio !== undefined || drive.slipAngleRad !== undefined;
  if (!hasSlipData) {
    return {
      ...base,
      kerbThump: clamp(drive.kerbIntensity ?? 0, 0, 1),
      scrape: clamp(drive.scrapeIntensity ?? 0, 0, 1),
    };
  }
  const moving = clamp(drive.speedMs / 6, 0, 1);
  const slipRatioMag = clamp(Math.abs(drive.slipRatio ?? 0), 0, 1);
  const slipAngleMag = clamp(Math.abs(drive.slipAngleRad ?? 0) / 0.42, 0, 1);
  const slipEnergy = clamp(Math.max(slipRatioMag * 1.15, slipAngleMag, drive.skidding ? 0.85 : 0), 0, 1);
  const surfId = drive.wheelSurfaceId ?? (drive.surface === 'water' ? 'water' : drive.surface === 'grass' ? 'grass' : drive.surface === 'sidewalk' ? 'concrete' : 'dry_asphalt');
  const layer = SURFACE_MATERIAL_SPECS[surfId].audioLayer;

  const screech = (layer === 'asphalt' || layer === 'kerb') ? clamp(slipEnergy * (drive.speedMs > 2.5 ? 1 : 0.4), base.screech, 1) : 0;
  const scuff = layer === 'asphalt' && drive.surface === 'sidewalk' ? clamp(Math.max(base.scuff, slipEnergy), 0, 1) : base.scuff;
  const roll = (layer === 'asphalt' || layer === 'wet' || layer === 'kerb') ? clamp(Math.max(base.roll, moving * (layer === 'kerb' ? 1 : 0.72)), 0, 1) : base.roll;
  const dirt = (layer === 'gravel' || layer === 'sand' || layer === 'grass') ? clamp(moving * Math.max(0.6, slipEnergy), 0, 1) : base.dirt;
  const wade = (layer === 'water' || layer === 'wet') ? clamp(moving * (layer === 'water' ? 1 : 0.55), 0, 1) : base.wade;
  const kerbThump = layer === 'kerb' ? clamp(Math.max(moving * 0.85, drive.kerbIntensity ?? 0), 0, 1) : clamp(drive.kerbIntensity ?? 0, 0, 1);
  const scrape = clamp(drive.scrapeIntensity ?? 0, 0, 1);

  return { screech, scuff, roll, dirt, wade, kerbThump, scrape };
}

function defaultContext(bufferSec = 0): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return AudioCtx ? new AudioCtx({ latencyHint: bufferSec > 0 ? bufferSec : 'interactive' }) : null;
}
