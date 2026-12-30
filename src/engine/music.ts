import { MUSIC_SCALES, StationDefinition, StationInstrument, StationTrack } from '@metro/content';
import { clamp } from '@metro/sim/engine/math';
import { unwireWhenOver } from './audioNodes';
import { SILENT_GAIN } from './soundPlayer';

/**
 * The in-car radio (roadmap 4.7): plays a station definition
 * (`content/stations/*.json`) live on Web Audio. Each fixed step `update`
 * schedules the notes of the next fraction of a second ahead of the audio
 * clock, so timing stays tight however the frame rate wobbles.
 *
 *   note: source(s) → filter? → envelope → instrument gain → pan → station gain
 *     → intensity filter → out (the music bus)
 */

/** How far ahead of the audio clock notes are scheduled. */
const LOOKAHEAD_S = 0.2;
/** Station change: the old one fades out over this, the new one starts after it. */
const SWITCH_FADE_S = 0.35;
/** Intensity follows its target with this time constant, seconds. */
const INTENSITY_SMOOTH_S = 1.6;
/** Low-pass on the whole station: muffled when calm, open in a chase. */
const CALM_CUTOFF_HZ = 3800;
const CHASE_CUTOFF_HZ = 16000;
const ACCENT_GAIN = 1.35;
const STOP_PAD_S = 0.02;

/** MIDI note number to Hz (A4 = 69 = 440 Hz). */
export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * The MIDI note of a scale degree counted from a bar's chord root. Degrees
 * past the end of the scale wrap into the next octave (7 in a 7-note scale is
 * the octave), negative ones into the octave below.
 */
export function degreeToMidi(station: Pick<StationDefinition, 'rootMidi' | 'scale'>, chordRoot: number, degree: number, octave = 0): number {
  const scale = MUSIC_SCALES[station.scale];
  const d = chordRoot + degree;
  const n = scale.length;
  const oct = Math.floor(d / n);
  const idx = d - oct * n;
  return station.rootMidi + scale[idx] + 12 * (oct + octave);
}

/** One note or hit the scheduler decided to play. */
export interface ScheduledNote {
  track: number;
  /** Audio-clock seconds. */
  time: number;
  /** Seconds the note holds before its release. */
  duration: number;
  /** MIDI notes; empty for an unpitched hit. */
  midi: number[];
  accent: boolean;
}

/**
 * The notes one step of a station plays, as pure data (tested without audio).
 * `hits` counts each `note` track's hits so far, to walk its `degrees`.
 */
export function notesForStep(
  station: StationDefinition,
  step: number,
  time: number,
  stepSeconds: number,
  intensity: number,
  hits: number[],
): ScheduledNote[] {
  const out: ScheduledNote[] = [];
  const bar = Math.floor(step / station.stepsPerBar);
  const prog = station.progression;
  const chordRoot = prog[((bar % prog.length) + prog.length) % prog.length];
  station.tracks.forEach((track, ti) => {
    if (intensity < track.minIntensity || intensity > track.maxIntensity) return;
    const p = track.pattern;
    const i = step % p.length;
    const ch = p[i];
    if (ch !== 'x' && ch !== 'X') return;
    let hold = 1;
    while (hold < p.length && p[(i + hold) % p.length] === '-') hold++;
    out.push({
      track: ti,
      time,
      duration: hold * stepSeconds,
      midi: trackNotes(station, track, chordRoot, hits, ti),
      accent: ch === 'X',
    });
  });
  return out;
}

function trackNotes(station: StationDefinition, track: StationTrack, chordRoot: number, hits: number[], ti: number): number[] {
  const inst = station.instruments[track.instrument];
  if (!inst || inst.freqHz !== undefined || inst.source.type === 'noise') return [];
  if (track.play === 'chord') {
    return (track.degrees ?? [0, 2, 4]).map((d) => degreeToMidi(station, chordRoot, d, track.octave));
  }
  if (track.play === 'note') {
    const degrees = track.degrees ?? [0];
    const n = hits[ti] ?? 0;
    hits[ti] = n + 1;
    return [degreeToMidi(station, chordRoot, degrees[n % degrees.length], track.octave)];
  }
  return [degreeToMidi(station, chordRoot, (track.degrees ?? [0])[0], track.octave)];
}

