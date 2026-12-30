import { describe, expect, test } from 'bun:test';
import { buildCatalog, ContentFormat, parseContent, SoundDefinition } from '@metro/content';
import { AudioEngine, idleDrive, SoundCue, tyreLevels } from '../src/engine/audio';
import { MusicPlayer } from '../src/engine/music';
import { envelopeLength, mapBinding, SILENT_GAIN, SoundPlayer } from '../src/engine/soundPlayer';
import { PEOPLE_TUNING } from '@metro/sim/game/content/peopleTuning';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { CONTENT_FILES } from '@metro/sim/game/content/contentFiles.generated';
import { MIXER } from '../src/game/content/mixer';
import { themeSoundId, themeSoundResolver } from '../src/game/content/sounds';
import { getTheme } from '@metro/sim/game/content/themes';

// --- A fake Web Audio graph that records what is built and scheduled ---

type Ev = [string, ...number[]];
class FakeParam {
  events: Ev[] = [];
  constructor(public value: number) {}
  setValueAtTime(v: number, t: number) {
    this.events.push(['set', v, t]);
    this.value = v;
  }
  setTargetAtTime(v: number, t: number, k: number) {
    this.events.push(['target', v, t, k]);
    this.value = v;
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.events.push(['exp', v, t]);
  }
  cancelScheduledValues(t: number) {
    this.events.push(['cancel', t]);
  }
}
class FakeNode {
  outputs: FakeNode[] = [];
  connect(n: FakeNode) {
    this.outputs.push(n);
    return n;
  }
  disconnect() {
    this.outputs = [];
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam(1);
}
class FakeSource extends FakeNode {
  onended: (() => void) | null = null;
  started: number | null = null;
  stopped: number | null = null;
  start(t = 0) {
    this.started = t;
  }
  stop(t = 0) {
    this.stopped = t;
  }
}
class FakeOsc extends FakeSource {
  type = 'sine';
  frequency = new FakeParam(440);
  detune = new FakeParam(0);
}
class FakeBufferSource extends FakeSource {
  buffer: { duration: number } | null = null;
  loop = false;
  playbackRate = new FakeParam(1);
}
class FakeFilter extends FakeNode {
  type = 'lowpass';
  frequency = new FakeParam(350);
  Q = new FakeParam(1);
  gain = new FakeParam(0);
}
class FakePanner extends FakeNode {
  pan = new FakeParam(0);
}
class FakeSpatial extends FakeNode {
  positionX = new FakeParam(0);
  positionY = new FakeParam(0);
  positionZ = new FakeParam(0);
  panningModel = '';
  distanceModel = '';
  refDistance = 1;
  maxDistance = 1;
  rolloffFactor = 1;
}
class FakeContext {
  panners: FakeSpatial[] = [];
  createPanner() {
    const p = new FakeSpatial();
    this.panners.push(p);
    return p;
  }
  currentTime = 10;
  sampleRate = 100;
  state = 'running';
  destination = new FakeNode();
  oscs: FakeOsc[] = [];
  buffers: FakeBufferSource[] = [];
  filters: FakeFilter[] = [];
  gains: FakeGain[] = [];
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createOscillator() {
    const o = new FakeOsc();
    this.oscs.push(o);
    return o;
  }
  createBufferSource() {
    const b = new FakeBufferSource();
    this.buffers.push(b);
    return b;
  }
  createBiquadFilter() {
    const f = new FakeFilter();
    this.filters.push(f);
    return f;
  }
  createStereoPanner() {
    return new FakePanner();
  }
  createBuffer(_ch: number, n: number, rate: number) {
    const data = new Float32Array(n);
    return { duration: n / rate, getChannelData: () => data };
  }
  resume() {}
  close() {}
}

const last = (p: FakeParam) => p.events[p.events.length - 1];
/** The param's latest target value. */
const latest = (p: FakeParam) => last(p)[1];
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

function engineWith(themeId: string, random = () => 0.5) {
  const ctx = new FakeContext();
  const audio = new AudioEngine(themeSoundResolver(getTheme(themeId)), {
    createContext: () => ctx as unknown as AudioContext,
    random,
  });
  audio.unlock();
  return { ctx, audio };
}

function sound(id: string): SoundDefinition {
  const s = GAME_CONTENT.get(ContentFormat.Sound, id);
  if (!s) throw new Error(id);
  return s;
}

describe('sound content', () => {
  test('every bundled sound parses and every theme cue resolves', () => {
    expect(GAME_CONTENT.all(ContentFormat.Sound).length).toBe(35);
    for (const cue of Object.values(SoundCue)) {
      expect(themeSoundResolver(getTheme('metro-1999'))(cue)).toBeDefined();
      expect(themeSoundResolver(getTheme('harbor-dusk'))(cue)).toBeDefined();
    }
  });

  test('a theme overrides the cues it names and falls back to the default for the rest', () => {
    const dusk = getTheme('harbor-dusk');
    expect(themeSoundId(dusk, 'horn')).toBe('horn.harbor');
    expect(themeSoundId(dusk, 'engine')).toBe('engine.car');
    expect(themeSoundId(getTheme('metro-1999'), 'horn')).toBe('horn.car');
    expect(themeSoundId(dusk, 'no-such-cue')).toBeUndefined();
  });

  test('a theme naming a missing sound is a reference error', () => {
    const base = CONTENT_FILES.find((f) => f.source.endsWith('harbor-dusk.json'))!;
    const data = { ...(base.data as object), sounds: { horn: 'horn.missing' } };
    const { errors } = buildCatalog([...CONTENT_FILES.filter((f) => f !== base), { source: base.source, data }]);
    expect(errors).toEqual([`${base.source}: sounds.horn: no sound "horn.missing"`]);
  });

  test('a binding to a voice the sound lacks is rejected', () => {
    const bad = { ...sound('tyre.screech'), params: { level: { range: [0, 1], drives: [{ target: 'voices[3].gain', map: [0, 1] }] } } };
    const result = parseContent(bad, 'bad.json');
    expect(result.ok).toBe(false);
  });
});

describe('sound player', () => {
  test('a silent loop leaves the mixer after a while, is back at once when heard, and can be stopped while it rests', () => {
    const ctx = new FakeContext();
    const player = new SoundPlayer(ctx as unknown as AudioContext, () => ctx.destination as unknown as AudioNode, { rest: MIXER });
    const handle = player.play(sound('tyre.screech'), { params: { level: 0 } })!;
    const plugged = () => ctx.gains.some((g) => g.outputs.includes(ctx.destination));
    handle.heardAt(0);
    ctx.currentTime += MIXER.restSec - 0.01;
    handle.heardAt(0);
    expect(plugged()).toBe(true);
    ctx.currentTime += 0.02;
    handle.heardAt(0);
    expect(plugged()).toBe(false);
    handle.heardAt(0.5);
    expect(plugged()).toBe(true);
    // A short gap keeps it in.
    handle.heardAt(0);
    ctx.currentTime += MIXER.restSec / 2;
    handle.heardAt(0.2);
    ctx.currentTime += MIXER.restSec / 2 + 0.1;
    handle.heardAt(0);
    expect(plugged()).toBe(true);
    ctx.currentTime += MIXER.restSec;
    handle.heardAt(0);
    expect(plugged()).toBe(false);
    // Unplugged, it would never end and never be tidied up.
    handle.stop();
    expect(plugged()).toBe(true);
  });

  test('every loop that rests is silent at level 0, and has faded out by then', () => {
    for (const cue of [SoundCue.Screech, SoundCue.Scuff, SoundCue.TyreRoll, SoundCue.TyreDirt, SoundCue.TyreWade, SoundCue.Nitro, SoundCue.Slipstream]) {
      for (const theme of ['metro-1999', 'harbor-dusk']) {
        const level = themeSoundResolver(getTheme(theme))(cue)!.params!.level;
        expect([cue, level.drives.find((d) => d.target === 'master.gain')?.map[0]]).toEqual([cue, 0]);
        // After six of its time constants a glide is at a quarter of a percent.
        expect(level.smoothMs * 6).toBeLessThanOrEqual(MIXER.restSec * 1000);
      }
    }
  });

  test('nothing of a sound or a note stays wired in once it is over', () => {
    const wired = (ctx: FakeContext) => [...ctx.gains, ...ctx.oscs, ...ctx.buffers, ...ctx.filters, ...ctx.panners].filter((n) => n.outputs.length > 0).length;
    const endAll = (ctx: FakeContext) => {
      for (const source of [...ctx.oscs, ...ctx.buffers]) source.onended?.();
    };
    for (const def of GAME_CONTENT.all(ContentFormat.Sound)) {
      const ctx = new FakeContext();
      const player = new SoundPlayer(ctx as unknown as AudioContext, () => ctx.destination as unknown as AudioNode);
      const handle = player.play(def, { position: { x: 1, y: 0, z: 2 } });
      if (!handle) continue;
      const sources = [...ctx.oscs, ...ctx.buffers];
      // Still heard while any of its voices goes on.
      for (const source of sources.slice(1)) source.onended?.();
      expect([def.id, ctx.panners[0].outputs.length]).toEqual([def.id, 1]);
      sources[0].onended?.();
      expect([def.id, wired(ctx)]).toEqual([def.id, 0]);
    }
    for (const station of GAME_CONTENT.all(ContentFormat.Station)) {
      const ctx = new FakeContext();
      const music = new MusicPlayer(ctx as unknown as AudioContext, ctx.destination as unknown as AudioNode, () => 0.5);
      music.setIntensity(1);
      music.setStation(station);
      const before = wired(ctx);
      for (let i = 0; i < 300; i++) {
        ctx.currentTime += 1 / 30;
        music.update();
      }
      expect(wired(ctx)).toBeGreaterThan(before + 20);
      endAll(ctx);
      expect([station.id, wired(ctx)]).toEqual([station.id, before]);
    }
  });

  test('bindings clamp, map linearly or exponentially', () => {
    expect(mapBinding(0.5, [0, 1], [52, 227])).toBe(139.5);
    expect(mapBinding(2, [0, 1], [52, 227])).toBe(227);
    expect(mapBinding(0, [-1, 1], [430, 890])).toBe(660);
    expect(mapBinding(0.5, [0, 1], [100, 400], 'exp')).toBeCloseTo(200, 9);
  });

  test('envelope length: release only after a held sustain', () => {
    expect(envelopeLength({ attackMs: 15, decayMs: 320, sustain: 1, releaseMs: 70 })).toBeCloseTo(0.405, 9);
    expect(envelopeLength({ attackMs: 0, decayMs: 160, sustain: 0, releaseMs: 0 })).toBeCloseTo(0.16, 9);
  });

  test('audio files load once, then play; a sound with nothing loaded returns null', async () => {
    const ctx = new FakeContext();
    const loads: string[] = [];
    const player = new SoundPlayer(ctx as unknown as AudioContext, () => ctx.destination as unknown as AudioNode, {
      loadSample: async (url) => {
        loads.push(url);
        return { duration: 2 } as AudioBuffer;
      },
    });
    const def = SoundDefinition.parse({
      format: 'metro-rush/sound',
      version: 1,
      id: 'sfx.clip',
      bus: 'sfx',
      voices: [{ source: { type: 'sample', url: 'sounds/clip.ogg', playbackRate: 0.5 } }],
    });
    expect(player.play(def)).toBeNull();
    await player.preload([def, def]);
    expect(loads).toEqual(['sounds/clip.ogg']);
    expect(player.isLoaded('sounds/clip.ogg')).toBe(true);
    expect(player.play(def, { pitch: 2 })).not.toBeNull();
    const src = ctx.buffers[0];
    expect(src.playbackRate.value).toBe(1);
    expect(src.started).toBe(10);
    near(src.stopped!, 10 + 2 + 0.01);
  });

  test('a failed audio file stays silent without throwing', async () => {
    const ctx = new FakeContext();
    const player = new SoundPlayer(ctx as unknown as AudioContext, () => ctx.destination as unknown as AudioNode, {
      loadSample: async () => {
        throw new Error('404');
      },
    });
    const def = SoundDefinition.parse({
      format: 'metro-rush/sound',
      version: 1,
      id: 'sfx.gone',
      bus: 'sfx',
      voices: [{ source: { type: 'sample', url: 'gone.ogg' } }],
    });
    await player.preload([def]);
    expect(player.isLoaded('gone.ogg')).toBe(false);
    expect(player.play(def)).toBeNull();
  });
});

// The JSON sounds must reproduce the old hard-coded synth (pre-1.7 audio.ts).
describe('audio engine plays the old sounds from data', () => {
  test('car engine follows rpm and throttle like the old synth', () => {
    const { ctx, audio } = engineWith('metro-1999');
    audio.update({ ...idleDrive('engine'), rpm: 0.5, throttle: 0.25 });
    audio.update({ ...idleDrive('engine'), rpm: 0.7, throttle: 0.4 });
    const [saw, tri] = ctx.oscs.filter((o) => o.type !== 'square');
    const rpm = 0.7, throttle = 0.4;
    near(latest(saw.frequency), 52 + rpm * 175);
    near(latest(tri.frequency), (52 + rpm * 175) / 2);
    expect(saw.type).toBe('sawtooth');
    const engineFilters = ctx.filters.filter((f) => f.Q.value === 2.2);
    expect(engineFilters.length).toBe(2);
    for (const f of engineFilters) near(latest(f.frequency), 220 + rpm * 780 + throttle * 260);
    // saw → filter → envelope → voice gain → sound gain
    const soundGain = saw.outputs[0].outputs[0].outputs[0].outputs[0] as FakeGain;
    expect(soundGain.gain.events[0][0]).toBe('set'); // the first frame lands at once
    near(soundGain.gain.events[0][1], 0.11 + 0.25 * 0.1 + 0.5 * 0.06);
    near(latest(soundGain.gain), 0.11 + throttle * 0.1 + rpm * 0.06);
    expect(last(saw.frequency)[3]).toBeCloseTo(0.04, 9);
  });

  test('a heavy vehicle swaps to the heavy engine', () => {
    const { ctx, audio } = engineWith('metro-1999');
    audio.update({ ...idleDrive('engine'), rpm: 0.5 });
    const car = ctx.oscs.find((o) => o.type === 'sawtooth')!;
    audio.update({ ...idleDrive('engine.heavy'), rpm: 0.5 });
    expect(car.stopped).not.toBeNull();
    const heavy = ctx.oscs.filter((o) => o.type === 'sawtooth')[1];
    near(heavy.frequency.value, 34 + 0.5 * 95);
  });

  test('screech follows skidding on hard ground; grass scrubs instead', () => {
    const { ctx, audio } = engineWith('metro-1999');
    const bandpass = ctx.filters.find((f) => f.type === 'bandpass')!;
    expect(bandpass.frequency.value).toBe(1350);
    const gainOf = (src: FakeNode) => {
      // source → filter → envelope → voice gain → sound gain
      let n = src;
      for (let i = 0; i < 4; i++) n = n.outputs[0];
      return (n as FakeGain).gain;
    };
    const screech = ctx.buffers.find((b) => b.outputs[0] === bandpass)!;
    audio.update({ ...idleDrive('engine'), speedMs: 20, skidding: true });
    near(latest(gainOf(screech)), 0.11);
    audio.update({ ...idleDrive('engine'), speedMs: 20, skidding: true, surface: 'grass' });
    near(latest(gainOf(screech)), 0);
    expect(tyreLevels({ ...idleDrive('engine'), speedMs: 20, skidding: true, surface: 'grass' }).dirt).toBe(1);
    const paving = tyreLevels({ ...idleDrive('engine'), speedMs: 20, skidding: true, surface: 'sidewalk' });
    expect([paving.screech, paving.scuff]).toEqual([0, 1]);
    expect(tyreLevels({ ...idleDrive('engine'), speedMs: 20, grounded: false })).toEqual({ screech: 0, scuff: 0, roll: 0, dirt: 0, wade: 0 });
  });

  test('nitro kicks in, roars while it burns, and puffs out once', () => {
    const { ctx, audio } = engineWith('metro-1999');
    const drive = { ...idleDrive('engine'), speedMs: 30, throttle: 1 };
    const roar = () => {
      // The loop's lowpassed rumble, through envelope and voice gain to the sound's own level.
      let n: FakeNode = ctx.filters.find((f) => f.type === 'lowpass' && f.frequency.events.length > 0 && f.Q.value === 1.2)!;
      for (let i = 0; i < 3; i++) n = n.outputs[0];
      return latest((n as FakeGain).gain);
    };
    audio.update({ ...drive, nitro: false });
    near(roar(), 0);
    const voices = () => ctx.oscs.length + ctx.buffers.length;
    const quiet = voices();
    audio.update({ ...drive, nitro: true });
    expect(roar()).toBeGreaterThan(0.5);
    const lit = voices();
    expect(lit - quiet).toBe(sound('nitro.start').voices.length);
    for (let i = 0; i < 30; i++) audio.update({ ...drive, nitro: true });
    expect(voices()).toBe(lit);
    audio.update({ ...drive, nitro: false });
    near(roar(), 0);
    expect(voices() - lit).toBe(sound('nitro.end').voices.length);
    // Paused while it burns: the roar stops, without the puff.
    audio.update({ ...drive, nitro: true });
    const again = voices();
    audio.update(idleDrive('engine'));
    near(roar(), 0);
    expect(voices()).toBe(again);
  });

  test('world emitters start, move and stop by key; sirens are placed', () => {
    const { ctx, audio } = engineWith('metro-1999');
    const panners: FakeSpatial[] = (ctx as unknown as { panners: FakeSpatial[] }).panners;
    audio.updateEmitters([{ key: 'siren:1', sound: 'siren', x: 10, y: 1, z: 0, params: { wail: 0, level: 1 } }]);
    expect(audio.emitterCount).toBe(1);
    expect(panners.length).toBe(1);
    expect(panners[0].positionX.value).toBe(10);
    audio.updateEmitters([{ key: 'siren:1', sound: 'siren', x: 20, y: 1, z: 5 }]);
    expect(panners.length).toBe(1);
    expect(panners[0].positionX.value).toBe(20);
    expect(panners[0].positionZ.value).toBe(5);
    audio.updateEmitters([]);
    expect(audio.emitterCount).toBe(0);
  });

  test('of several new world sounds one starts at a time, and all of them do', () => {
    const { audio } = engineWith('metro-1999');
    const sirens = [1, 2, 3].map((n) => ({ key: `siren:${n}`, sound: 'siren', x: n, y: 1, z: 0 }));
    for (const playing of [1, 2, 3, 3]) {
      audio.updateEmitters(sirens);
      expect(audio.emitterCount).toBe(playing);
    }
  });

  test('impact: a bump thuds (clamped loudness, pitch variant, glide and decay)', () => {
    const { ctx, audio } = engineWith('metro-1999', () => 0.25);
    const before = ctx.oscs.length;
    audio.playImpact(0.3);
    const osc = ctx.oscs[before];
    expect(osc.type).toBe('triangle');
    near(osc.frequency.value, 140 * (1 + 0.28 * 0.25));
    const env = (osc.outputs[0] as FakeGain).gain;
    expect(env.events[0]).toEqual(['set', 1, 10]);
    expect(env.events[1][0]).toBe('exp');
    near(env.events[1][1], SILENT_GAIN);
    near(env.events[1][2], 10.18);
    const play = ((osc.outputs[0] as FakeGain).outputs[0].outputs[0].outputs[0] as FakeGain).gain;
    near(play.value, 0.42);
    near(osc.stopped!, 10.19);
  });

  test('shouts: louder than the sound as it is, at full volume from the sidewalk to the camera behind the car', () => {
    const { nearM, leapVolume, startledVolume } = PEOPLE_TUNING.shout;
    expect([leapVolume > startledVolume, startledVolume > 1, nearM > 10]).toEqual([true, true, true]);
    for (const id of ['voice.hey', 'voice.whoa', 'voice.yelp']) {
      const { ctx, audio } = engineWith('metro-1999');
      const before = ctx.gains.length;
      audio.playShout(id, leapVolume, 1, { x: 3, y: 1.6, z: -8 }, nearM);
      const [master, play] = ctx.gains.slice(before).map((g) => g.gain.value);
      const { gain, variants } = sound(id);
      near(master, gain);
      const [lo, hi] = variants!.gain!;
      near(play, leapVolume * (lo + hi) / 2);
      expect(ctx.panners[ctx.panners.length - 1].refDistance).toBe(nearM);
    }
  });

  test('horn: per-theme notes, transposed with pitch, panned', () => {
    const metro = engineWith('metro-1999');
    const n = metro.ctx.oscs.length;
    metro.audio.playHorn(0.5, 1.12);
    const notes = metro.ctx.oscs.slice(n).map((o) => o.frequency.value);
    near(notes[0], 392 * 1.12);
    near(notes[1], 494 * 1.12);
    near(metro.ctx.filters[metro.ctx.filters.length - 1].frequency.value, 2200 * 1.12);

    const dusk = engineWith('harbor-dusk');
    const m = dusk.ctx.oscs.length;
    dusk.audio.playHorn(0.5);
    expect(dusk.ctx.oscs.slice(m).map((o) => o.frequency.value)).toEqual([311, 392]);
    dusk.audio.playHorn(0.005);
    expect(dusk.ctx.oscs.length).toBe(m + 2);
  });

  test('checkpoint and finish arpeggios', () => {
    const { ctx, audio } = engineWith('metro-1999');
    const n = ctx.oscs.length;
    audio.playCheckpoint(false);
    expect(ctx.oscs.slice(n).map((o) => [o.frequency.value, o.started])).toEqual([
      [587.33, 10],
      [880, 10.075],
    ]);
    audio.playCheckpoint(true);
    expect(ctx.oscs.length).toBe(n + 6);
  });

  test('muted: one-shots skip, master goes silent', () => {
    const { ctx, audio } = engineWith('metro-1999');
    audio.setMuted(true);
    const n = ctx.oscs.length;
    audio.playImpact(0.3);
    audio.playHorn(1);
    expect(ctx.oscs.length).toBe(n);
    expect(latest(ctx.gains[0].gain)).toBe(0);
  });
});
