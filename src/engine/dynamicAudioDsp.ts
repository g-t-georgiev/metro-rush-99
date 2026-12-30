import { SurfaceMaterialID } from '@metro/content';
import { clamp } from '@metro/sim/engine/math';
import { Plug, type RestRules } from './audioNodes';
import type { AcousticEnvironmentState } from '@metro/sim/game/acousticQuery';

export type EngineCharacterId =
  | 'engine.electric'
  | 'engine.small'
  | 'engine.car'
  | 'engine.smooth'
  | 'engine.heavy'
  | 'engine.sport'
  | 'engine.v8'
  | 'engine.racer';

export interface EngineAudioProfile {
  id: EngineCharacterId;
  baseHz: number;
  maxHz: number;
  firingHarmonicMul: readonly [number, number, number];
  forcedInduction: 'none' | 'turbo' | 'supercharger';
  overrunTendency: number;
  whineBase: number;
  electric: boolean;
}

const PROFILES: Record<EngineCharacterId, EngineAudioProfile> = {
  'engine.electric': {
    id: 'engine.electric',
    baseHz: 110,
    maxHz: 920,
    firingHarmonicMul: [1, 2, 4],
    forcedInduction: 'none',
    overrunTendency: 0,
    whineBase: 0.72,
    electric: true,
  },
  'engine.small': {
    id: 'engine.small',
    baseHz: 58,
    maxHz: 235,
    firingHarmonicMul: [1, 2, 3],
    forcedInduction: 'none',
    overrunTendency: 0.25,
    whineBase: 0.14,
    electric: false,
  },
  'engine.car': {
    id: 'engine.car',
    baseHz: 52,
    maxHz: 227,
    firingHarmonicMul: [1, 1.5, 2],
    forcedInduction: 'none',
    overrunTendency: 0.35,
    whineBase: 0.18,
    electric: false,
  },
  'engine.smooth': {
    id: 'engine.smooth',
    baseHz: 46,
    maxHz: 196,
    firingHarmonicMul: [1, 1.5, 3],
    forcedInduction: 'none',
    overrunTendency: 0.22,
    whineBase: 0.16,
    electric: false,
  },
  'engine.heavy': {
    id: 'engine.heavy',
    baseHz: 34,
    maxHz: 129,
    firingHarmonicMul: [0.5, 1, 2],
    forcedInduction: 'turbo',
    overrunTendency: 0.3,
    whineBase: 0.22,
    electric: false,
  },
  'engine.sport': {
    id: 'engine.sport',
    baseHz: 64,
    maxHz: 290,
    firingHarmonicMul: [1, 2, 3],
    forcedInduction: 'turbo',
    overrunTendency: 0.82,
    whineBase: 0.32,
    electric: false,
  },
  'engine.v8': {
    id: 'engine.v8',
    baseHz: 40,
    maxHz: 170,
    firingHarmonicMul: [0.5, 1, 2.5],
    forcedInduction: 'supercharger',
    overrunTendency: 0.78,
    whineBase: 0.28,
    electric: false,
  },
  'engine.racer': {
    id: 'engine.racer',
    baseHz: 74,
    maxHz: 360,
    firingHarmonicMul: [1, 2, 4],
    forcedInduction: 'turbo',
    overrunTendency: 1.0,
    whineBase: 0.56,
    electric: false,
  },
};

export function engineProfileForSound(soundId: string): EngineAudioProfile {
  if (soundId in PROFILES) return PROFILES[soundId as EngineCharacterId];
  return PROFILES['engine.car'];
}

export interface MultiRpmMix {
  /** Raised-cosine crossfade weights across [idle, lowMid, highMid, redline]. */
  bandWeights: [number, number, number, number];
  onLoadMix: number;
  offLoadMix: number;
  fundamentalHz: number;
  harmonic2Hz: number;
  harmonic3Hz: number;
  boostPressure: number;
  turboWhistleGain: number;
  turboWhistleHz: number;
  drivetrainWhineGain: number;
  drivetrainWhineHz: number;
  filterCutoffHz: number;
  saturationDrive: number;
}

export interface CameraPerspectiveEq {
  exteriorLpHz: number;
  exhaustGain: number;
  intakeGain: number;
  gearWhineBoost: number;
  stereoWidth: number;
  cabinWarmthGain: number;
}

export type AudioCameraPerspective = 'chase' | 'far' | 'hood' | 'cockpit' | 'bumper';