/** Seconds per step: a bar of `stepsPerBar` steps is four beats. */
export function stepSeconds(station: Pick<StationDefinition, 'bpm' | 'stepsPerBar'>): number {
  return (60 / station.bpm) * (4 / station.stepsPerBar);
}

interface Playing {
  station: StationDefinition;
  gain: GainNode;
  nextStep: number;
  nextTime: number;
  hits: number[];
}

export class MusicPlayer {
  private readonly filter: BiquadFilterNode;
  private playing: Playing | null = null;
  private intensity = 0;
  private intensityTarget = 0;
  private lastUpdate = -1;
  private readonly noise = new Map<string, AudioBuffer>();

  constructor(
    private readonly ctx: BaseAudioContext,
    out: AudioNode,
    private readonly random: () => number = Math.random,
    private readonly aheadSec: number = LOOKAHEAD_S,
  ) {
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = CALM_CUTOFF_HZ;
    this.filter.connect(out);
  }

  /** The station on air, or null when the radio is off. */
  public get station(): StationDefinition | null {
    return this.playing?.station ?? null;
  }

  /** The smoothed intensity, 0..1. */
  public get currentIntensity(): number {
    return this.intensity;
  }

  /** Tunes to a station (null turns the radio off); the old one fades out. */
  public setStation(station: StationDefinition | null): void {
    if (this.playing?.station.id === station?.id) return;
    const now = this.ctx.currentTime;
    if (this.playing) {
      const g = this.playing.gain;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.setTargetAtTime(0, now, SWITCH_FADE_S / 4);
      const old = g;
      setTimeoutSafe(() => old.disconnect(), (SWITCH_FADE_S + 1.5) * 1000);
      this.playing = null;
    }
    if (!station) return;
    const gain = this.ctx.createGain();
    gain.gain.value = station.gain;
    gain.connect(this.filter);
    this.playing = { station, gain, nextStep: 0, nextTime: now + SWITCH_FADE_S, hits: [] };
  }

  /** How driven the music should be: 0 cruising .. 1 police chase. */
  public setIntensity(target: number): void {
    this.intensityTarget = clamp(target, 0, 1);
  }

  /** Schedules the notes due in the next moment; call every step. */
  public update(): void {
    const now = this.ctx.currentTime;
    const dt = this.lastUpdate < 0 ? 0 : Math.max(0, now - this.lastUpdate);
    this.lastUpdate = now;
    this.intensity += (this.intensityTarget - this.intensity) * (1 - Math.exp(-dt / INTENSITY_SMOOTH_S));
    const cutoff = CALM_CUTOFF_HZ * Math.pow(CHASE_CUTOFF_HZ / CALM_CUTOFF_HZ, this.intensity);
    this.filter.frequency.setTargetAtTime(Math.min(cutoff, this.ctx.sampleRate * 0.45), now, 0.1);

    const p = this.playing;
    if (!p) return;
    // After a stall (hidden tab), pick up from now instead of playing the backlog.
    if (p.nextTime < now - 0.25) p.nextTime = now + 0.05;
    const step = stepSeconds(p.station);
    while (p.nextTime < now + this.aheadSec) {
      const swing = p.nextStep % 2 === 1 ? p.station.swing * step : 0;
      for (const note of notesForStep(p.station, p.nextStep, p.nextTime + swing, step, this.intensity, p.hits)) {
        this.playNote(p, note);
      }
      p.nextStep++;
      p.nextTime += step;
    }
  }

  public dispose(): void {
    this.playing?.gain.disconnect();
    this.playing = null;
    this.filter.disconnect();
  }

  private playNote(p: Playing, note: ScheduledNote): void {
    const track = p.station.tracks[note.track];
    const inst = p.station.instruments[track.instrument];
    if (!inst) return;
    const level = inst.gain * track.gain * (note.accent ? ACCENT_GAIN : 1);
    const freqs = note.midi.length > 0 ? note.midi.map(midiToHz) : [inst.freqHz ?? 0];
    const perNote = level / Math.sqrt(freqs.length);
    for (const hz of freqs) this.playVoice(p.gain, inst, hz, note.time, note.duration, perNote);
  }

