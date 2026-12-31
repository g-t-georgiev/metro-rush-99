import { beforeAll, describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { RaceReplayPlayer, RaceReplayRecorder, type ReplayCarSampleInput } from '@metro/sim/sim/raceReplay';
import { indexReplayFrames } from '@metro/sim/sim/replayFrames';
import { ReplaySignalShow } from '@metro/sim/sim/replaySignals';
import { signalLight } from '@metro/sim/game/trafficRules';
import { Simulation } from '@metro/sim/sim/Simulation';
import { REPLAY_RULES } from '@metro/sim/game/content/replayRules';
import { packReplay, type Replay, replayAsText, ReplayFileError, unpackReplay } from '../src/game/replays/replayFile';
import { type KeptReplay, ReplayShelf, type ReplayStorage } from '../src/game/replays/ReplayShelf';
import { replayFileName } from '../src/game/replays/shareReplay';
import { SettingsService, type SettingsTargets } from '../src/game/services/SettingsService';

const info: Replay['info'] = {
  title: 'Midtown Checkpoint Race',
  levelId: 'midtown',
  levelVersion: '0123456789abcdef',
  drivenAt: Date.UTC(2026, 11, 29, 9),
  timeOfDay: 'evening',
  weather: 'rain',
  look: { paintHex: '#1d4ed8', hasStripes: true, rimFinish: 'gold', rimSpokes: 7, kits: { frontBumper: 'stock', rearBumper: 'aero', spoiler: 'carbon', hood: 'stock' } },
};

let sim: Simulation;
let replay: Replay;
let packed: Uint8Array;
beforeAll(async () => {
  sim = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  for (let i = 1; i <= 60 * 20; i++) {
    sim.setPlayerInput({ throttle: 0.9, brake: 0, steer: Math.sin(i / 60) * 0.5, handbrake: i % 300 < 40 });
    sim.step(1 / 60);
  }
  replay = { info, recording: sim.raceReplay.buildRecording() };
  packed = await packReplay(replay);
}, 30_000);

const why = async (file: Uint8Array): Promise<string> => {
  try {
    await unpackReplay(file);
    return 'opened';
  } catch (err) {
    return err instanceof ReplayFileError ? err.why : `threw ${String(err)}`;
  }
};
/** The file with its head or its frames changed. */
async function changed(edit: (head: Record<string, any>, frames: Uint8Array) => Uint8Array | void): Promise<Uint8Array> {
  const raw = Bun.gunzipSync(packed as Uint8Array<ArrayBuffer>);
  const length = new DataView(raw.buffer, raw.byteOffset).getUint32(9, true);
  const head = JSON.parse(new TextDecoder().decode(raw.subarray(13, 13 + length)));
  const frames = raw.slice(13 + length);
  const nextFrames = edit(head, frames) ?? frames;
  const nextHead = new TextEncoder().encode(JSON.stringify(head));
  const out = new Uint8Array(13 + nextHead.length + nextFrames.length);
  out.set(raw.subarray(0, 9));
  new DataView(out.buffer).setUint32(9, nextHead.length, true);
  out.set(nextHead, 13);
  out.set(nextFrames, 13 + nextHead.length);
  return Bun.gzipSync(out);
}

const car = (slot: number, x: number): ReplayCarSampleInput => ({
  slot, x, y: 0.5, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 0, avx: 0, avy: 0, avz: 0, steerRad: 0, wheelSpinRad: 0,
  suspension: [0, 0, 0, 0], deformLevels: [0, 0, 0, 0], braking: false, drifting: false, airborne: false,
  detachedFrontBumper: false, detachedRearBumper: false, detachedSpoiler: false, detachedHood: false, headlightsOn: false,
});

describe('a replay as a file', () => {
  test('opens as it was: every car at every moment, the events and the parked cars', async () => {
    for (const file of [packed, new TextEncoder().encode(replayAsText(packed)), new TextEncoder().encode(replayAsText(packed).replaceAll('\n', '\r\n'))]) {
      const back = await unpackReplay(file);
      expect(back.info).toEqual(info);
      const { recording: a } = replay;
      const { recording: b } = back;
      const anchors = (r: Replay['recording']) => r.anchors.map((x) => [x.frameIndex, x.byteOffset]);
      const cars = (r: Replay['recording']) => r.roster.map(({ color, ...car }) => ({ ...car, color: color.map((c) => Math.round(c * 1000) / 1000) }));
      expect([b.frameCount, cars(b), b.missionId, anchors(b), b.rawCarFrameCount]).toEqual([a.frameCount, cars(a), a.missionId, anchors(a), a.rawCarFrameCount]);
      expect(b.durationSec).toBeCloseTo(a.durationSec, 5);
      expect(b.events.map((e) => [e.tag, e.carSlot])).toEqual(a.events.map((e) => [e.tag, e.carSlot]));
      expect([...b.parked.keys()]).toEqual([...a.parked.keys()]);
      const [was, is] = [new RaceReplayPlayer(a), new RaceReplayPlayer(b)];
      for (const t of [0, 3.33, 11.7, 19.5]) {
        was.seek(t);
        is.seek(t);
        for (const { slot } of a.roster) {
          const [p, q] = [was.getCarPose(slot), is.getCarPose(slot)];
          expect(q === null).toBe(p === null);
          if (!p || !q) continue;
          // Times are kept to about a millionth of a second: only a car put somewhere else between two frames is off by millimeters.
          expect(Math.hypot(p.position.x - q.position.x, p.position.y - q.position.y, p.position.z - q.position.z)).toBeLessThan(0.01);
          expect(Math.abs(p.rotation.y - q.rotation.y) + Math.abs(p.steerRad - q.steerRad)).toBeLessThan(1e-3);
          expect([q.braking, q.drifting, q.headlightsOn, q.airborne]).toEqual([p.braking, p.drifting, p.headlightsOn, p.airborne]);
        }
      }
    }
  });

  test('is small, and says nothing about who drove it', () => {
    expect(packed.length).toBeLessThan(150_000);
    const raw = Bun.gunzipSync(packed as Uint8Array<ArrayBuffer>);
    const head = JSON.parse(new TextDecoder().decode(raw.subarray(13, 13 + new DataView(raw.buffer, raw.byteOffset).getUint32(9, true))));
    expect(Object.keys(head).sort()).toEqual(['events', 'helicopter', 'info', 'missionId', 'parked', 'people', 'roster', 'sampleHz', 'signals']);
    expect(Object.keys(head.info).sort()).toEqual(['drivenAt', 'levelId', 'levelVersion', 'look', 'timeOfDay', 'title', 'weather']);
    expect(head.roster[0].name).toBe('Kestrel GT');
    expect(replayFileName(replay)).toBe('midtown-checkpoint-race-2026-12-29');
    expect(replayFileName({ ...replay, info: { ...info, title: '../..\\?' } })).toBe('replay-2026-12-29');
  });

  test('anything else is refused, and said why', async () => {
    const text = (s: string) => new TextEncoder().encode(s);
    expect(await why(new Uint8Array())).toBe('not-a-replay');
    expect(await why(text('hello'))).toBe('not-a-replay');
    expect(await why(Bun.gzipSync(text('hello there, this is long enough')))).toBe('not-a-replay');
    expect(await why(packed.slice(0, packed.length / 2))).toBe('broken');
    expect(await why(text(replayAsText(packed).slice(0, 5000)))).toBe('broken');
    const newer = Bun.gunzipSync(packed as Uint8Array<ArrayBuffer>);
    newer[8] = 2;
    expect(await why(Bun.gzipSync(newer))).toBe('newer');
    expect(await why(await changed(() => undefined))).toBe('opened');
  });

  test('one made up to do harm is refused before it is used', async () => {
    const edits: Array<Parameters<typeof changed>[0]> = [
      (head) => void (head.roster[3].slot = 77),
      (head) => void (head.roster = []),
      (head) => void (head.roster.length = 2), // cars in the frames that the list does not have
      (head) => void (head.events[0].x = 1e300),
      (head) => void (head.events[0].tag = 'constructor'),
      (head) => void (head.info.levelId = '../../etc'),
      (head) => void (head.info.look.paintHex = 'red'),
      (head) => void (head.parked.find((car: unknown[][]) => car[1].length > 0)[1][0].timeSec = null),
      (head) => void (head.signals.startSec = 'now'),
      (head) => void (head.signals.calls = [[0, [{ timeSec: 0, call: { fromSec: 0, untilSec: 9, runs: [{ phase: -1, at: 0, greenSec: 5 }] } }]]]),
      (head) => void (head.signals.calls = [[0, [{ timeSec: 0, call: { fromSec: 0, untilSec: 9, runs: Array(1000).fill({ phase: 0, at: 0, greenSec: 5 }) } }]]]),
      (head) => void (head.people = [[-1, []]]),
      (head) => void (head.people = [[0, [{ timeSec: 0, here: true, x: 1e300, y: 0, z: 0, headingRad: 0, leap: 0 }]]]),
      (head) => void (head.people = [[0, [{ timeSec: 0, here: true, x: 0, y: 0, z: 0, headingRad: 0, leap: 40 }]]]),
      (_, frames) => frames.slice(0, frames.length - 1),
      (_, frames) => frames.slice(1),
      () => new Uint8Array(),
      (_, frames) => void frames.set([0, 0, 0xc0, 0x7f]), // the first time is not a number
      (_, frames) => void frames.fill(0xff, 24, 30), // nor is a speed
    ];
    for (const [i, edit] of edits.entries()) expect([i, await why(await changed(edit))]).toEqual([i, 'broken']);
    // A megabyte of zeros packs to a thousandth: the limit is on what comes out.
    const bomb = Bun.gzipSync(new Uint8Array((REPLAY_RULES.unpackedMb + 1) * 1024 * 1024));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await why(bomb)).toBe('too-big');
    expect(await why(new Uint8Array(REPLAY_RULES.fileMb * 1024 * 1024 + 1))).toBe('too-big');
  });

  test('random damage never gets through as an error of another kind', async () => {
    const raw = Bun.gunzipSync(packed as Uint8Array<ArrayBuffer>);
    for (let i = 0; i < 60; i++) {
      const bad = raw.slice();
      for (let k = 0; k < 5; k++) bad[(i * 7919 + k * 104729) % bad.length] ^= 1 << (i + k) % 8;
      const said = await why(Bun.gzipSync(bad));
      expect(['opened', 'broken', 'not-a-replay', 'newer']).toContain(said);
      if (said === 'opened') {
        const player = new RaceReplayPlayer((await unpackReplay(Bun.gzipSync(bad))).recording);
        for (const t of [0, 7, 19]) player.seek(t);
      }
    }
  }, 20_000);

  test('the longest there can be stays under the limits', () => {
    // 20 cars that all move, 10 minutes: at most every field of every car in every frame.
    const mostFrames = 10 * 60 * 20 * (6 + 20 * 38);
    expect(mostFrames).toBeLessThan(REPLAY_RULES.unpackedMb * 0.5 * 1024 * 1024);
  });
});

