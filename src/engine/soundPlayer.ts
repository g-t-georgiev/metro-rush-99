import type { SoundBus, SoundDefinition } from '@metro/content';
import { Plug, type RestRules, unwireWhenOver } from './audioNodes';

/**
 * Plays sound definitions (`content/sounds/*.json`) on Web Audio. The engine
 * knows how to build a graph from data; what a sound is — its oscillators,
 * noise, audio files, filters, envelopes and parameter bindings — lives in the
 * definition. Per voice:
 *
 *   source (oscillator | noise | sample) → filter? → envelope → voice gain
 *     → sound gain (`master.gain`) → play gain → pan? → bus
 */

/** Exponential ramps can't reach 0; this is "silent". */
export const SILENT_GAIN = 1e-4;
/** A one-shot synth voice with no envelope sounds this long. */
const UNENVELOPED_ONE_SHOT_S = 0.5;
/** Fade used to stop a loop that has no envelope release. */
const STOP_FADE_S = 0.03;
/** Sources stop this long after their gain reaches silence. */
const STOP_PAD_S = 0.01;

type Voice = SoundDefinition['voices'][number];
type Envelope = NonNullable<Voice['envelope']>;

export interface PlayOptions {
  /** Multiplies the sound's level (e.g. impact intensity); 1 by default. */
  gain?: number;
  /** Transposes every voice: 2 is an octave up. Multiplies the variant pitch. */
  pitch?: number;
  /** -1 left .. 1 right. */
  pan?: number;
  /** Starting values for the sound's params. */
  params?: Record<string, number>;
  /**
   * Where the sound is in the world. A placed sound goes through a PannerNode,
   * so it fades with distance and comes from its side of the listener
   * (`AudioEngine.setListener`). `pan` is ignored then.
   */
  position?: SoundPosition;
  /** How a placed sound fades with distance; defaults suit a car-sized source. */
  spatial?: SpatialOptions;
}

export interface SoundPosition {
  x: number;
  y: number;
  z: number;
}

export interface SpatialOptions {
  /** Metres at which the sound plays at full level. */
  refDistance?: number;
  /** Beyond this the sound gets no quieter. */
  maxDistance?: number;
  /** How quickly it fades past `refDistance` (inverse distance model). */
  rolloff?: number;
}

/** Defaults for placed sounds: full level within 7 m, inverse fade after. */
export const DEFAULT_SPATIAL: Required<SpatialOptions> = { refDistance: 7, maxDistance: 400, rolloff: 1.15 };

/** A playing sound. One-shots end on their own; loops run until `stop`. */
export interface SoundHandle {
  readonly id: string;
  /** Sets a game value the definition binds (rpm, level…); unknown names are ignored. */
  setParam(name: string, value: number): void;
  /** Moves a placed sound; does nothing for one played without a position. */
  setPosition(x: number, y: number, z: number): void;
  /** Sets the play level (what `PlayOptions.gain` started), gliding briefly. */
  setGain(gain: number): void;
  /** How loud a loop is now, 0..1: one that stays at 0 costs nothing after a while. Call it every step or picture. */
  heardAt(level: number): void;
  /** Releases the voices (their envelope release, else a short fade). */
  stop(): void;
}

/** Loads and decodes an audio file; rejects when it can't. */
export type SampleLoader = (url: string) => Promise<AudioBuffer>;

export interface SoundPlayerOptions {
  /** Defaults to fetch + `decodeAudioData`. */
  loadSample?: SampleLoader;
  /** Jitter, variants and noise; defaults to Math.random. */
  random?: () => number;
  /** When a loop nobody hears rests; without it they never do. */
  rest?: Readonly<RestRules>;
}

interface BuiltVoice {
  source: AudioScheduledSourceNode;
  osc: OscillatorNode | null;
  buffer: AudioBufferSourceNode | null;
  filter: BiquadFilterNode | null;
  envelope: GainNode;
  gain: GainNode;
  def: Voice;
}