export function computePerspectiveEq(cameraMode: AudioCameraPerspective = 'chase'): CameraPerspectiveEq {
  switch (cameraMode) {
    case 'cockpit':
      return {
        exteriorLpHz: 1180,
        exhaustGain: 0.66,
        intakeGain: 0.8,
        gearWhineBoost: 1.75,
        stereoWidth: 1.0,
        cabinWarmthGain: 1.2,
      };
    case 'bumper':
    case 'hood':
      return {
        exteriorLpHz: 7600,
        exhaustGain: 1.08,
        intakeGain: 1.15,
        gearWhineBoost: 0.45,
        stereoWidth: 0.72,
        cabinWarmthGain: 1.0,
      };
    case 'far':
      return {
        exteriorLpHz: 6800,
        exhaustGain: 0.9,
        intakeGain: 0.78,
        gearWhineBoost: 0.16,
        stereoWidth: 0.26,
        cabinWarmthGain: 1.0,
      };
    case 'chase':
    default:
      return {
        exteriorLpHz: 6000,
        exhaustGain: 1.0,
        intakeGain: 0.92,
        gearWhineBoost: 0.28,
        stereoWidth: 0.42,
        cabinWarmthGain: 1.0,
      };
  }
}

const RPM_BAND_CENTERS = [0.1, 0.36, 0.65, 0.94] as const;
const RPM_BAND_HALF_WIDTH = 0.34;

export function computeMultiRpmBandWeights(rpmNorm: number, out: [number, number, number, number]): void {
  const r = clamp(rpmNorm, 0, 1);
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const dist = Math.abs(r - RPM_BAND_CENTERS[i]) / RPM_BAND_HALF_WIDTH;
    const w = dist >= 1 ? 0 : 0.5 * (1 + Math.cos(Math.PI * dist));
    out[i] = w;
    sum += w;
  }
  const inv = sum > 1e-4 ? 1 / sum : 1;
  out[0] *= inv;
  out[1] *= inv;
  out[2] *= inv;
  out[3] *= inv;
  if (sum <= 1e-4) out[0] = 1;
}

export function computeMultiRpmMix(params: {
  rpmNorm: number;
  throttle: number;
  loadDelta?: number;
  speedMs: number;
  upgradeLevel?: number;
  drivetrain?: 'FWD' | 'RWD' | 'AWD';
  profile: EngineAudioProfile;
  perspective: CameraPerspectiveEq;
}): MultiRpmMix {
  const r = clamp(params.rpmNorm, 0, 1);
  const thr = clamp(params.throttle, 0, 1);
  const loadDelta = clamp(params.loadDelta ?? 0, -1, 1);
  const upgrade = clamp(params.upgradeLevel ?? 0, 0, 3);
  const { profile, perspective } = params;

  const bandWeights: [number, number, number, number] = [0, 0, 0, 0];
  computeMultiRpmBandWeights(r, bandWeights);

  // Off-load decel happens when coasting / lifting off throttle above idle.
  const onLoadMix = clamp(thr * 0.88 + Math.max(0, loadDelta) * 0.32 + (r < 0.2 ? 0.25 : 0), 0.05, 1);
  const offLoadMix = 1 - onLoadMix;

  const fundamentalHz = profile.baseHz + (profile.maxHz - profile.baseHz) * r * (1 + upgrade * 0.03);
  const harmonic2Hz = fundamentalHz * profile.firingHarmonicMul[1];
  const harmonic3Hz = fundamentalHz * profile.firingHarmonicMul[2];

  let boostPressure = 0;
  let turboWhistleGain = 0;
  let turboWhistleHz = 2200;
  if (profile.forcedInduction === 'turbo') {
    boostPressure = clamp((r - 0.34) / 0.56, 0, 1) * (0.25 + 0.75 * thr) * (1 + upgrade * 0.12);
    turboWhistleGain = profile.electric ? 0 : clamp(boostPressure * 0.26, 0, 0.32);
    turboWhistleHz = 2300 + boostPressure * 4900 + r * 600;
  } else if (profile.forcedInduction === 'supercharger') {
    boostPressure = clamp(r * (0.4 + 0.6 * thr), 0, 1.15);
    turboWhistleGain = clamp(boostPressure * 0.22, 0, 0.28);
    turboWhistleHz = 1100 + r * 3800;
  } else if (upgrade >= 2 && !profile.electric) {
    boostPressure = clamp((r - 0.42) / 0.5, 0, 1) * thr * 0.7;
    turboWhistleGain = boostPressure * 0.18;
    turboWhistleHz = 2400 + boostPressure * 4200;
  }

  const speedNorm = clamp(Math.abs(params.speedMs) / 58, 0, 1);
  const dtMult = params.drivetrain === 'AWD' ? 1.22 : params.drivetrain === 'FWD' ? 1.05 : 1.0;
  const drivetrainWhineGain = clamp(
    profile.whineBase * speedNorm * (0.35 + 0.65 * r) * perspective.gearWhineBoost * dtMult * (0.45 + 0.55 * onLoadMix + offLoadMix * 0.35),
    0,
    0.45,
  );
  const drivetrainWhineHz = profile.electric ? 360 + r * 2600 : 420 + speedNorm * 1450 + r * 680;

  const rawLp = 320 + r * 2800 + onLoadMix * 1650 + upgrade * 240;
  const filterCutoffHz = Math.min(perspective.exteriorLpHz, rawLp);
  const saturationDrive = clamp(onLoadMix * 0.55 + r * 0.3 + upgrade * 0.08, 0.08, 1);

  return {
    bandWeights,
    onLoadMix,
    offLoadMix,
    fundamentalHz,
    harmonic2Hz,
    harmonic3Hz,
    boostPressure,
    turboWhistleGain,
    turboWhistleHz,
    drivetrainWhineGain,
    drivetrainWhineHz,
    filterCutoffHz,
    saturationDrive,
  };
}