describe('what a recording needs to be read from anywhere', () => {
  test('a car that was away for a while comes back where it is, not in the middle of the map', () => {
    const recorder = new RaceReplayRecorder(20);
    const entry = (slot: number) => ({ slot, vehicleId: 'kestrel_gt', name: `${slot}`, color: [1, 1, 1] as [number, number, number], role: 'rival' as const });
    recorder.startSession('midtown', 'x', 0, [entry(0), entry(1)]);
    // Away over the anchor at frame 40, back at 45.
    for (let f = 0; f < 60; f++) recorder.captureKeyFrame(f / 20, f >= 30 && f < 45 ? [car(0, 500)] : [car(0, 500), car(1, 800 + f)]);
    const recording = recorder.buildRecording();
    const player = new RaceReplayPlayer(recording);
    player.seek(50 / 20);
    expect(player.getCarPose(1)!.position.x).toBeCloseTo(850, 1);
    expect(indexReplayFrames(recording.keyframeBytes, 2)).toEqual({ anchors: [...recording.anchors], frameTimes: [...recording.frameTimes].map(Math.fround), frameCount: 60, durationSec: Math.fround(recording.durationSec), rawCarFrameCount: recording.rawCarFrameCount });
  });

  test('parked cars go by their place in the list, the same in every game', () => {
    const ids = [...sim.ecs.query(ParkedCarComponent, KinematicBodyComponent)];
    const { parked } = replay.recording;
    const player = new RaceReplayPlayer(sim.raceReplay.buildRecording());
    player.seek(player.durationSec);
    const at = { x: 0, y: 0, z: 0, headingRad: 0, driving: false };
    expect(parked.size).toBeGreaterThan(5);
    let seen = 0;
    ids.forEach((id, index) => {
      if (!player.parkedCar(index, at)) return;
      expect(sim.ecs.requireComponent(id, ActiveComponent).active).toBe(true);
      const { position } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
      expect(Math.hypot(position.x - at.x, position.z - at.z)).toBeLessThan(2);
      seen++;
    });
    expect(seen).toBeGreaterThan(5);
  });
});