export class SoundPlayer {
  private readonly loadSample: SampleLoader;
  private readonly random: () => number;
  private readonly rest: Readonly<RestRules> | undefined;
  private readonly samples = new Map<string, AudioBuffer | 'loading' | 'failed'>();
  private readonly noise = new Map<string, AudioBuffer>();

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly busOut: (bus: SoundBus) => AudioNode,
    options: SoundPlayerOptions = {},
  ) {
    this.random = options.random ?? Math.random;
    this.rest = options.rest;
    this.loadSample =
      options.loadSample ??
      (async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
        return ctx.decodeAudioData(await res.arrayBuffer());
      });
  }

  /** Starts loading every audio file the sounds use, so their first play isn't silent. */
  preload(sounds: Iterable<SoundDefinition>): Promise<void> {
    const loads: Promise<void>[] = [];
    for (const sound of sounds) {
      for (const { source } of sound.voices) {
        if (source.type === 'sample') loads.push(this.ensureSample(source.url));
        else if (source.type === 'noise') this.noiseBuffer(source.color);
      }
    }
    return Promise.all(loads).then(() => undefined);
  }

  /** Whether an audio file is decoded and ready. */
  isLoaded(url: string): boolean {
    return typeof this.samples.get(url) === 'object';
  }

  /**
   * Plays a sound. A voice whose audio file isn't loaded yet is left out (and
   * its file starts loading); returns null when no voice could play.
   */
  play(sound: SoundDefinition, options: PlayOptions = {}): SoundHandle | null {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const v = sound.variants;
    const pitch = (options.pitch ?? 1) * (v?.pitch ? this.between(v.pitch) : 1);
    const level = (options.gain ?? 1) * (v?.gain ? this.between(v.gain) : 1);

    const soundGain = ctx.createGain();
    soundGain.gain.value = sound.gain;
    const playGain = ctx.createGain();
    playGain.gain.value = level;
    soundGain.connect(playGain);
    let out: AudioNode = playGain;
    let panner: PannerNode | null = null;
    if (options.position && typeof ctx.createPanner === 'function') {
      const sp = { ...DEFAULT_SPATIAL, ...options.spatial };
      panner = ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = sp.refDistance;
      panner.maxDistance = sp.maxDistance;
      panner.rolloffFactor = sp.rolloff;
      placeNode(panner, options.position.x, options.position.y, options.position.z);
      playGain.connect(panner);
      out = panner;
    } else if (options.pan !== undefined && options.pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, options.pan));
      playGain.connect(panner);
      out = panner;
    }
    const bus = this.busOut(sound.bus);
    out.connect(bus);
    const plug = this.rest && sound.loop ? new Plug(out, bus, this.rest) : null;

    const voices: (BuiltVoice | null)[] = sound.voices.map((def) => this.buildVoice(def, sound.loop, pitch, soundGain));
    if (voices.every((x) => x === null)) {
      out.disconnect();
      return null;
    }

    for (const voice of voices) {
      if (!voice) continue;
      const start = now + voice.def.delayMs / 1000;
      const end = sound.loop ? null : start + this.oneShotLength(voice);
      if (voice.def.envelope) scheduleEnvelope(voice.envelope.gain, voice.def.envelope, start, !sound.loop);
      voice.source.start(start);
      if (end !== null) voice.source.stop(end + STOP_PAD_S);
    }

    const built = voices.filter((voice) => voice !== null);
    unwireWhenOver(
      built.map((voice) => voice.source),
      [...built.flatMap(({ source, filter, envelope, gain }) => (filter ? [source, filter, envelope, gain] : [source, envelope, gain])), soundGain, playGain, out],
    );

    // Bindings that drive the same target add up; a param not set yet counts at the low end of its range.
    const values: Record<string, number> = {};
    const bindings = Object.entries(sound.params ?? {});
    const apply = (target: string, glide: boolean) => {
      const param = this.targetParam(target, voices, soundGain);
      if (!param) return;
      let sum = 0;
      let smoothMs = 0;
      for (const [name, binding] of bindings) {
        for (const drive of binding.drives) {
          if (drive.target !== target) continue;
          sum += mapBinding(values[name] ?? binding.range[0], binding.range, drive.map, drive.curve);
          if (name in values) smoothMs = Math.max(smoothMs, binding.smoothMs);
        }
      }
      if (target.endsWith('freqHz')) sum *= pitch;
      const t = ctx.currentTime;
      if (glide && smoothMs > 0) param.setTargetAtTime(sum, t, smoothMs / 1000);
      else param.setValueAtTime(sum, t);
    };
    const targetsOf = (names: string[]) =>
      new Set(names.flatMap((name) => sound.params?.[name]?.drives.map((d) => d.target) ?? []));
    // Starting values land at once, not by a glide from the definition's defaults.
    if (options.params) {
      const names = Object.keys(options.params).filter((n) => sound.params?.[n] && Number.isFinite(options.params![n]));
      for (const n of names) values[n] = options.params[n];
      for (const target of targetsOf(names)) apply(target, false);
    }

    let stopped = false;
    return {
      id: sound.id,
      setPosition: (x, y, z) => {
        if (panner && !stopped) placeNode(panner, x, y, z);
      },
      setGain: (gain) => {
        if (stopped || !Number.isFinite(gain)) return;
        playGain.gain.setTargetAtTime(Math.max(0, gain), ctx.currentTime, 0.05);
      },
      heardAt: (level) => {
        if (!stopped) plug?.level(level, ctx.currentTime);
      },
      setParam: (name, value) => {
        if (stopped || !sound.params?.[name] || !Number.isFinite(value) || values[name] === value) return;
        values[name] = value;
        for (const target of targetsOf([name])) apply(target, true);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        plug?.plugIn();
        const t = ctx.currentTime;
        for (const voice of voices) {
          if (!voice) continue;
          const release = voice.def.envelope ? voice.def.envelope.releaseMs / 1000 : 0;
          const fade = Math.max(release, STOP_FADE_S);
          const g = voice.envelope.gain;
          g.cancelScheduledValues(t);
          g.setValueAtTime(g.value, t);
          g.setTargetAtTime(0, t, fade / 4);
          try {
            voice.source.stop(t + fade + STOP_PAD_S);
          } catch {
            // already stopped (a one-shot that ended)
          }
        }
      },
    };
  }

  private buildVoice(def: Voice, loop: boolean, pitch: number, into: AudioNode): BuiltVoice | null {
    const ctx = this.ctx;
    const src = def.source;
    let source: AudioScheduledSourceNode;
    let osc: OscillatorNode | null = null;
    let buffer: AudioBufferSourceNode | null = null;
    const delay = def.delayMs / 1000;

    if (src.type === 'oscillator') {
      osc = ctx.createOscillator();
      osc.type = src.wave;
      const hz = src.freqHz * pitch;
      osc.frequency.value = hz;
      const jitter = src.jitterCents ? (this.random() * 2 - 1) * src.jitterCents : 0;
      osc.detune.value = (src.detuneCents ?? 0) + jitter;
      if (src.glide) {
        const t = ctx.currentTime + delay;
        osc.frequency.setValueAtTime(hz, t);
        osc.frequency.exponentialRampToValueAtTime(src.glide.toHz * pitch, t + src.glide.ms / 1000);
      }
      source = osc;
    } else {
      const data = src.type === 'noise' ? this.noiseBuffer(src.color) : this.sampleBuffer(src.url);
      if (!data) return null;
      buffer = ctx.createBufferSource();
      buffer.buffer = data;
      buffer.loop = loop || src.type === 'noise';
      buffer.playbackRate.value = (src.type === 'sample' ? (src.playbackRate ?? 1) : 1) * pitch;
      source = buffer;
    }

    let node: AudioNode = source;
    let filter: BiquadFilterNode | null = null;
    if (def.filter) {
      filter = ctx.createBiquadFilter();
      filter.type = def.filter.type;
      filter.frequency.value = def.filter.freqHz * pitch;
      if (def.filter.q !== undefined) filter.Q.value = def.filter.q;
      if (def.filter.gainDb !== undefined) filter.gain.value = def.filter.gainDb;
      node.connect(filter);
      node = filter;
    }
    const envelope = ctx.createGain();
    envelope.gain.value = 1;
    const gain = ctx.createGain();
    gain.gain.value = def.gain;
    node.connect(envelope);
    envelope.connect(gain);
    gain.connect(into);
    return { source, osc, buffer, filter, envelope, gain, def };
  }

  /** Seconds a one-shot voice sounds, from its own start. */
  private oneShotLength(voice: BuiltVoice): number {
    const env = voice.def.envelope;
    if (env) return envelopeLength(env);
    if (voice.buffer?.buffer && voice.def.source.type === 'sample') {
      return voice.buffer.buffer.duration / Math.max(voice.buffer.playbackRate.value, 1e-3);
    }
    return UNENVELOPED_ONE_SHOT_S;
  }

  private targetParam(target: string, voices: (BuiltVoice | null)[], soundGain: GainNode): AudioParam | null {
    if (target === 'master.gain') return soundGain.gain;
    const m = /^voices\[(\d+)\]\.(.+)$/.exec(target);
    const voice = m ? voices[Number(m[1])] : null;
    if (!m || !voice) return null;
    switch (m[2]) {
      case 'source.freqHz':
        return voice.osc?.frequency ?? null;
      case 'source.playbackRate':
        return voice.buffer?.playbackRate ?? null;
      case 'filter.freqHz':
        return voice.filter?.frequency ?? null;
      case 'filter.q':
        return voice.filter?.Q ?? null;
      case 'gain':
        return voice.gain.gain;
      default:
        return null;
    }
  }

  private between([a, b]: readonly [number, number]): number {
    return a + (b - a) * this.random();
  }

  private sampleBuffer(url: string): AudioBuffer | null {
    const entry = this.samples.get(url);
    if (typeof entry === 'object') return entry;
    if (entry === undefined) void this.ensureSample(url);
    return null;
  }

  private ensureSample(url: string): Promise<void> {
    if (this.samples.has(url)) return Promise.resolve();
    this.samples.set(url, 'loading');
    return this.loadSample(url).then(
      (buf) => void this.samples.set(url, buf),
      () => void this.samples.set(url, 'failed'),
    );
  }

  /** One second of noise per colour, looped; made once per context. */
  private noiseBuffer(color: 'white' | 'pink' | 'brown'): AudioBuffer {
    const cached = this.noise.get(color);
    if (cached) return cached;
    const n = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
    fillNoise(buf.getChannelData(0), color, this.random);
    this.noise.set(color, buf);
    return buf;
  }
}