  private playVoice(out: AudioNode, inst: StationInstrument, hz: number, t: number, duration: number, level: number): void {
    const ctx = this.ctx;
    const env = ctx.createGain();
    const end = scheduleNoteEnvelope(env.gain, inst.envelope, t, duration);
    const amp = ctx.createGain();
    amp.gain.value = level;
    env.connect(amp);
    let tail: AudioNode = amp;
    if (inst.pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const pan = ctx.createStereoPanner();
      pan.pan.value = inst.pan;
      amp.connect(pan);
      tail = pan;
    }
    tail.connect(out);
    const nodes: AudioNode[] = [env, amp, tail];

    let into: AudioNode = env;
    if (inst.filter) {
      const f = ctx.createBiquadFilter();
      f.type = inst.filter.type;
      f.frequency.value = inst.filter.freqHz;
      if (inst.filter.q !== undefined) f.Q.value = inst.filter.q;
      if (inst.filter.gainDb !== undefined) f.gain.value = inst.filter.gainDb;
      f.connect(env);
      nodes.push(f);
      into = f;
    }

    const src = inst.source;
    if (src.type === 'noise') {
      const b = ctx.createBufferSource();
      b.buffer = this.noiseBuffer(src.color);
      b.loop = true;
      b.connect(into);
      b.start(t, this.random() * 0.5);
      b.stop(end + STOP_PAD_S);
      unwireWhenOver([b], [b, ...nodes]);
      return;
    }
    const copies = inst.unison?.voices ?? 1;
    const spread = inst.unison?.detuneCents ?? 0;
    const copyGain = copies > 1 ? ctx.createGain() : null;
    if (copyGain) {
      copyGain.gain.value = 1 / Math.sqrt(copies);
      copyGain.connect(into);
      nodes.push(copyGain);
    }
    const oscs: OscillatorNode[] = [];
    for (let c = 0; c < copies; c++) {
      const osc = ctx.createOscillator();
      osc.type = src.wave;
      osc.frequency.value = hz;
      if (copies > 1) osc.detune.value = spread * ((c / (copies - 1)) * 2 - 1);
      if (inst.drop) {
        osc.frequency.setValueAtTime(hz * inst.drop.ratio, t);
        osc.frequency.exponentialRampToValueAtTime(hz, t + inst.drop.ms / 1000);
      }
      osc.connect(copyGain ?? into);
      osc.start(t);
      osc.stop(end + STOP_PAD_S);
      oscs.push(osc);
    }
    unwireWhenOver(oscs, [...oscs, ...nodes]);
  }

  /** Two seconds of noise per colour, looped; made once. */
  private noiseBuffer(color: 'white' | 'pink' | 'brown'): AudioBuffer {
    const cached = this.noise.get(color);
    if (cached) return cached;
    const n = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < n; i++) {
      const w = this.random() * 2 - 1;
      if (color === 'white') data[i] = w;
      else if (color === 'pink') {
        b0 = 0.99765 * b0 + w * 0.099046;
        b1 = 0.963 * b1 + w * 0.2965164;
        b2 = 0.57 * b2 + w * 1.0526913;
        data[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
      } else {
        last = (last + 0.02 * w) / 1.02;
        data[i] = last * 3.5;
      }
    }
    this.noise.set(color, buf);
    return buf;
  }
}

/**
 * Attack, decay to sustain, hold to the end of the note, release. A zero
 * sustain is a drum hit: it ends after the decay. Returns when it is silent.
 */
export function scheduleNoteEnvelope(
  g: AudioParam,
  env: StationInstrument['envelope'],
  t: number,
  duration: number,
): number {
  const a = env.attackMs / 1000;
  const d = (env.decayMs ?? 0) / 1000;
  const r = env.releaseMs / 1000;
  const sustain = env.sustain ?? 1;
  g.setValueAtTime(a > 0 ? SILENT_GAIN : 1, t);
  if (a > 0) g.exponentialRampToValueAtTime(1, t + a);
  if (sustain <= SILENT_GAIN) {
    const end = t + a + Math.max(d, 0.01);
    g.exponentialRampToValueAtTime(SILENT_GAIN, end);
    return end;
  }
  const holdEnd = Math.max(t + a + d, t + duration);
  if (d > 0 && sustain < 1) g.exponentialRampToValueAtTime(sustain, t + a + d);
  g.setValueAtTime(sustain, holdEnd);
  const end = holdEnd + Math.max(r, 0.01);
  g.exponentialRampToValueAtTime(SILENT_GAIN, end);
  return end;
}

function setTimeoutSafe(fn: () => void, ms: number): void {
  if (typeof setTimeout === 'function') setTimeout(fn, ms);
}
