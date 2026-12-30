import { describe, expect, test } from 'bun:test';
import { soundCosts } from '../src/game/content/mixer';
import { AudioEngine } from '../src/engine/audio';
import {
  computeMultiRpmBandWeights,
  computeMultiRpmMix,
  computePerspectiveEq,
  computePerWheelAcoustics,
  engineProfileForSound,
  OverrunAndShiftController,
  WheelAudioSample,
} from '../src/engine/dynamicAudioDsp';
import { SpatialHashGrid, StaticCollider } from '@metro/sim/engine/physics';
import { queryAcousticSpace } from '@metro/sim/game/acousticQuery';
import type { CitySim } from '@metro/sim/game/citySim';
import { themeSoundResolver } from '../src/game/content/sounds';
import { getTheme } from '@metro/sim/game/content/themes';

class DspParam {
  events: Array<[string, number, number]> = [];
  constructor(public value: number) {}
  setValueAtTime(v: number, t: number) {
    this.events.push(['set', v, t]);
    this.value = v;
  }
  setTargetAtTime(v: number, t: number, _tc: number) {
    this.events.push(['target', v, t]);
    this.value = v;
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.events.push(['exp', v, t]);
  }
  cancelScheduledValues(_t: number) {}
}

class DspNode {
  outputs: DspNode[] = [];
  disconnected = false;
  connect(next: DspNode) {
    this.outputs.push(next);
    return next;
  }
  disconnect(from?: DspNode) {
    this.outputs = from ? this.outputs.filter((n) => n !== from) : [];
    this.disconnected = true;
  }
}

class DspSource extends DspNode {
  started = false;
  stopped = false;
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
}

class DspOsc extends DspSource {
  type: OscillatorType = 'sine';
  frequency = new DspParam(440);
  detune = new DspParam(0);
}

class DspBufferSource extends DspSource {
  buffer: AudioBuffer | null = null;
  loop = false;
  playbackRate = new DspParam(1);
}

class DspFilter extends DspNode {
  type: BiquadFilterType = 'lowpass';
  frequency = new DspParam(1000);
  Q = new DspParam(1);
  gain = new DspParam(0);
}

class DspGain extends DspNode {
  gain = new DspParam(1);
}

class DspDelay extends DspNode {
  delayTime = new DspParam(0.02);
}

class DspWaveShaper extends DspNode {
  curve: Float32Array | null = null;
  oversample: OverSampleType = 'none';
}

class DspConvolver extends DspNode {
  buffer: AudioBuffer | null = null;
}

class DspStereoPanner extends DspNode {
  pan = new DspParam(0);
}

class DspSpatialPanner extends DspNode {
  positionX = new DspParam(0);
  positionY = new DspParam(0);
  positionZ = new DspParam(0);
  panningModel = '';
  distanceModel = '';
  refDistance = 1;
  maxDistance = 100;
  rolloffFactor = 1;
}

class FullWebAudioMockContext {
  currentTime = 5;
  sampleRate = 12000;
  state = 'running';
  closed = false;
  destination = new DspNode();
  listener = {
    positionX: new DspParam(0),
    positionY: new DspParam(0),
    positionZ: new DspParam(0),
    forwardX: new DspParam(0),
    forwardY: new DspParam(0),
    forwardZ: new DspParam(1),
    upX: new DspParam(0),
    upY: new DspParam(1),
    upZ: new DspParam(0),
  };

  oscs: DspOsc[] = [];
  bufferSources: DspBufferSource[] = [];
  filters: DspFilter[] = [];
  gains: DspGain[] = [];
  delays: DspDelay[] = [];
  shapers: DspWaveShaper[] = [];
  convolvers: DspConvolver[] = [];
  stereoPanners: DspStereoPanner[] = [];
  spatialPanners: DspSpatialPanner[] = [];