export type ExhaustTransientKind = 'overrunPop' | 'crackle' | 'backfire' | 'shiftClunk' | 'wastegateFlutter';

export interface ExhaustTransientEvent {
  kind: ExhaustTransientKind;
  intensity: number;
  pitch: number;
  emitFlame: boolean;
}

interface ScheduledTransient {
  active: boolean;
  delayLeftSec: number;
  kind: ExhaustTransientKind;
  intensity: number;
  pitch: number;
  emitFlame: boolean;
}

const TRANSIENT_POOL_CAP = 10;

/**
 * Triggers randomized overrun pops/crackles/backfires, mechanical gear shift
 * clunks, and wastegate flutter on lift-off & shifting with zero GC allocations.
 */
export class OverrunAndShiftController {
  private prevRpm = 0.14;
  private prevThrottle = 0;
  private prevBoost = 0;
  private prevGear = 'N';
  private liftCooldown = 0;
  private flutterCooldown = 0;
  private shiftCooldown = 0;

  private readonly pool: ScheduledTransient[];
  private readonly outScratch: ExhaustTransientEvent[] = [];

  constructor(private readonly random: () => number = Math.random) {
    this.pool = Array.from({ length: TRANSIENT_POOL_CAP }, () => ({
      active: false,
      delayLeftSec: 0,
      kind: 'overrunPop',
      intensity: 0,
      pitch: 1,
      emitFlame: false,
    }));
  }

  public reset(): void {
    this.prevRpm = 0.14;
    this.prevThrottle = 0;
    this.prevBoost = 0;
    this.prevGear = 'N';
    this.liftCooldown = 0;
    this.flutterCooldown = 0;
    this.shiftCooldown = 0;
    for (let i = 0; i < this.pool.length; i++) this.pool[i].active = false;
  }

  private schedule(delaySec: number, kind: ExhaustTransientKind, intensity: number, pitch: number, emitFlame: boolean): void {
    for (let i = 0; i < this.pool.length; i++) {
      if (!this.pool[i].active) {
        const slot = this.pool[i];
        slot.active = true;
        slot.delayLeftSec = delaySec;
        slot.kind = kind;
        slot.intensity = intensity;
        slot.pitch = pitch;
        slot.emitFlame = emitFlame;
        return;
      }
    }
  }

  public step(params: {
    dt: number;
    rpmNorm: number;
    throttle: number;
    gear: string;
    speedMs: number;
    boostPressure: number;
    profile: EngineAudioProfile;
  }): readonly ExhaustTransientEvent[] {
    this.outScratch.length = 0;
    const dt = Math.max(0, params.dt);
    this.liftCooldown = Math.max(0, this.liftCooldown - dt);
    this.flutterCooldown = Math.max(0, this.flutterCooldown - dt);
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);

    const { rpmNorm, throttle, gear, speedMs, boostPressure, profile } = params;

