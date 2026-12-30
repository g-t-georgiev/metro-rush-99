import { describe, expect, test } from 'bun:test';
import { ANNOUNCER_MOMENTS, type AnnouncerMoment } from '@metro/content';
import { DeviceSpeaker, pickVoice, type Speaker } from '../src/engine/speech';
import { Announcer } from '../src/game/announcer/Announcer';
import { LineDeck } from '../src/game/announcer/lineDeck';
import { type AnnouncedView, MomentWatcher } from '../src/game/announcer/momentWatcher';
import { ANNOUNCER } from '../src/game/content/announcer';
import type { StandingRow } from '../src/game/raceStandings';

const DT = 1 / 15;

const row = (me: boolean, place: number): StandingRow => ({ id: String(place), place, name: 'x', me, gap: '' });
/** The player at this place of three. */
const placed = (place: number): StandingRow[] => [1, 2, 3].map((p) => row(p === place, p));

type Over = Omit<Partial<AnnouncedView>, 'mission'> & { mission?: Partial<AnnouncedView['mission']> };

function view({ mission, ...over }: Over = {}): AnnouncedView {
  const running = { missionId: 'a', stage: null, status: 'active', failReason: null, lap: 1, totalLaps: 1, checkpointIndex: 0, totalCheckpoints: 6, timeRemainingSec: 0, elapsedSec: 20, timeToBeatSec: null };
  return { standings: null, policeChasing: false, airborne: false, ...over, mission: { ...running, ...mission } as unknown as AnnouncedView['mission'] };
}

/** What a watcher finds over these states, each held for a while. */
function found(...states: Over[]): AnnouncerMoment[] {
  const watcher = new MomentWatcher(ANNOUNCER.watch);
  return states.flatMap((s) => Array.from({ length: 40 }, () => watcher.look(view(s), DT)).flat());
}

describe('moments', () => {
  test('the start, the last lap, the last checkpoint and short time are told once each', () => {
    expect(found({ mission: { status: 'idle', elapsedSec: 0 } }, {})).toEqual(['start']);
    const laps = { totalLaps: 2 };
    expect(found({ mission: { ...laps, checkpointIndex: 5 } }, { mission: { ...laps, lap: 2 } }, { mission: { ...laps, lap: 2, checkpointIndex: 5 } })).toEqual(['last-lap', 'last-gate']);
    expect(found({ mission: { timeRemainingSec: 30 } }, { mission: { timeRemainingSec: 9 } }, { mission: { timeRemainingSec: 5 } })).toEqual(['time-short']);
    // Without a limit no time is left, but none is short either.
    expect(found({ mission: { timeRemainingSec: 0 } }, {})).toEqual([]);
  });

  test('who leads is told only in a race, after the start, and once it has lasted', () => {
    expect(found({ standings: placed(3) }, { standings: placed(1) }, { standings: placed(2) })).toEqual(['lead', 'lead-lost']);
    expect(found({ standings: placed(3), mission: { elapsedSec: 2 } }, { standings: placed(1), mission: { elapsedSec: 3 } })).toEqual([]);
    const watcher = new MomentWatcher(ANNOUNCER.watch);
    const flutter = Array.from({ length: 60 }, (_, i) => watcher.look(view({ standings: placed(i % 10 < 5 ? 1 : 2) }), DT)).flat();
    expect(flutter).toEqual([]);
  });

  test('each way to fail has its own', () => {
    const failed = (failReason: 'time' | 'wrecked' | 'busted' | 'cargo') => found({}, { mission: { status: 'failed', failReason } });
    expect([failed('time'), failed('wrecked'), failed('busted'), failed('cargo')]).toEqual([['time-up'], ['wrecked'], ['busted'], ['failed']]);
  });

  test('getting away from the police is not being arrested, nor the end of the event', () => {
    expect(found({}, { policeChasing: true }, {})).toEqual(['chase', 'escaped']);
    expect(found({ policeChasing: true }, { mission: { status: 'failed', failReason: 'busted' } })).toEqual(['busted']);
    expect(found({ policeChasing: true }, { mission: { status: 'completed' } })).toEqual([]);
  });

  test('only a long jump counts, when it lands', () => {
    const watcher = new MomentWatcher(ANNOUNCER.watch);
    const fly = (sec: number) => {
      for (let t = 0; t < sec; t += DT) expect(watcher.look(view({ airborne: true }), DT)).toEqual([]);
      return watcher.look(view(), DT);
    };
    watcher.look(view(), DT);
    expect(fly(0.4)).toEqual([]);
    expect(fly(1.5)).toEqual(['jump']);
  });

  test('after a rewind nothing that merely jumped is news', () => {
    const watcher = new MomentWatcher(ANNOUNCER.watch);
    watcher.look(view({ policeChasing: true, standings: placed(1) }), DT);
    watcher.forget();
    expect(watcher.look(view({ standings: placed(2) }), DT)).toEqual([]);
    expect(watcher.look(view({ standings: placed(2) }), DT)).toEqual([]);
  });
});

/** Speaks a line for two seconds; `at` goes on with `wait`. */
function setup(random = () => 0) {
  const said: string[] = [];
  const sound = { volume: 1, music: 1, voice: true };
  let left = 0;
  const speaker: Speaker = {
    unlock: () => {},
    canSpeak: () => sound.voice,
    get speaking() {
      return left > 0;
    },
    speak: (text) => {
      said.push(text);
      left = 2;
    },
    stop: () => {
      left = 0;
    },
  };
  const announcer = new Announcer(ANNOUNCER, speaker, { volume: () => sound.volume, setMusicShare: (s) => (sound.music = s) }, random);
  const wait = (sec: number, over: Over & { replayActive?: boolean; rewinding?: boolean } = {}) => {
    const { replayActive = false, rewinding = false, ...rest } = over;
    for (let t = 0; t < sec; t += DT) {
      left -= DT;
      announcer.update({ ...view(rest), replayActive, rewinding } as Parameters<Announcer['update']>[0], DT);
    }
  };
  const of = (line: string | undefined) => ANNOUNCER_MOMENTS.find((m) => ANNOUNCER.moments[m]?.lines.includes(line!));
  return { announcer, said, sound, wait, kinds: () => said.map(of) };
}