describe('the traffic lights in a replay', () => {
  let game: Simulation;
  let recording: Replay['recording'];
  /** All lights at every frame that went into the recording, by its time in it. */
  const driven = new Map<number, string>();
  const lights = (at: number): string => game.city.bake.signalHeads.map((h) => signalLight(h.node, h.from, at)[0]).join('');
  beforeAll(() => {
    game = new Simulation({ level: getLevel('midtown'), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const drive = (sec: number): void => {
      for (let i = 0; i < sec * 60; i++) {
        const frames = game.raceReplay.recordedFrameCount;
        game.setPlayerInput({ throttle: 0.4, brake: 0, steer: Math.sin(i / 60) * 0.5, handbrake: false });
        game.step(1 / 60);
        if (game.raceReplay.recordedFrameCount > frames) driven.set(game.elapsedTime, lights(game.elapsedTime));
      }
    };
    // Not from the clock's zero, and with a rewind in it.
    drive(15);
    driven.clear();
    game.raceReplay.startSession('midtown', 'x', game.elapsedTime, game.raceReplay.buildRecording().roster);
    drive(35);
    expect(game.beginRewind()).toBe(true);
    for (let i = 0; i < 90; i++) game.stepRewind(1 / 60);
    game.resumeRewind();
    drive(25);
    recording = game.raceReplay.buildRecording();
  }, 60_000);

  const compare = (of: Replay['recording']): void => {
    const show = new ReplaySignalShow();
    const now = lights(game.elapsedTime);
    const { startSec, calls } = of.signals!;
    show.begin(game.crossingPlans, calls);
    const times = [...driven].map(([clock, was]) => ({ sec: clock - startSec, was })).filter(({ sec }) => sec > 0 && sec <= of.durationSec);
    expect(times.length).toBeGreaterThan(900);
    // Forward, back and with jumps.
    for (const { sec, was } of [...times, ...[...times].reverse(), ...times.filter((_, i) => i % 7 === 0)]) {
      show.show(sec + 0.001);
      // Files keep thousandths: a light may change that much sooner or later.
      const near = [-0.0011, 0, 0.0011].map((off) => lights(startSec + sec + off));
      for (let i = 0; i < was.length; i++) if (!near.some((l) => l[i] === was[i])) throw new Error(`light ${i} at ${sec} s: ${near[1][i]}, was ${was[i]}`);
    }
    show.end();
    expect(lights(game.elapsedTime)).toBe(now);
  };

  test('are those of the drive at every frame, with the calls for green and after a rewind', () => {
    expect(recording.signals!.calls.size).toBeGreaterThan(5);
    compare(recording);
  });

  test('so they are in a file, and the plans would not do', async () => {
    const back = (await unpackReplay(await packReplay({ info, recording }))).recording;
    compare(back);
    const show = new ReplaySignalShow();
    show.begin(game.crossingPlans);
    const other = [...driven].filter(([clock, was]) => lights(clock) !== was).length;
    show.end();
    expect(other).toBeGreaterThan(driven.size / 2);
  });

  test('a file from before they were recorded opens and shows the plans', async () => {
    const old = (await unpackReplay(await changed((head) => void delete head.signals))).recording;
    expect(old.signals).toBeUndefined();
    const show = new ReplaySignalShow();
    show.begin(game.crossingPlans, old.signals?.calls);
    show.show(5);
    expect(game.crossingPlans.every((p) => p.call === undefined)).toBe(true);
    show.end();
  });

  test('calls that do not fit the streets are left out', () => {
    const show = new ReplaySignalShow();
    const call = { fromSec: 0, untilSec: 1e9, runs: [{ phase: 60, at: 0, greenSec: 5 }] };
    show.begin(game.crossingPlans, new Map([[0, [{ timeSec: 0, call }]], [9_999, [{ timeSec: 0, call }]]]));
    show.show(5);
    expect(game.crossingPlans.every((p) => p.call === undefined)).toBe(true);
    show.end();
  });

  test('of a long drive the call that runs at its new start stays', () => {
    const recorder = new RaceReplayRecorder(20);
    recorder.startSession('midtown', 'x', 100, [{ slot: 0, vehicleId: 'kestrel_gt', name: '0', color: [1, 1, 1], role: 'player' }]);
    const plan = { ...game.crossingPlans[0] };
    const sec = REPLAY_RULES.lastMin * 60 + 60;
    const call = (n: number) => ({ fromSec: 100 + n * 100, untilSec: 190 + n * 100, runs: [{ phase: 0, at: 100 + n * 100, greenSec: 60 }] });
    for (let i = 0; i <= sec * 20; i++) {
      const clock = 100 + i / 20;
      if (i % 2000 === 0) plan.call = call(i / 2000);
      recorder.recordSignals(clock, [plan]);
      recorder.captureKeyFrame(clock, [{ ...car(0, 0) }]);
    }
    const { signals, durationSec } = recorder.buildRecording();
    expect(signals!.startSec + durationSec).toBeCloseTo(100 + sec, 1);
    const [first, second] = signals!.calls.get(0)!;
    expect(first.timeSec).toBe(0);
    expect(first.call!.fromSec).toBeLessThanOrEqual(signals!.startSec);
    expect(second.call!.fromSec).toBeGreaterThan(signals!.startSec);
    expect(signals!.startSec + second.timeSec).toBeCloseTo(second.call!.fromSec, 1);
  });
});

describe('the replays kept on the device', () => {
  function memory(): ReplayStorage & { entries: Map<string, KeptReplay>; files: Map<string, Uint8Array> } {
    const entries = new Map<string, KeptReplay>();
    const files = new Map<string, Uint8Array>();
    return {
      entries,
      files,
      list: async () => [...entries.values()],
      file: async (id) => files.get(id),
      put: async (entry, file) => {
        entries.set(entry.id, entry);
        if (file) files.set(entry.id, file);
      },
      delete: async (id) => {
        entries.delete(id);
        files.delete(id);
      },
    };
  }

  test('are kept once, renamed, opened under their name and deleted', async () => {
    const storage = memory();
    const shelf = new ReplayShelf(storage);
    expect(shelf.list()).toBeNull();
    await shelf.load();
    expect(shelf.isKept(replay)).toBe(false);
    expect([await shelf.keep(replay), await shelf.keep(replay)]).toEqual(['kept', 'kept']);
    expect([shelf.isKept(replay), storage.files.size]).toEqual([true, 1]);
    const [entry] = shelf.list()!;
    expect(entry).toMatchObject({ title: info.title, levelId: 'midtown', drivenAt: info.drivenAt });
    await shelf.rename(entry.id, `  My   best\n${'x'.repeat(200)}`);
    const later = new ReplayShelf(storage);
    await later.load();
    expect(later.list()![0].title).toHaveLength(REPLAY_RULES.titleLength);
    expect(later.list()![0].title).toStartWith('My best xxx');
    const opened = (await later.open(entry.id))!;
    expect([opened.info.title, later.isKept(opened)]).toEqual([later.list()![0].title, true]);
    await later.remove(entry.id);
    expect([later.isKept(opened), later.list()!.length, storage.files.size, await later.open(entry.id)]).toEqual([false, 0, 0, null]);
  });

  test('when there is no room or no storage it says so', async () => {
    const full = memory();
    for (let i = 0; i < REPLAY_RULES.kept; i++) full.entries.set(`${i}`, { id: `${i}`, title: '', levelId: 'midtown', drivenAt: 0, keptAt: i, durationSec: 1, bytes: 1 });
    expect(await new ReplayShelf(full).keep(replay)).toBe('full');
    expect(await new ReplayShelf(null).keep(replay)).toBe('failed');
    const noRoom = new ReplayShelf({ ...memory(), put: () => Promise.reject(new DOMException('', 'QuotaExceededError')) });
    expect(await noRoom.keep(replay)).toBe('failed');
    expect(noRoom.isKept(replay)).toBe(false);
    const blocked = new ReplayShelf({ ...memory(), list: () => Promise.reject(new Error('blocked')) });
    await blocked.load();
    expect([blocked.list(), await blocked.keep(replay)]).toEqual([[], 'failed']);
  });
});

test('a replay is shown in its own light, and the player gets theirs back', () => {
  const shown: string[] = [];
  const nothing = new Proxy({}, { get: () => () => undefined, set: () => true });
  const vehicle = { weatherGripMultiplier: 1 };
  const settings = new SettingsService({
    renderer: { fogEnabled: true, headlightPower: 0, retroResolutionScale: 1, applyEnvironment: (time: string, weather: string) => void shown.push(`${time} ${weather}`), setGraphicsQuality: () => undefined },
    vehicle,
    traffic: {},
    police: {},
    camera: {},
    mirror: {},
    audio: nothing,
  } as unknown as SettingsTargets);
  settings.setRaceWeather('snow');
  const grip = vehicle.weatherGripMultiplier;
  settings.setScene(info);
  expect(shown.at(-1)).toBe('evening rain');
  // What is saved or carried over to another city is the player's own.
  expect([settings.snapshot().timeOfDay, settings.snapshot().weather]).toEqual(['noon', 'clear']);
  settings.setTimeOfDay('night');
  expect(shown.at(-1)).toBe('evening rain');
  settings.setScene(null);
  expect([shown.at(-1), vehicle.weatherGripMultiplier]).toEqual(['night snow', grip]);
});