    // 1. Overrun lift-off pops, crackles & wastegate flutter.
    const sharpLift = this.prevThrottle > 0.5 && throttle < 0.16;
    if (!profile.electric && profile.overrunTendency > 0.1 && sharpLift && rpmNorm > 0.42 && this.liftCooldown <= 0) {
      const burstCount = 2 + Math.floor(this.random() * 3 * profile.overrunTendency);
      for (let b = 0; b < burstCount; b++) {
        // Jitter timing & pitch so pops never sound like a robotic machine gun.
        const jitterDelay = 0.04 + b * (0.075 + this.random() * 0.095);
        const strong = b === 0 && rpmNorm > 0.68 && this.random() < profile.overrunTendency * 0.65;
        const kind: ExhaustTransientKind = strong ? 'backfire' : b % 2 === 0 ? 'crackle' : 'overrunPop';
        const intensity = clamp((0.38 + rpmNorm * 0.52) * (0.6 + this.random() * 0.5) * profile.overrunTendency, 0.2, 1);
        const pitch = 0.72 + this.random() * 0.64;
        this.schedule(jitterDelay, kind, intensity, pitch, strong);
      }
      this.liftCooldown = 0.42;

      if (profile.forcedInduction === 'turbo' && this.prevBoost > 0.28 && this.flutterCooldown <= 0) {
        for (let f = 0; f < 3; f++) {
          this.schedule(0.02 + f * 0.068, 'wastegateFlutter', clamp(this.prevBoost * (0.85 - f * 0.22), 0.18, 0.9), 1.15 - f * 0.12, false);
        }
        this.flutterCooldown = 0.55;
      }
    }

    // 2. Mechanical gear-shift clunks + high-RPM shift backfire flame.
    if (gear !== this.prevGear && speedMs > 2.0 && gear !== 'N' && this.prevGear !== 'N' && this.shiftCooldown <= 0) {
      const isUp = Number(gear.replace(/\D/g, '')) > Number(this.prevGear.replace(/\D/g, ''));
      this.schedule(0, 'shiftClunk', clamp(0.38 + rpmNorm * 0.4, 0.3, 0.9), isUp ? 1.28 : 0.86, false);
      if (!profile.electric && this.prevRpm > 0.66 && profile.overrunTendency > 0.45) {
        this.schedule(0.025, 'backfire', clamp(0.55 + profile.overrunTendency * 0.4, 0.4, 1), 0.84 + this.random() * 0.24, true);
      }
      this.shiftCooldown = 0.16;
    }

    // Drain due bursts.
    for (let i = 0; i < this.pool.length; i++) {
      const item = this.pool[i];
      if (!item.active) continue;
      item.delayLeftSec -= dt;
      if (item.delayLeftSec <= 0) {
        item.active = false;
        this.outScratch.push({
          kind: item.kind,
          intensity: item.intensity,
          pitch: item.pitch,
          emitFlame: item.emitFlame,
        });
      }
    }

    this.prevRpm = rpmNorm;
    this.prevThrottle = throttle;
    this.prevBoost = boostPressure;
    this.prevGear = gear;
    return this.outScratch;
  }
}

export interface WheelAudioSample {
  grounded: boolean;
  isFront: boolean;
  isLeft: boolean;
  slipRatio: number;
  slipAngleRad: number;
  normalLoadN: number;
  surfaceId: SurfaceMaterialID;
}

export interface PerWheelAcousticMix {
  screechLeft: number;
  screechRight: number;
  scrubLevel: number;
  gravelLeft: number;
  gravelRight: number;
  wetLeft: number;
  wetRight: number;
  grassLevel: number;
  kerbLeft: number;
  kerbRight: number;
  rollLevel: number;
  panBias: number;
}

/**
 * Computes slip-driven, normal-load-weighted, surface-routed, per-wheel L/R
 * stereo tire acoustics (PDF 07 Part 3). Allocates zero memory when `out` is reused.
 */
