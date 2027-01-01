import { describe, expect, test } from 'bun:test';
import { runSteps, type Steps } from '@metro/sim/engine/steps';
import { bakeLevel, bakeLevelSteps } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { ProgramSet } from '../src/engine/programs';
import { GameHost } from '../src/game/GameHost';
import type { GameWorld } from '../src/game/gameWorld';
import { type BuildClock, BuildRunner } from '../src/game/loading/BuildRunner';
import { BUILD_PARTS, BUILD_WEIGHTS, buildLine } from '../src/game/loading/buildParts';
import { CityPreference } from '../src/game/services/CityPreference';
import { screenFor } from '../src/ui/screenFor';

/** A clock moved by hand: every look at it takes 4 ms, and breaks end when the test says so. */
class HandClock implements BuildClock {
  private time = 0;
  private readonly waiting: Array<() => void> = [];
  public readonly pauses: number[] = [];
  now(): number {
    return (this.time += 4);
  }
  later(next: () => void, ms: number): void {
    this.pauses.push(ms);
    this.waiting.push(next);
  }
  /** Ends one break; false when nothing waits. */
  tick(): boolean {
    const next = this.waiting.shift();
    next?.();
    return next !== undefined;
  }
  runAll(): void {
    for (let i = 0; i < 10_000 && this.tick(); i++);
  }
}

const WEIGHTS = { first: 1, second: 3 };

describe('BuildRunner', () => {
  function* work(log: string[]): Steps<string> {
    try {
      for (let i = 1; i <= 6; i++) {
        log.push(`first ${i}`);
        yield { part: 'first', done: i / 6 };
      }
      for (let i = 1; i <= 6; i++) {
        log.push(`second ${i}`);
        yield { part: 'second', done: i / 6 };
      }
      return 'built';
    } finally {
      log.push('left');
    }
  }

  test('takes the steps in order with breaks between, and progress climbs to 1', () => {
    const clock = new HandClock();
    const [stepped, straight]: string[][] = [[], []];
    const seen: Array<[string, number]> = [];
    const done: string[] = [];
    const runner = new BuildRunner(work(stepped), WEIGHTS, { onProgress: (part, p) => seen.push([part, p]), onDone: (r) => done.push(r), onError: () => done.push('error') }, clock);
    runner.start();
    expect(stepped).toEqual([]); // nothing runs inside the call that starts it
    clock.runAll();
    expect(runSteps(work(straight))).toBe('built');
    expect(stepped).toEqual(straight);
    expect(done).toEqual(['built']);
    expect(clock.pauses.length).toBeGreaterThan(3);
    const shares = seen.map(([, p]) => p);
    expect(shares).toEqual([...shares].sort((a, b) => a - b));
    expect(shares.at(-1)).toBe(1);
    // The first part is a quarter of the work.
    expect(Math.max(...seen.filter(([part]) => part === 'first').map(([, p]) => p))).toBeCloseTo(0.25);
  });

  test('a step that waits for the graphics card leaves it alone for a moment', () => {
    const clock = new HandClock();
    let polls = 0;
    function* waiting(): Steps<number> {
      while (++polls < 4) yield { part: 'first', done: 0, wait: true };
      return polls;
    }
    let result = 0;
    new BuildRunner(waiting(), WEIGHTS, { onDone: (r) => (result = r), onError: () => {} }, clock).start();
    clock.runAll();
    expect(result).toBe(4);
    expect(clock.pauses.filter((ms) => ms > 0)).toHaveLength(3);
  });

  test('cancelling cleans up at once and nothing is reported after it', () => {
    const clock = new HandClock();
    const log: string[] = [];
    const heard: string[] = [];
    const runner = new BuildRunner(work(log), WEIGHTS, { onProgress: () => heard.push('progress'), onDone: () => heard.push('done'), onError: () => heard.push('error') }, clock);
    runner.start();
    clock.tick();
    const before = heard.length;
    runner.cancel();
    expect(log.at(-1)).toBe('left');
    const steps = log.length;
    clock.runAll();
    runner.cancel();
    expect(log).toHaveLength(steps);
    expect(heard).toHaveLength(before);
  });

  test('a step that throws is reported once, and an error in onDone is not taken for one', () => {
    const clock = new HandClock();
    function* broken(): Steps<number> {
      yield { part: 'first', done: 0.5 };
      throw new Error('no memory');
    }
    const errors: unknown[] = [];
    new BuildRunner(broken(), WEIGHTS, { onDone: () => errors.push('done'), onError: (e) => errors.push(e) }, clock).start();
    clock.runAll();
    expect(errors).toEqual([new Error('no memory')]);

    new BuildRunner(work([]), WEIGHTS, { onDone: () => { throw new Error('later'); }, onError: (e) => errors.push(e) }, clock).start();
    expect(() => clock.runAll()).toThrow('later');
    expect(errors).toHaveLength(1);
  });
});