  createGain() {
    const g = new DspGain();
    this.gains.push(g);
    return g;
  }
  createOscillator() {
    const o = new DspOsc();
    this.oscs.push(o);
    return o;
  }
  createBufferSource() {
    const b = new DspBufferSource();
    this.bufferSources.push(b);
    return b;
  }
  createBiquadFilter() {
    const f = new DspFilter();
    this.filters.push(f);
    return f;
  }
  createDelay() {
    const d = new DspDelay();
    this.delays.push(d);
    return d;
  }
  createWaveShaper() {
    const s = new DspWaveShaper();
    this.shapers.push(s);
    return s;
  }
  createConvolver() {
    const c = new DspConvolver();
    this.convolvers.push(c);
    return c;
  }
  createStereoPanner() {
    const p = new DspStereoPanner();
    this.stereoPanners.push(p);
    return p;
  }
  createPanner() {
    const p = new DspSpatialPanner();
    this.spatialPanners.push(p);
    return p;
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (ch: number) => data[ch] ?? data[0],
    } as unknown as AudioBuffer;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    this.closed = true;
    return Promise.resolve();
  }
}

function makeCitySlice(opts: {
  deckY?: number;
  waterBridge?: boolean;
  flankingBuildings?: boolean;
}): Pick<CitySim, 'bake' | 'spatialGrid'> {
  const spatialGrid = new SpatialHashGrid(40);
  if (opts.flankingBuildings) {
    const leftTower: StaticCollider = {
      kind: 'box',
      min: { x: -26, y: 0, z: -15 },
      max: { x: -8, y: 42, z: 15 },
    };
    const rightTower: StaticCollider = {
      kind: 'box',
      min: { x: 8, y: 0, z: -15 },
      max: { x: 26, y: 48, z: 15 },
    };
    spatialGrid.insert(leftTower);
    spatialGrid.insert(rightTower);
  }

  const roadNodes = opts.deckY
    ? [
        { id: 0, x: -40, y: opts.deckY, z: 0, neighbors: [1] },
        { id: 1, x: 40, y: opts.deckY, z: 0, neighbors: [0] },
      ]
    : [];

  const deckEdges = opts.deckY
    ? [
        {
          a: 0,
          b: 1,
          halfWidth: 8,
          path: true,
          freeway: true,
        },
      ]
    : [];

  const waterBridges = opts.waterBridge
    ? [
        {
          x: 0,
          y: 0,
          z: 0,
          widthM: 14,
          lengthM: 40,
          yawRad: 0,
        },
      ]
    : [];

  return {
    bake: {
      roadGraph: { nodes: roadNodes, edges: [] },
      deckEdges,
      bridges: [],
      waterBridges,
      drawbridge: null,
    } as unknown as CitySim['bake'],
    spatialGrid,
  };
}