export function computePerWheelAcoustics(
  wheels: readonly WheelAudioSample[],
  speedMs: number,
  cameraMode: AudioCameraPerspective = 'chase',
  out: PerWheelAcousticMix = createEmptyWheelMix(),
): PerWheelAcousticMix {
  const persp = computePerspectiveEq(cameraMode);
  const moving = clamp(Math.abs(speedMs) / 6, 0, 1);

  let rawScreechL = 0;
  let rawScreechR = 0;
  let rawScrub = 0;
  let rawGravelL = 0;
  let rawGravelR = 0;
  let rawWetL = 0;
  let rawWetR = 0;
  let rawGrass = 0;
  let rawKerbL = 0;
  let rawKerbR = 0;
  let rawRoll = 0;

  for (let i = 0; i < wheels.length; i++) {
    const w = wheels[i];
    if (!w.grounded) continue;

    // Normal load scales acoustic coupling (outer corner weight transfer screams louder).
    const loadWeight = clamp(w.normalLoadN / 3600, 0.28, 1.35);
    const slipRatioMag = Math.abs(w.slipRatio);
    const slipAngleMag = Math.abs(w.slipAngleRad) / 0.36;
    const slipNorm = clamp(Math.max(slipRatioMag * 1.25, slipAngleMag), 0, 1.1);

    // Thresholded scrub vs intense screech/howl.
    const scrub = slipNorm > 0.08 ? clamp((slipNorm - 0.08) / 0.28, 0, 0.65) * loadWeight : 0;
    const screech = slipNorm > 0.24 ? clamp((slipNorm - 0.24) / 0.56, 0, 1) * loadWeight : 0;

    switch (w.surfaceId) {
      case 'dry_asphalt':
      case 'concrete': {
        rawRoll = Math.max(rawRoll, moving * (w.surfaceId === 'concrete' ? 0.95 : 0.72));
        rawScrub = Math.max(rawScrub, scrub);
        if (w.isLeft) rawScreechL = Math.max(rawScreechL, screech);
        else rawScreechR = Math.max(rawScreechR, screech);
        break;
      }
      case 'wet_tarmac': {
        const wet = moving * clamp(0.45 + slipNorm * 0.55, 0, 1) * loadWeight;
        rawRoll = Math.max(rawRoll, moving * 0.62);
        if (w.isLeft) rawWetL = Math.max(rawWetL, wet);
        else rawWetR = Math.max(rawWetR, wet);
        if (w.isLeft) rawScreechL = Math.max(rawScreechL, screech * 0.45);
        else rawScreechR = Math.max(rawScreechR, screech * 0.45);
        break;
      }
      case 'water': {
        const wade = moving * loadWeight;
        if (w.isLeft) rawWetL = Math.max(rawWetL, wade);
        else rawWetR = Math.max(rawWetR, wade);
        break;
      }
      case 'gravel':
      case 'sand': {
        const gravel = moving * clamp(0.45 + slipNorm * 0.7, 0, 1) * loadWeight;
        if (w.isLeft) rawGravelL = Math.max(rawGravelL, gravel);
        else rawGravelR = Math.max(rawGravelR, gravel);
        break;
      }
      case 'grass': {
        rawGrass = Math.max(rawGrass, moving * clamp(0.5 + slipNorm * 0.55, 0, 1) * loadWeight);
        break;
      }
      case 'rumble_strip': {
        const kerb = clamp(Math.abs(speedMs) / 22, 0.2, 1) * loadWeight;
        rawRoll = Math.max(rawRoll, moving);
        if (w.isLeft) rawKerbL = Math.max(rawKerbL, kerb);
        else rawKerbR = Math.max(rawKerbR, kerb);
        break;
      }
    }
  }

  // Blend stereo separation smoothly by camera perspective (full L/R in cockpit, centered in far chase).
  const crossMix = (1 - persp.stereoWidth) * 0.5;
  const blendLR = (l: number, r: number): [number, number] => [
    clamp(l * (1 - crossMix) + r * crossMix, 0, 1),
    clamp(r * (1 - crossMix) + l * crossMix, 0, 1),
  ];

  const [screechLeft, screechRight] = blendLR(rawScreechL, rawScreechR);
  const [gravelLeft, gravelRight] = blendLR(rawGravelL, rawGravelR);
  const [wetLeft, wetRight] = blendLR(rawWetL, rawWetR);
  const [kerbLeft, kerbRight] = blendLR(rawKerbL, rawKerbR);

  const leftTotal = screechLeft + gravelLeft + wetLeft + kerbLeft * 1.4;
  const rightTotal = screechRight + gravelRight + wetRight + kerbRight * 1.4;
  const sum = leftTotal + rightTotal;
  const panBias = sum > 1e-3 ? clamp((rightTotal - leftTotal) / Math.max(sum, 0.25), -1, 1) * persp.stereoWidth : 0;

  out.screechLeft = screechLeft;
  out.screechRight = screechRight;
  out.scrubLevel = clamp(rawScrub, 0, 1);
  out.gravelLeft = gravelLeft;
  out.gravelRight = gravelRight;
  out.wetLeft = wetLeft;
  out.wetRight = wetRight;
  out.grassLevel = clamp(rawGrass, 0, 1);
  out.kerbLeft = kerbLeft;
  out.kerbRight = kerbRight;
  out.rollLevel = clamp(rawRoll, 0, 1);
  out.panBias = panBias;
  return out;
}