describe('building a city in steps', () => {
  for (const id of ['midtown', 'chicago']) {
    test(`${id}: the same bake as in one go, and every part is known`, () => {
      const level = getLevel(id);
      const steps = bakeLevelSteps(level, GAME_CONTENT);
      const parts = new Set<string>();
      let next = steps.next();
      while (!next.done) {
        parts.add(next.value.part);
        expect(next.value.done).toBeGreaterThanOrEqual(0);
        expect(next.value.done).toBeLessThanOrEqual(1);
        next = steps.next();
      }
      expect([...parts]).toEqual(['plan', 'roads', 'rails', 'walls', 'streets']);
      for (const part of parts) expect(buildLine(part)).not.toBe('');
      expect(Object.keys(BUILD_WEIGHTS)).toEqual(Object.keys(BUILD_PARTS));
      expect(Bun.deepEquals(next.value, bakeLevel(level, GAME_CONTENT))).toBe(true);
    }, 20_000);
  }
});

/** The few calls `ProgramSet` makes; programs are ready after `slow` looks. */
function fakeGl(parallel: boolean, slow = 0, broken = false) {
  const live = new Set<object>();
  const looks: string[] = [];
  let left = slow;
  const make = () => {
    const o = {};
    live.add(o);
    return o;
  };
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3,
    createProgram: make, createShader: make,
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {},
    deleteShader: (o: object) => live.delete(o),
    deleteProgram: (o: object) => live.delete(o),
    isContextLost: () => false,
    getShaderInfoLog: () => (broken ? 'line 3: bad' : ''),
    getProgramInfoLog: () => '',
    getExtension: () => (parallel ? { COMPLETION_STATUS_KHR: 4 } : null),
    getProgramParameter: (_p: object, what: number) => {
      looks.push(what === 4 ? 'ready?' : 'wait');
      return what === 4 ? left-- <= 0 : !broken;
    },
  };
  return { gl: gl as unknown as WebGL2RenderingContext, live, looks };
}

describe('ProgramSet', () => {
  const sources = [{ vs: 'a', fs: 'b' }, { vs: 'c', fs: 'd' }];

  test('asks whether programs are ready before waiting for any', () => {
    const { gl, looks, live } = fakeGl(true, 3);
    const set = new ProgramSet(gl, sources);
    expect(looks).toEqual([]);
    runSteps(set.ready('shaders'));
    expect(looks.indexOf('wait')).toBeGreaterThanOrEqual(4);
    expect(looks.slice(looks.indexOf('wait'))).toEqual(['wait', 'wait']);
    const program = set.take('a', 'b');
    set.dispose();
    expect([...live]).toEqual([program]); // the other one, never taken, is freed
  });

  test('a program still compiling is freed once it is done', async () => {
    const { gl, live } = fakeGl(true, 3);
    new ProgramSet(gl, sources).dispose();
    expect(live.size).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 350));
    expect(live.size).toBe(0);
  });

  test('without the extension it waits for one program per step', () => {
    const { gl, looks } = fakeGl(false);
    const steps = new ProgramSet(gl, sources).ready('shaders');
    steps.next();
    expect(looks).toEqual(['wait']);
    steps.next();
    expect(looks).toEqual(['wait', 'wait']);
  });

  test('a shader that does not compile says why', () => {
    const { gl } = fakeGl(true, 0, true);
    expect(() => runSteps(new ProgramSet(gl, sources).ready('shaders'))).toThrow('line 3: bad');
  });
});