describe('the announcer', () => {
  test('one line at a time with a pause after it, unless something matters more', () => {
    const { announcer, wait, kinds } = setup();
    announcer.say('lead');
    announcer.say('last-gate');
    wait(4);
    announcer.say('last-gate');
    expect(kinds()).toEqual(['lead']);
    announcer.say('won');
    expect(kinds()).toEqual(['lead', 'won']);
    wait(2 + ANNOUNCER.pauseSec + 0.5);
    announcer.say('last-gate');
    expect(kinds()).toEqual(['lead', 'won', 'last-gate']);
  });

  test('the radio goes down while it speaks and comes back', () => {
    const { announcer, sound, wait } = setup();
    announcer.say('start');
    expect(sound.music).toBe(ANNOUNCER.musicShare);
    wait(2.5);
    expect(sound.music).toBe(1);
  });

  test('says nothing at volume 0, without a voice, in a replay or a rewind', () => {
    const { announcer, sound, said, wait } = setup();
    sound.volume = 0;
    announcer.say('won');
    Object.assign(sound, { volume: 1, voice: false });
    announcer.say('won');
    sound.voice = true;
    wait(1, { replayActive: true });
    wait(1, { replayActive: true, policeChasing: true });
    wait(1, { rewinding: true });
    expect(said).toEqual([]);
    announcer.say('start');
    wait(0.2, { rewinding: true });
    expect(sound.music).toBe(1);
  });

  test('a finish is a win, a new best time or neither', () => {
    for (const [won, sec, kind] of [[true, 90, 'new-best'], [true, 110, 'won'], [false, 90, 'beaten']] as const) {
      const { announcer, wait, kinds } = setup();
      wait(0.2, { mission: { timeToBeatSec: 100 } });
      announcer.finished(won, sec);
      expect(kinds()).toEqual([kind]);
    }
  });

  test('a crash is worth a word only when hard, and not again soon', () => {
    const { announcer, said, wait } = setup();
    announcer.crashed(ANNOUNCER.watch.crashMs - 1);
    expect(said).toHaveLength(0);
    announcer.crashed(ANNOUNCER.watch.crashMs + 1);
    wait(20);
    announcer.crashed(30);
    expect(said).toHaveLength(1);
  });
});

describe('lines', () => {
  test('every moment has some, none twice', () => {
    expect(Object.keys(ANNOUNCER.moments).sort()).toEqual([...ANNOUNCER_MOMENTS].sort());
    const all = Object.values(ANNOUNCER.moments).flatMap((m) => m.lines);
    expect(new Set(all).size).toBe(all.length);
  });

  test('each comes once before any comes again, and never twice in a row', () => {
    const lines = ['a', 'b', 'c'];
    let k = 0;
    const deck = new LineDeck(lines, () => [0.9, 0.1, 0.5, 0.99][k++ % 4]);
    const drawn = Array.from({ length: 30 }, () => deck.next());
    for (let i = 0; i < 30; i += 3) expect(drawn.slice(i, i + 3).sort()).toEqual(lines);
    for (let i = 1; i < 30; i++) expect(drawn[i]).not.toBe(drawn[i - 1]);
  });
});

describe('the voice of the device', () => {
  const voice = (lang: string, localService = true, byDefault = false) => ({ lang, localService, default: byDefault });

  test('is one of the language on the device itself, best of the same country', () => {
    const [us, uk, online, german] = [voice('en_US'), voice('en-GB', true, true), voice('en-US', false), voice('de-DE', true, true)];
    expect(pickVoice([german, online, uk, us], 'en-US')).toBe(us);
    expect(pickVoice([german, online, uk], 'en-US')).toBe(uk);
    // Never one that needs a connection.
    expect(pickVoice([german, online], 'en-US')).toBeNull();
  });
});

test('the device is asked for its voices once, and again only when it has none or says they changed', () => {
  let asked = 0;
  let voices: object[] = [];
  const spoken: string[] = [];
  const listeners: Array<() => void> = [];
  const synth = {
    speaking: false,
    getVoices: () => (asked++, voices),
    addEventListener: (_: string, heard: () => void) => listeners.push(heard),
    speak: (said: { text: string }) => spoken.push(said.text),
    cancel: () => {},
  };
  const scope = globalThis as { SpeechSynthesisUtterance?: unknown };
  const before = scope.SpeechSynthesisUtterance;
  scope.SpeechSynthesisUtterance = class {
    constructor(public text: string) {}
  };
  try {
    const speaker = new DeviceSpeaker(() => synth as unknown as SpeechSynthesis);
    speaker.unlock();
    expect(speaker.canSpeak('en-US')).toBe(false);
    voices = [{ lang: 'en-US', localService: true, default: true }];
    expect(speaker.canSpeak('en-US')).toBe(true);
    const till = asked;
    for (const line of ['a', 'b', 'c']) speaker.speak(line, { language: 'en-US', rate: 1, pitch: 1 }, 1);
    expect(spoken.slice(1)).toEqual(['a', 'b', 'c']);
    expect(asked).toBe(till);
    voices = [{ lang: 'de-DE', localService: true, default: true }];
    listeners.forEach((heard) => heard());
    expect(speaker.canSpeak('en-US')).toBe(false);
  } finally {
    scope.SpeechSynthesisUtterance = before;
  }
});