export function createEmptyWheelMix(): PerWheelAcousticMix {
  return {
    screechLeft: 0,
    screechRight: 0,
    scrubLevel: 0,
    gravelLeft: 0,
    gravelRight: 0,
    wetLeft: 0,
    wetRight: 0,
    grassLevel: 0,
    kerbLeft: 0,
    kerbRight: 0,
    rollLevel: 0,
    panBias: 0,
  };
}

export function hasFullWebAudioDsp(ctx: AudioContext): boolean {
  return (
    typeof ctx.createWaveShaper === 'function' &&
    typeof ctx.createDelay === 'function' &&
    typeof ctx.createConvolver === 'function' &&
    typeof ctx.createStereoPanner === 'function'
  );
}

/** How long the echo between walls is where nobody says, s. */
const HALL_SEC = 0.85;

const gravel = (loose: number, wet: number): number => loose + wet * 0.65;

function makeSoftClipCurve(amount = 3.5): Float32Array<ArrayBuffer> {
  const n = 256;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(x * amount) / Math.tanh(amount);
  }
  return curve;
}

function buildImpulseResponse(ctx: AudioContext, durationSec = 0.85, random: () => number = Math.random): AudioBuffer {
  const len = Math.max(64, Math.floor(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 2.6);
      data[i] = (random() * 2 - 1) * env * 0.45;
    }
  }
  return buf;
}

function buildGravelNoiseBuffer(ctx: AudioContext, random: () => number = Math.random): AudioBuffer {
  const len = Math.max(64, Math.floor(ctx.sampleRate * 0.75));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = random() * 2 - 1;
    // Inject sharp micro pebble ticks into filtered noise
    const pebble = random() < 0.015 ? (random() * 2 - 1) * 1.4 : 0;
    last = (last + 0.14 * white) / 1.14;
    data[i] = clamp(last * 1.8 + pebble * 0.55, -1, 1);
  }
  return buf;
}

/**
 * Persistent Web Audio DSP graph adding:
 * - Multi-RPM band harmonic bank + on-load/off-load WaveShaper & LP filter
 * - Boost turbocharger/supercharger whistle + transmission whine
 * - Tunnel/bridge/canyon ConvolverNode reverb + early DelayNode reflections
 * - Stereo L/R per-wheel tire & gravel/wet channels
 * Built once on unlock and disposed cleanly with zero per-frame node allocations.
 */
export class DynamicAudioGraph {
  private readonly sources: AudioScheduledSourceNode[] = [];
  private readonly nodes: AudioNode[] = [];

  private readonly bandOscs: OscillatorNode[] = [];
  private readonly bandGains: GainNode[] = [];
  private readonly turboOsc: OscillatorNode;
  private readonly turboGain: GainNode;
  private readonly whineOsc: OscillatorNode;
  private readonly whineGain: GainNode;

  private readonly engineFilter: BiquadFilterNode;
  private readonly engineShaper: WaveShaperNode;
  private readonly dryGain: GainNode;
  private readonly delayNode: DelayNode;
  private readonly delayFeedback: GainNode;
  private readonly delayWet: GainNode;
  private readonly convolver: ConvolverNode;
  private readonly reverbWet: GainNode;
  private readonly reverbDampFilter: BiquadFilterNode;

  private readonly screechGainL: GainNode;
  private readonly screechGainR: GainNode;
  private readonly gravelGainL: GainNode;
  private readonly gravelGainR: GainNode;

  /** What is mostly silent, and how loud it is now. */
  private readonly resting: Array<{ plug: Plug; now: () => number }> = [];
  private readonly hallPlug: Plug | null = null;
  private readonly hallFrom: number;
  private turboLevel = 0;
  private whineLevel = 0;
  private wheels: Readonly<PerWheelAcousticMix> = createEmptyWheelMix();

  private disposed = false;