/** Puts a panner (or the listener) at a point, through AudioParams where the browser has them. */
export function placeNode(node: PannerNode, x: number, y: number, z: number): void {
  if (node.positionX) {
    node.positionX.value = x;
    node.positionY.value = y;
    node.positionZ.value = z;
  } else {
    (node as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(x, y, z);
  }
}

/** Clamps `value` into `range` and maps it onto `map`, linearly or exponentially. */
export function mapBinding(
  value: number,
  range: readonly [number, number],
  map: readonly [number, number],
  curve: 'linear' | 'exp' = 'linear',
): number {
  const [lo, hi] = range;
  const span = hi - lo;
  const u = span === 0 ? 0 : Math.max(0, Math.min(1, (value - lo) / span));
  if (curve === 'exp' && map[0] > 0 && map[1] > 0) return map[0] * Math.pow(map[1] / map[0], u);
  return map[0] + (map[1] - map[0]) * u;
}

/** Seconds from a one-shot envelope's start to silence. */
export function envelopeLength(env: Envelope): number {
  const ad = (env.attackMs + (env.decayMs ?? 0)) / 1000;
  return (env.sustain ?? 1) > SILENT_GAIN ? ad + env.releaseMs / 1000 : ad;
}

/**
 * Attack to 1, decay to sustain, and (for a one-shot) release to silence
 * right after. A sustain of 1 makes the decay a hold.
 */
export function scheduleEnvelope(g: AudioParam, env: Envelope, start: number, oneShot: boolean): void {
  const a = env.attackMs / 1000;
  const d = (env.decayMs ?? 0) / 1000;
  const sustain = Math.max(env.sustain ?? 1, SILENT_GAIN);
  g.setValueAtTime(a > 0 ? SILENT_GAIN : 1, start);
  if (a > 0) g.exponentialRampToValueAtTime(1, start + a);
  if (d > 0) {
    if (sustain < 1) g.exponentialRampToValueAtTime(sustain, start + a + d);
    else g.setValueAtTime(1, start + a + d);
  }
  if (oneShot && sustain > SILENT_GAIN && env.releaseMs > 0) {
    g.exponentialRampToValueAtTime(SILENT_GAIN, start + a + d + env.releaseMs / 1000);
  }
}

function fillNoise(data: Float32Array, color: 'white' | 'pink' | 'brown', random: () => number): void {
  let b0 = 0, b1 = 0, b2 = 0, last = 0;
  for (let i = 0; i < data.length; i++) {
    const white = random() * 2 - 1;
    if (color === 'white') data[i] = white;
    else if (color === 'pink') {
      // Paul Kellet's economy pink filter
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.2;
    } else {
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.5;
    }
  }
}