describe('GameHost while a world is being built', () => {
  function setup(broken = false) {
    const g = globalThis as { window?: unknown };
    const before = Object.getOwnPropertyDescriptor(g, 'window');
    g.window = { addEventListener() {}, removeEventListener() {} };
    const clock = new HandClock();
    const log: string[] = [];
    const listeners = new Map<string, (e: unknown) => void>();
    const canvas = {
      addEventListener: (name: string, fn: (e: unknown) => void) => void listeners.set(name, fn),
      removeEventListener: (name: string) => void listeners.delete(name),
    } as unknown as HTMLCanvasElement;
    const host = new GameHost(
      function* (_canvas, _events, city): Steps<GameWorld> {
        const name = `${city.levelId}/${city.themeId}`;
        let finished = false;
        log.push(`build ${name}`);
        try {
          for (let i = 0; i < 9; i++) yield { part: 'plan', done: i / 9 };
          if (broken) throw new Error('out of memory');
          finished = true;
          const world = {
            roomOnStart: null as string | null,
            canPause: true,
            realtime: { joinedRoom: () => 'friends', subscribe: () => () => {}, onRoomOnOtherLevel: null },
            storage: { subscribe: () => () => {} },
            getMapLayout: () => null,
            start: () => void log.push(`start ${name} in ${world.roomOnStart}`),
            stop: () => void log.push(`stop ${name}`),
            setPaused() {}, setMenuOpen() {},
            captureSessionState: () => ({ from: name }),
            restoreSessionState: (s: { from: string }) => void log.push(`restore ${s.from}`),
            restorePreferences: (s: { from: string }) => void log.push(`preferences ${s.from}`),
          };
          return world as unknown as GameWorld;
        } finally {
          if (!finished) log.push(`freed ${name}`);
        }
      },
      new CityPreference({ getItem: () => null, setItem: () => undefined }),
      async () => false,
      clock,
    );
    const restore = () => {
      host.detach();
      if (before) Object.defineProperty(g, 'window', before);
      else delete g.window;
    };
    return { host, clock, log, canvas, restore, fire: (name: string) => listeners.get(name)?.({ preventDefault() {} }) };
  }

  test('a second choice drops the first build; the car and the room carry over', () => {
    const { host, clock, log, canvas, restore } = setup();
    try {
      const states: string[] = [];
      host.events.on('HOST_STATE', (s) => states.push(s.status));
      host.attach(canvas);
      expect(host.getState().status).toBe('loading');
      expect(host.getWorld()).toBeNull();
      clock.runAll();
      expect(states).toEqual(['loading', 'running']);
      expect(host.getLatest('BUILD_PROGRESS')?.progress).toBe(1);
      log.length = 0;

      // A new theme, then the level editor's reload while that is still being built.
      host.selectCity({ levelId: 'midtown', themeId: 'harbor-dusk' });
      clock.tick();
      host.reloadLevel();
      clock.runAll();
      expect(log).toEqual([
        'stop midtown/metro-1999',
        'build midtown/harbor-dusk',
        'freed midtown/harbor-dusk',
        'build midtown/harbor-dusk',
        'restore midtown/metro-1999',
        'start midtown/harbor-dusk in friends',
      ]);
      log.length = 0;

      // A theme, then another city: only the car and settings go there, and it is that city's room.
      host.selectCity({ levelId: 'midtown', themeId: 'metro-1999' });
      clock.tick();
      host.selectCity({ levelId: 'chicago', themeId: 'metro-1999' });
      clock.runAll();
      expect(log.slice(-3)).toEqual(['build chicago/metro-1999', 'preferences midtown/harbor-dusk', 'start chicago/metro-1999 in chicago-open']);
      expect(log.filter((l) => l.startsWith('start'))).toHaveLength(1);
    } finally {
      restore();
    }
  });

  test('the HUD is there only while a world runs; the loading screen from the first picture on', () => {
    const { host, clock, canvas, restore, fire } = setup();
    try {
      const shown = [screenFor(host.getState().status)];
      host.events.on('HOST_STATE', (s) => screenFor(s.status) !== shown.at(-1) && shown.push(screenFor(s.status)));
      host.attach(canvas);
      clock.runAll();
      expect(shown).toEqual(['loading', 'hud']);
      // Another city: covered at once, not a moment later.
      host.selectCity({ levelId: 'chicago', themeId: 'metro-1999' });
      expect(shown.at(-1)).toBe('loading');
      clock.runAll();
      fire('webglcontextlost');
      fire('webglcontextrestored');
      clock.runAll();
      expect(shown).toEqual(['loading', 'hud', 'loading', 'hud', 'problem', 'loading', 'hud']);
      expect(screenFor('error')).toBe('problem');
    } finally {
      restore();
    }
  });

  test('a lost graphics context drops the build and starts it again when it is back', () => {
    const { host, clock, log, canvas, restore, fire } = setup();
    try {
      host.attach(canvas);
      clock.tick();
      fire('webglcontextlost');
      expect(host.getState().status).toBe('context-lost');
      clock.runAll();
      expect(log).toEqual(['build midtown/metro-1999', 'freed midtown/metro-1999']);
      fire('webglcontextrestored');
      expect(host.getState().status).toBe('loading');
      clock.runAll();
      expect(host.getState().status).toBe('running');
      host.selectCity({ levelId: 'midtown', themeId: 'harbor-dusk' });
      clock.tick();
      host.detach();
      clock.runAll();
      expect(log.at(-1)).toBe('freed midtown/harbor-dusk');
      expect(host.getState().status).toBe('detached');
    } finally {
      restore();
    }
  });

  test('a build that throws shows the error', () => {
    const { host, clock, log, canvas, restore } = setup(true);
    const { error } = console;
    console.error = () => {};
    try {
      host.attach(canvas);
      clock.runAll();
      expect(host.getState()).toMatchObject({ status: 'error', errorMessage: 'out of memory' });
      expect(log.at(-1)).toBe('freed midtown/metro-1999');
    } finally {
      console.error = error;
      restore();
    }
  });
});