  constructor(
    private readonly ctx: AudioContext,
    enginesBus: AudioNode,
    sfxBus: AudioNode,
    random: () => number = Math.random,
    { rest, hall }: Readonly<{ rest?: Readonly<RestRules>; hall?: { sec: number; from: number } }> = {},
  ) {
    this.hallFrom = hall?.from ?? 0;
    this.engineShaper = ctx.createWaveShaper();
    this.engineShaper.curve = makeSoftClipCurve(2.8);
    this.engineShaper.oversample = 'none';

    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 1800;
    this.engineFilter.Q.value = 1.4;

    this.dryGain = ctx.createGain();
    this.dryGain.gain.value = 1;

    this.delayNode = ctx.createDelay(0.25);
    this.delayNode.delayTime.value = 0.032;
    this.delayFeedback = ctx.createGain();
    this.delayFeedback.gain.value = 0.22;
    this.delayWet = ctx.createGain();
    this.delayWet.gain.value = 0.04;

    this.reverbDampFilter = ctx.createBiquadFilter();
    this.reverbDampFilter.type = 'lowpass';
    this.reverbDampFilter.frequency.value = 3400;

    this.convolver = ctx.createConvolver();
    this.convolver.buffer = buildImpulseResponse(ctx, hall?.sec ?? HALL_SEC, random);
    this.reverbWet = ctx.createGain();
    this.reverbWet.gain.value = 0.04;

    this.engineShaper.connect(this.engineFilter);
    this.engineFilter.connect(this.dryGain);
    this.dryGain.connect(enginesBus);

    // Parallel spatial reflection send (early wall delay + convolution reverb tail).
    this.engineFilter.connect(this.delayNode);
    this.delayNode.connect(this.reverbDampFilter);
    this.reverbDampFilter.connect(this.delayWet);
    this.delayWet.connect(enginesBus);
    this.reverbDampFilter.connect(this.delayFeedback);
    this.delayFeedback.connect(this.delayNode);

    this.engineFilter.connect(this.convolver);
    this.convolver.connect(this.reverbWet);
    this.reverbWet.connect(enginesBus);
    if (rest) this.hallPlug = new Plug(this.engineFilter, this.convolver, rest);

    this.nodes.push(
      this.engineShaper,
      this.engineFilter,
      this.dryGain,
      this.delayNode,
      this.delayFeedback,
      this.delayWet,
      this.reverbDampFilter,
      this.convolver,
      this.reverbWet,
    );

    const bandWaves: OscillatorType[] = ['triangle', 'sawtooth', 'sawtooth', 'square'];
    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator();
      osc.type = bandWaves[i];
      osc.frequency.value = 55 * (i === 0 ? 0.5 : i === 3 ? 2 : 1);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(this.engineShaper);
      osc.start();
      this.bandOscs.push(osc);
      this.bandGains.push(gain);
      this.sources.push(osc);
      this.nodes.push(osc, gain);
    }

    this.turboOsc = ctx.createOscillator();
    this.turboOsc.type = 'sine';
    this.turboOsc.frequency.value = 2400;
    this.turboGain = ctx.createGain();
    this.turboGain.gain.value = 0;
    this.turboOsc.connect(this.turboGain);
    this.turboGain.connect(this.engineFilter);
    if (rest) this.resting.push({ plug: new Plug(this.turboGain, this.engineFilter, rest), now: () => this.turboLevel });
    this.turboOsc.start();
    this.sources.push(this.turboOsc);
    this.nodes.push(this.turboOsc, this.turboGain);

    this.whineOsc = ctx.createOscillator();
    this.whineOsc.type = 'triangle';
    this.whineOsc.frequency.value = 540;
    this.whineGain = ctx.createGain();
    this.whineGain.gain.value = 0;
    this.whineOsc.connect(this.whineGain);
    this.whineGain.connect(enginesBus);
    if (rest) this.resting.push({ plug: new Plug(this.whineGain, enginesBus, rest), now: () => this.whineLevel });
    this.whineOsc.start();
    this.sources.push(this.whineOsc);
    this.nodes.push(this.whineOsc, this.whineGain);

    // Stereo L/R per-wheel tire & gravel/wet channels
    const gravelBuf = buildGravelNoiseBuffer(ctx, random);
    const setupStereoLayer = (pan: number, filterType: BiquadFilterType, freq: number, q: number, now: () => number): GainNode => {
      const src = ctx.createBufferSource();
      src.buffer = gravelBuf;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = filterType;
      filter.frequency.value = freq;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(panner);
      panner.connect(sfxBus);
      if (rest) this.resting.push({ plug: new Plug(panner, sfxBus, rest), now });
      src.start();
      this.sources.push(src);
      this.nodes.push(src, filter, gain, panner);
      return gain;
    };