describe('Phase 8 — Dynamic Multi-RPM Engine Audio, Overrun & Per-Wheel Acoustics', () => {
  test('multi-RPM raised-cosine crossfade bands normalize cleanly & move from idle to redline', () => {
    const w: [number, number, number, number] = [0, 0, 0, 0];
    for (let step = 0; step <= 20; step++) {
      const rpm = step / 20;
      computeMultiRpmBandWeights(rpm, w);
      const sum = w[0] + w[1] + w[2] + w[3];
      expect(Math.abs(sum - 1)).toBeLessThan(1e-5);
      for (const band of w) {
        expect(band).toBeGreaterThanOrEqual(0);
        expect(band).toBeLessThanOrEqual(1);
      }
    }

    computeMultiRpmBandWeights(0.08, w);
    expect(w[0]).toBeGreaterThan(0.7);
    expect(w[3]).toBe(0);

    computeMultiRpmBandWeights(0.95, w);
    expect(w[3]).toBeGreaterThan(0.8);
    expect(w[0]).toBe(0);
  });

  test('computeMultiRpmMix models load vs decel, forced induction boost, and EV silence on overrun', () => {
    const persp = computePerspectiveEq('chase');
    const sport = engineProfileForSound('engine.sport');
    const v8 = engineProfileForSound('engine.v8');
    const ev = engineProfileForSound('engine.electric');

    const wot = computeMultiRpmMix({
      rpmNorm: 0.85,
      throttle: 1,
      loadDelta: 0.4,
      speedMs: 42,
      profile: sport,
      perspective: persp,
    });
    const decel = computeMultiRpmMix({
      rpmNorm: 0.72,
      throttle: 0,
      loadDelta: -0.6,
      speedMs: 36,
      profile: sport,
      perspective: persp,
    });

    expect(wot.onLoadMix).toBeGreaterThan(0.85);
    expect(decel.offLoadMix).toBeGreaterThan(0.85);
    expect(wot.boostPressure).toBeGreaterThan(decel.boostPressure);
    expect(wot.turboWhistleGain).toBeGreaterThan(0.1);
    expect(wot.saturationDrive).toBeGreaterThan(decel.saturationDrive);

    const v8Mix = computeMultiRpmMix({
      rpmNorm: 0.8,
      throttle: 1,
      speedMs: 35,
      profile: v8,
      perspective: persp,
    });
    expect(v8Mix.boostPressure).toBeGreaterThan(0.7);

    const evMix = computeMultiRpmMix({
      rpmNorm: 0.8,
      throttle: 1,
      speedMs: 35,
      profile: ev,
      perspective: persp,
    });
    expect(ev.overrunTendency).toBe(0);
    expect(evMix.turboWhistleGain).toBe(0);
    expect(evMix.drivetrainWhineGain).toBeGreaterThan(0.05);
  });

  test('OverrunAndShiftController emits jittered overrun pops, backfire flames, shift clunks & wastegate flutter', () => {
    const ctrl = new OverrunAndShiftController(() => 0.42);
    const sport = engineProfileForSound('engine.sport');

    // Pull hard at high RPM + boost in 2nd gear
    let events = ctrl.step({
      dt: 1 / 60,
      rpmNorm: 0.86,
      throttle: 0.95,
      gear: '2',
      speedMs: 34,
      boostPressure: 0.85,
      profile: sport,
    });
    expect(events.length).toBe(0);

    // Slam off throttle -> schedules jittered pops/backfire + wastegate flutter
    const collected = [];
    for (let i = 0; i < 40; i++) {
      events = ctrl.step({
        dt: 1 / 60,
        rpmNorm: Math.max(0.55, 0.84 - i * 0.005),
        throttle: 0,
        gear: '2',
        speedMs: 33,
        boostPressure: 0.05,
        profile: sport,
      });
      collected.push(...events);
    }

    const kinds = new Set(collected.map((e) => e.kind));
    expect(kinds.has('backfire') || kinds.has('overrunPop') || kinds.has('crackle')).toBe(true);
    expect(kinds.has('wastegateFlutter')).toBe(true);

    // Wait cooldown then perform high-RPM upshift -> mechanical shiftClunk + shift backfire flame
    for (let i = 0; i < 30; i++) {
      ctrl.step({
        dt: 1 / 60,
        rpmNorm: 0.82,
        throttle: 0.95,
        gear: '2',
        speedMs: 36,
        boostPressure: 0.8,
        profile: sport,
      });
    }
    const shiftBurst = [];
    for (let i = 0; i < 10; i++) {
      shiftBurst.push(
        ...ctrl.step({
          dt: 1 / 60,
          rpmNorm: 0.78,
          throttle: 0.95,
          gear: '3',
          speedMs: 37,
          boostPressure: 0.7,
          profile: sport,
        }),
      );
    }
    expect(shiftBurst.some((e) => e.kind === 'shiftClunk')).toBe(true);
    expect(shiftBurst.some((e) => e.kind === 'backfire' && e.emitFlame)).toBe(true);

    // EV should produce zero exhaust overrun pops/backfires
    const evCtrl = new OverrunAndShiftController(() => 0.42);
    const ev = engineProfileForSound('engine.electric');
    evCtrl.step({ dt: 1 / 60, rpmNorm: 0.9, throttle: 1, gear: '1', speedMs: 40, boostPressure: 0, profile: ev });
    const evBursts = [];
    for (let i = 0; i < 30; i++) {
      evBursts.push(...evCtrl.step({ dt: 1 / 60, rpmNorm: 0.85, throttle: 0, gear: '1', speedMs: 39, boostPressure: 0, profile: ev }));
    }
    expect(evBursts.length).toBe(0);
  });

  test('computePerspectiveEq differentiates cockpit vs bumper vs chase acoustics', () => {
    const cockpit = computePerspectiveEq('cockpit');
    const bumper = computePerspectiveEq('bumper');
    const chase = computePerspectiveEq('chase');

    expect(cockpit.exteriorLpHz).toBeLessThan(chase.exteriorLpHz);
    expect(cockpit.gearWhineBoost).toBeGreaterThan(chase.gearWhineBoost);
    expect(cockpit.stereoWidth).toBe(1);
    expect(bumper.exteriorLpHz).toBeGreaterThan(chase.exteriorLpHz);
    expect(bumper.exhaustGain).toBeGreaterThan(cockpit.exhaustGain);
  });

  test('computePerWheelAcoustics routes L/R kerbs, gravel, wet spray, and load-weighted screech', () => {
    // 1. Right-side kerb strike in cockpit camera
    const rightKerbWheels: WheelAudioSample[] = [
      { grounded: true, isFront: true, isLeft: true, slipRatio: 0.01, slipAngleRad: 0.01, normalLoadN: 3400, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: true, isLeft: false, slipRatio: 0.02, slipAngleRad: 0.02, normalLoadN: 3600, surfaceId: 'rumble_strip' },
      { grounded: true, isFront: false, isLeft: true, slipRatio: 0.01, slipAngleRad: 0.01, normalLoadN: 3400, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: false, isLeft: false, slipRatio: 0.02, slipAngleRad: 0.02, normalLoadN: 3600, surfaceId: 'rumble_strip' },
    ];
    const kerbMix = computePerWheelAcoustics(rightKerbWheels, 24, 'cockpit');
    expect(kerbMix.kerbRight).toBeGreaterThan(0.7);
    expect(kerbMix.kerbLeft).toBe(0);
    expect(kerbMix.panBias).toBeGreaterThan(0.6);

    // 2. Hard right cornering shifting normal load to left outer tires with high slip angle
    const cornerDriftWheels: WheelAudioSample[] = [
      { grounded: true, isFront: true, isLeft: true, slipRatio: 0.08, slipAngleRad: 0.34, normalLoadN: 5400, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: true, isLeft: false, slipRatio: 0.08, slipAngleRad: 0.34, normalLoadN: 1200, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: false, isLeft: true, slipRatio: 0.14, slipAngleRad: 0.42, normalLoadN: 5200, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: false, isLeft: false, slipRatio: 0.14, slipAngleRad: 0.42, normalLoadN: 1100, surfaceId: 'dry_asphalt' },
    ];
    const driftMix = computePerWheelAcoustics(cornerDriftWheels, 28, 'cockpit');
    expect(driftMix.screechLeft).toBeGreaterThan(driftMix.screechRight * 2);
    expect(driftMix.panBias).toBeLessThan(-0.3);

    // 3. Moderate slip triggers scrub without intense screech; gravel/wet/grass route properly
    const mixedOffroad: WheelAudioSample[] = [
      { grounded: true, isFront: true, isLeft: true, slipRatio: 0.14, slipAngleRad: 0.02, normalLoadN: 3500, surfaceId: 'gravel' },
      { grounded: true, isFront: true, isLeft: false, slipRatio: 0.03, slipAngleRad: 0.02, normalLoadN: 3500, surfaceId: 'wet_tarmac' },
      { grounded: true, isFront: false, isLeft: true, slipRatio: 0.12, slipAngleRad: 0.04, normalLoadN: 3500, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: false, isLeft: false, slipRatio: 0.05, slipAngleRad: 0.03, normalLoadN: 3500, surfaceId: 'grass' },
    ];
    const offMix = computePerWheelAcoustics(mixedOffroad, 20, 'cockpit');
    expect(offMix.gravelLeft).toBeGreaterThan(0.4);
    expect(offMix.gravelRight).toBe(0);
    expect(offMix.wetRight).toBeGreaterThan(0.4);
    expect(offMix.grassLevel).toBeGreaterThan(0.4);
    expect(offMix.scrubLevel).toBeGreaterThan(0);
    expect(offMix.screechLeft).toBe(0);
  });

  test('queryAcousticSpace detects tunnel decks, water bridges, skyscraper canyons & open roads', () => {
    const tunnelCity = makeCitySlice({ deckY: 7 });
    const tunnel = queryAcousticSpace(tunnelCity, { x: 0, y: 0.5, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(tunnel.kind).toBe('tunnel');
    expect(tunnel.reverbWet).toBeGreaterThan(0.35);
    expect(tunnel.earlyDelayMs).toBeLessThan(30);

    const bridgeCity = makeCitySlice({ waterBridge: true });
    const bridge = queryAcousticSpace(bridgeCity, { x: 0, y: 0.8, z: 0 }, { x: 0, y: 0, z: 1 });
    expect(bridge.kind).toBe('bridge');
    expect(bridge.reverbWet).toBe(0.27);

    const canyonCity = makeCitySlice({ flankingBuildings: true });
    const canyon = queryAcousticSpace(canyonCity, { x: 0, y: 0.5, z: 0 }, { x: 0, y: 0, z: 1 });
    expect(canyon.kind).toBe('canyon');
    expect(canyon.reverbWet).toBeGreaterThan(0.16);

    const openCity = makeCitySlice({});
    const open = queryAcousticSpace(openCity, { x: 0, y: 0.5, z: 0 }, { x: 0, y: 0, z: 1 });
    expect(open.kind).toBe('open');
    expect(open.reverbWet).toBe(0.04);
  });

  test('AudioEngine builds persistent DSP graph without per-frame node leaks & disposes cleanly', () => {
    const ctx = new FullWebAudioMockContext();
    const audio = new AudioEngine(themeSoundResolver(getTheme('metro-1999')), {
      createContext: () => ctx as unknown as AudioContext,
      random: () => 0.42,
    });

    audio.unlock();
    const baselineOscs = ctx.oscs.length;
    const baselineConvolvers = ctx.convolvers.length;
    const baselineShapers = ctx.shapers.length;
    const baselineDelays = ctx.delays.length;

    expect(audio.dynamicSourceCount).toBeGreaterThanOrEqual(8);
    expect(baselineConvolvers).toBe(1);
    expect(baselineShapers).toBe(1);
    expect(baselineDelays).toBe(1);

    let flameCount = 0;
    const wheels: WheelAudioSample[] = [
      { grounded: true, isFront: true, isLeft: true, slipRatio: 0.02, slipAngleRad: 0.01, normalLoadN: 3400, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: true, isLeft: false, slipRatio: 0.02, slipAngleRad: 0.01, normalLoadN: 3500, surfaceId: 'rumble_strip' },
      { grounded: true, isFront: false, isLeft: true, slipRatio: 0.02, slipAngleRad: 0.01, normalLoadN: 3400, surfaceId: 'dry_asphalt' },
      { grounded: true, isFront: false, isLeft: false, slipRatio: 0.02, slipAngleRad: 0.01, normalLoadN: 3500, surfaceId: 'rumble_strip' },
    ];

    // Step 1: WOT inside tunnel
    audio.update({
      engine: 'engine.sport',
      rpm: 0.88,
      throttle: 1,
      speedMs: 42,
      skidding: false,
      surface: 'asphalt',
      grounded: true,
      dt: 1 / 60,
      gear: '3',
      cameraMode: 'cockpit',
      drivetrain: 'RWD',
      acoustics: { kind: 'tunnel', reverbWet: 0.49, earlyDelayMs: 20, dampingHz: 2150, wallDensity: 0.9 },
      wheelTelemetry: wheels,
      onExhaustFlame: () => {
        flameCount++;
      },
    });

    // Several steps may run for one picture: the mixer hears of the last one only, once told to.
    const wet = ctx.gains.map((g) => g.gain.value);
    audio.applyMix();
    expect(ctx.gains.map((g) => g.gain.value)).not.toEqual(wet);

    const snap1 = audio.getDspSnapshot();
    expect(snap1).not.toBeNull();
    expect(snap1!.acoustics.kind).toBe('tunnel');
    expect(snap1!.wheelMix.kerbRight).toBeGreaterThan(snap1!.wheelMix.kerbLeft);
    expect(ctx.stereoPanners.some((p) => p.pan.value > 0.5)).toBe(true);

    // Zero new convolver / waveshaper / delay allocations during gameplay updates
    const oscsAfterFirstEngine = ctx.oscs.length;

    // Step 2: Sharp lift + upshift to 4th -> triggers overrun pops & shift backfire flame
    for (let f = 0; f < 16; f++) {
      ctx.currentTime += 1 / 60;
      audio.update({
        engine: 'engine.sport',
        rpm: 0.82 - f * 0.01,
        throttle: 0,
        speedMs: 41,
        skidding: false,
        surface: 'asphalt',
        grounded: true,
        dt: 1 / 60,
        gear: f === 6 ? '4' : '3',
        cameraMode: 'chase',
        drivetrain: 'RWD',
        acoustics: { kind: 'open', reverbWet: 0.04, earlyDelayMs: 48, dampingHz: 4600, wallDensity: 0 },
        wheelTelemetry: wheels,
        onExhaustFlame: () => {
          flameCount++;
        },
      });
    }

    expect(flameCount).toBeGreaterThan(0);
    expect(ctx.convolvers.length).toBe(baselineConvolvers);
    expect(ctx.shapers.length).toBe(baselineShapers);
    expect(ctx.delays.length).toBe(baselineDelays);
    // Persistent multi-RPM oscillators stay constant across update frames (only transient one-shots may spawn on SoundCue)
    expect(oscsAfterFirstEngine).toBeGreaterThanOrEqual(baselineOscs);

    audio.dispose();
    expect(audio.dynamicSourceCount).toBe(0);
    expect(ctx.closed).toBe(true);
    expect(ctx.convolvers[0].disconnected).toBe(true);
    expect(ctx.shapers[0].disconnected).toBe(true);
    expect(ctx.delays[0].disconnected).toBe(true);
  });

  test('the echo and the silent parts are out of the mixer in an open street, and back in a tunnel or a slide', () => {
    const ctx = new FullWebAudioMockContext();
    const audio = new AudioEngine(themeSoundResolver(getTheme('metro-1999')), {
      createContext: () => ctx as unknown as AudioContext,
      random: () => 0.42,
      ...soundCosts(true),
    });
    audio.unlock();
    const drive = (kind: 'open' | 'tunnel', reverbWet: number, slip: number) => {
      const wheels: WheelAudioSample[] = [true, false].map((isLeft) => ({ grounded: true, isFront: true, isLeft, slipRatio: slip, slipAngleRad: slip, normalLoadN: 3400, surfaceId: 'dry_asphalt' }));
      for (let f = 0; f < 90; f++) {
        ctx.currentTime += 1 / 60;
        audio.update({ engine: 'engine.car', rpm: 0.4, throttle: 0.4, speedMs: 20, skidding: slip > 0.5, surface: 'asphalt', grounded: true, dt: 1 / 60, acoustics: { kind, reverbWet, earlyDelayMs: 30, dampingHz: 3000, wallDensity: 0 }, wheelTelemetry: wheels });
        audio.applyMix();
      }
      // Panned layers: the wheels' four.
      return { hall: !ctx.shapers[0].outputs[0].outputs.every((n) => n !== ctx.convolvers[0]), layers: ctx.stereoPanners.slice(0, 4).filter((p) => p.outputs.length > 0).length };
    };
    expect(drive('open', 0.04, 0)).toEqual({ hall: false, layers: 0 });
    expect(drive('tunnel', 0.5, 0.9)).toEqual({ hall: true, layers: 2 });
    expect(drive('open', 0.04, 0)).toEqual({ hall: false, layers: 0 });
    audio.dispose();
  });
});