    this.screechGainL = setupStereoLayer(-0.78, 'bandpass', 1550, 3.2, () => this.wheels.screechLeft);
    this.screechGainR = setupStereoLayer(0.78, 'bandpass', 1550, 3.2, () => this.wheels.screechRight);
    this.gravelGainL = setupStereoLayer(-0.75, 'bandpass', 920, 0.9, () => gravel(this.wheels.gravelLeft, this.wheels.wetLeft));
    this.gravelGainR = setupStereoLayer(0.75, 'bandpass', 920, 0.9, () => gravel(this.wheels.gravelRight, this.wheels.wetRight));
  }

  public get activeSourceCount(): number {
    return this.disposed ? 0 : this.sources.length;
  }

  public get nodeCount(): number {
    return this.disposed ? 0 : this.nodes.length;
  }

  public update(
    mix: Readonly<MultiRpmMix>,
    perspective: Readonly<CameraPerspectiveEq>,
    acoustics: Readonly<AcousticEnvironmentState>,
    wheelMix: Readonly<PerWheelAcousticMix>,
  ): void {
    if (this.disposed) return;
    const t = this.ctx.currentTime;

    this.bandOscs[0].frequency.setTargetAtTime(mix.fundamentalHz * 0.5, t, 0.035);
    this.bandOscs[1].frequency.setTargetAtTime(mix.fundamentalHz, t, 0.035);
    this.bandOscs[2].frequency.setTargetAtTime(mix.harmonic2Hz, t, 0.035);
    this.bandOscs[3].frequency.setTargetAtTime(mix.harmonic3Hz, t, 0.035);

    const loadScale = (0.35 + mix.onLoadMix * 0.65) * perspective.exhaustGain * 0.042;
    for (let i = 0; i < 4; i++) {
      this.bandGains[i].gain.setTargetAtTime(mix.bandWeights[i] * loadScale, t, 0.04);
    }

    this.turboOsc.frequency.setTargetAtTime(mix.turboWhistleHz, t, 0.04);
    this.turboGain.gain.setTargetAtTime(mix.turboWhistleGain * 0.08 * perspective.intakeGain, t, 0.04);

    this.whineOsc.frequency.setTargetAtTime(mix.drivetrainWhineHz, t, 0.04);
    this.whineGain.gain.setTargetAtTime(mix.drivetrainWhineGain * 0.055, t, 0.04);

    this.engineFilter.frequency.setTargetAtTime(mix.filterCutoffHz, t, 0.045);
    this.reverbDampFilter.frequency.setTargetAtTime(acoustics.dampingHz, t, 0.08);
    this.delayNode.delayTime.setTargetAtTime(clamp(acoustics.earlyDelayMs / 1000, 0.01, 0.2), t, 0.06);
    this.delayWet.gain.setTargetAtTime(acoustics.reverbWet * 0.55, t, 0.08);
    const hall = acoustics.reverbWet >= this.hallFrom ? acoustics.reverbWet : 0;
    this.reverbWet.gain.setTargetAtTime(hall, t, 0.08);

    this.screechGainL.gain.setTargetAtTime(wheelMix.screechLeft * 0.055, t, 0.035);
    this.screechGainR.gain.setTargetAtTime(wheelMix.screechRight * 0.055, t, 0.035);
    this.gravelGainL.gain.setTargetAtTime(gravel(wheelMix.gravelLeft, wheelMix.wetLeft) * 0.085, t, 0.04);
    this.gravelGainR.gain.setTargetAtTime(gravel(wheelMix.gravelRight, wheelMix.wetRight) * 0.085, t, 0.04);

    this.hallPlug?.level(hall, t);
    this.turboLevel = mix.turboWhistleGain;
    this.whineLevel = mix.drivetrainWhineGain;
    this.wheels = wheelMix;
    for (const { plug, now } of this.resting) plug.level(now(), t);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const t = this.ctx.currentTime;
    for (let i = 0; i < this.sources.length; i++) {
      try {
        this.sources[i].stop(t);
      } catch {
        // already stopped
      }
    }
    for (let i = 0; i < this.nodes.length; i++) {
      try {
        this.nodes[i].disconnect();
      } catch {
        // ignore disconnect errors on torn-down context
      }
    }
    this.sources.length = 0;
    this.nodes.length = 0;
  }
}
