import type { Level } from './schemas/level';
import { MAX_HIDE_SEC } from './schemas/difficulty';
import type { z } from 'zod';
import type { Goal, Limit, MissionStep, Scene, SlalomRow, WrittenStep } from './schemas/missionBlocks';
import type { SmallGoal } from './schemas/smallGoals';
import { MAX_OPEN_GATES, MAX_SLALOM_GATES } from './schemas/missionBlocks';

/*
 * Turns the missions of a level into blocks (`schemas/missionBlocks.ts`) and
 * finds blocks that cannot go together. Pure: the content build, the editor,
 * the game and the server all read a mission the same way.
 */

type LevelMission = Level['missions'][number];

/** The one step of a mission written by its `kind`. */
export const ONLY_STEP = 'main';

/** Whether there are police on a fenced circuit. The one place that says so. */
const POLICE_ON_CLOSED_STREETS = false;

/** What a block can have a say in. Only one block of a step may control each. */
export type Control = 'clock' | 'wreck' | 'cargo' | 'arrest' | 'police' | 'target' | 'target-far' | 'target-near' | 'route' | 'smashes' | 'stunts';

export const CONTROL_NAMES: Readonly<Record<Control, string>> = {
  clock: 'set the time allowed',
  wreck: 'decide what a wreck means',
  cargo: 'judge the cargo',
  arrest: 'decide what an arrest means',
  police: 'give the police their orders',
  target: 'drive the car to follow',
  'target-far': 'judge the distance to the car ahead',
  'target-near': 'judge the distance to the car ahead',
  route: 'say where to drive',
  smashes: 'count what is smashed',
  stunts: 'count stunt points',
};

/** What each block controls. A new kind of block must be listed here. */
export const CONTROLS: Readonly<Record<Goal['type'] | Limit['type'], readonly Control[]>> = {
  gates: ['route'],
  smash: ['smashes'],
  stunts: ['stunts'],
  'lose-police': ['police'],
  'stay-hidden': [],
  follow: ['route', 'target'],
  time: ['clock'],
  wreck: ['wreck'],
  cargo: ['cargo'],
  arrest: ['arrest'],
  'target-lost': ['target-far'],
  'target-alarmed': ['target-near'],
};

/** Limits that mean nothing without a goal of this type. */
const NEEDS_GOAL: Partial<Record<Limit['type'], Goal['type']>> = { 'target-lost': 'follow', 'target-alarmed': 'follow' };

/** Goals that being put on a street nearby, with the police gone, would cheat. */
const NO_RESTART: Partial<Record<Goal['type'], string>> = {
  gates: 'it could move the player along the course',
  'lose-police': 'the police let go of whoever they have caught',
  'stay-hidden': 'the police let go of whoever they have caught',
};

/**
 * Why a step's blocks cannot be put together; empty when they can. Blocks that
 * only watch something never clash, and steps follow each other, so they don't either.
 */
export function stepClashes(step: MissionStep): string[] {
  const out: string[] = [];
  const holder = new Map<Control, string>();
  const { police, streets, rivals } = step.scene;
  const blocks: { type: string; controls: readonly Control[] }[] = [...step.goals, ...step.limits].map(({ type }) => ({ type, controls: CONTROLS[type] }));
  // The usual police are nobody's orders.
  if (police !== 'normal') blocks.push({ type: `police ${police}`, controls: ['police'] });
  for (const { type, controls } of blocks) {
    for (const control of controls) {
      const other = holder.get(control);
      if (other === undefined) holder.set(control, type);
      else out.push(other === type ? `"${type}" is there twice` : `"${other}" and "${type}" cannot go together: both ${CONTROL_NAMES[control]}`);
    }
  }
  for (const { type } of step.limits) {
    const goal = NEEDS_GOAL[type];
    if (goal && !step.goals.some((g) => g.type === goal)) out.push(`limit "${type}" needs the goal "${goal}"`);
  }
  if (streets === 'closed' && police !== 'off' && !POLICE_ON_CLOSED_STREETS) out.push('closed streets and police cannot go together: they cannot reach a fenced track');
  if (police === 'off' && step.limits.some((l) => l.type === 'arrest')) out.push('limit "arrest" needs police');
  if (step.limits.some((l) => l.type === 'arrest' && l.result === 'restart-nearby')) {
    for (const { type } of step.goals) if (NO_RESTART[type]) out.push(`"${type}" and an arrest that restarts nearby cannot go together: ${NO_RESTART[type]}`);
  }
  const hiding = step.goals.some((g) => g.type === 'stay-hidden');
  if (hiding && police !== 'hunt') out.push('goal "stay-hidden" needs police who hunt');
  const allowed = shortestTime(step);
  if (hiding && allowed <= MAX_HIDE_SEC) out.push(`the time limit of ${allowed} s is too short to hide in: it must be over ${MAX_HIDE_SEC} s`);
  for (const g of step.goals) {
    if (g.type === 'gates' && g.order === 'any') {
      if (g.loop || g.laps > 1) out.push('checkpoints in any order and laps cannot go together');
      if (g.checkpoints.length > MAX_OPEN_GATES) out.push(`checkpoints in any order: at most ${MAX_OPEN_GATES}`);
    }
    if (g.type === 'gates' && g.slalom) {
      if (rivals) out.push('a slalom and rivals cannot go together: they do not drive round cones');
      if (g.laps > 1) out.push('a slalom and laps cannot go together');
      if (g.slalom.reduce((n, row) => n + row.gates, 0) > MAX_SLALOM_GATES) out.push(`a slalom: at most ${MAX_SLALOM_GATES} gates in all`);
      out.push(...rowFaults(g.slalom, g.checkpoints, g.order));
    }
    if (g.type === 'lose-police' && g.clearSec !== undefined && g.clearSec >= allowed) out.push(`the time limit of ${allowed} s ends before the ${g.clearSec} s to lie low are over`);
  }
  const checkpoints = new Set(step.goals.flatMap((g) => (g.type === 'gates' ? g.checkpoints : [])));
  for (const l of step.limits) {
    if (l.type !== 'time' || !l.bonus) continue;
    if (!hasLimit(l.sec)) out.push('checkpoints that give time need a time limit');
    for (const { at } of l.bonus) if (!checkpoints.has(at)) out.push(`"${at}" gives time but is no checkpoint here`);
  }
  return out;
}

/** What a step's blocks may do but hardly should: they work together, though the player will wonder. */
export function stepDoubts(step: MissionStep): string[] {
  const following = step.goals.some((g) => g.type === 'follow');
  return following && step.scene.police === 'hunt' ? ['police who hunt will chase the player away from the car to follow'] : [];
}

/** The least time any difficulty written down allows; Infinity without a limit. */
function shortestTime(step: MissionStep): number {
  const times = step.limits.flatMap((l) => (l.type !== 'time' ? [] : typeof l.sec === 'number' ? [l.sec] : Object.values(l.sec)));
  return Math.min(...times.filter((t) => t > 0));
}

/**
 * The steps of a mission, in order. A mission written by its `kind` is one step
 * made of that kind's blocks; null for free roam, which is no mission.
 */
export function missionSteps(m: Omit<LevelMission, 'id' | 'title' | 'subtitle'>): MissionStep[] | null {
  if (m.steps) return m.steps.map((step, i) => blocksOfStep(m, step, i));
  const blocks = blocksOfKind(m);
  if (!blocks) return null;
  const { goal, scene } = blocks;
  const limits = withArrest(blocks.limits, m.arrest);
  return [
    {
      id: ONLY_STEP,
      start: m.start,
      goals: [goal],
      need: 'all',
      limits: hasLimit(m.timeLimitSec) || m.timeBonus ? [{ type: 'time', sec: m.timeLimitSec, ...(m.timeBonus ? { bonus: m.timeBonus } : {}) }, ...limits] : limits,
      scene: {
        rivals: m.rivals ?? false,
        streets: 'open',
        freshProps: false,
        policeShift: m.policeShift ?? 0,
        ...scene,
        police: m.police ?? scene?.police ?? 'normal',
        ...(m.traffic ? { traffic: m.traffic } : {}),
        ...(m.pits ? { pits: m.pits } : {}),
      },
      car: m.carClass ? { class: m.carClass } : {},
    },
  ];
}

const USUAL_SCENE: Scene = { rivals: false, streets: 'open', police: 'normal', policeShift: 0, freshProps: false };

const blocksOfStep = (m: Pick<LevelMission, 'start' | 'carClass'>, { id, start, goals, need, limits, scene }: WrittenStep, i: number): MissionStep => ({
  id,
  start: i === 0 ? m.start : (start ?? m.start),
  goals,
  need,
  limits,
  scene: scene ?? USUAL_SCENE,
  car: m.carClass ? { class: m.carClass } : {},
});

/** What is wrong with when the rows of a slalom count. */
function rowFaults(rows: readonly SlalomRow[], checkpoints: readonly string[], order: string): string[] {
  const out: string[] = [];
  // How many checkpoints have to be taken before each row counts.
  const taken = rows.map(({ after }) => (after === undefined ? 0 : checkpoints.indexOf(after) + 1));
  rows.forEach(({ from, to, after }, i) => {
    if (after !== undefined && order === 'any') out.push('a slalom row after a checkpoint needs its checkpoints in a fixed order');
    if (after !== undefined && taken[i] === 0) out.push(`the slalom row after "${after}": that is not a checkpoint of this step`);
    if (after !== undefined && taken[i] === checkpoints.length) out.push(`the slalom row after "${after}": that is the finish`);
    if (i > 0 && taken[i] < taken[i - 1]) out.push(`slalom row ${i + 1} counts before row ${i}: list them in the order they are driven`);
    // Else a car that backs up on the first would drive the second.
    const again = rows.slice(0, i).some((r, j) => ((r.from === from && r.to === to) || (r.from === to && r.to === from)) && taken[j] >= taken[i]);
    if (again) out.push(`slalom row ${i + 1} is on the same line as one before it: say "after" which checkpoint it counts`);
  });
  return out;
}

/** What a mission written by its `kind` says about its one step; one with `steps` says it there. */
export const ONE_STEP_FIELDS = ['order', 'laps', 'rivals', 'targetSmashCount', 'fragility', 'copCount', 'escapeSec', 'police', 'policeShift', 'arrest', 'slalom', 'timeBonus', 'pits', 'traffic', 'targetScore', 'tail'] as const;

/** What is wrong with a mission's list of steps itself, whatever its blocks; empty when it is fine. */
export function stepListFaults(m: LevelMission): string[] {
  if (m.kind !== 'steps') return m.steps ? [`only missions of the kind "steps" have steps, not a ${m.kind}`] : [];
  if (!m.steps) return ['a mission of the kind "steps" needs its steps'];
  const out: string[] = [];
  const outside: string[] = ONE_STEP_FIELDS.filter((key) => m[key] !== undefined);
  if (m.checkpoints.length > 0) outside.push('checkpoints');
  if (hasLimit(m.timeLimitSec)) outside.push('timeLimitSec');
  for (const key of outside) out.push(`"${key}" belongs in a step's own blocks`);
  const seen = new Set<string>();
  m.steps.forEach((step, i) => {
    if (seen.has(step.id)) out.push(`duplicate step id "${step.id}"`);
    seen.add(step.id);
    if (i === 0 && step.start) out.push(`step "${step.id}" is the first: it starts where the mission does`);
    if (i > 0 && !step.start) out.push(`step "${step.id}" needs a start of its own`);
    // The player drives straight on from one step to the next.
    if (step.scene?.streets === 'closed' || step.goals.some((g) => g.type === 'gates' && g.loop)) out.push(`step "${step.id}" cannot be a circuit: its barriers would go up round the player`);
    if (step.goals.filter((g) => stopsOf(g).length > 0).length > 1) out.push(`step "${step.id}" has two goals with places of their own: the player can only be shown one way`);
  });
  return out;
}

/** What is wrong with a mission's small goals; empty when they fit it. */
export function smallGoalFaults(m: LevelMission): string[] {
  if (!m.smallGoals) return [];
  if (m.kind === 'cruise') return ['free roam has no small goals: nothing is won there'];
  if (m.kind === 'steps') return ['a mission of several steps has no small goals'];
  const out: string[] = [];
  const own = new Set<string>(missionSteps(m)?.[0]?.goals.map((g) => g.type));
  const seen = new Set<string>();
  for (const goal of m.smallGoals) {
    if (seen.has(goal.type)) out.push(`small goal "${goal.type}" is there twice`);
    seen.add(goal.type);
    if (own.has(goal.type)) out.push(`small goal "${goal.type}" is what the mission is won by`);
    if (goal.type !== 'lead') continue;
    if (!m.rivals) out.push('small goal "lead" needs rivals');
    const at = m.checkpoints.indexOf(goal.at);
    if (at < 0) out.push(`small goal "lead": "${goal.at}" is no checkpoint here`);
    else if (at === m.checkpoints.length - 1) out.push('small goal "lead": being first at the finish is winning');
  }
  return out;
}

/** A goal as written in a file, its defaults left out, or as read from it. */
type GoalDoc = z.input<typeof Goal>;
type LimitDoc = z.input<typeof Limit>;

/** The markers a goal leads to, in order. */
export function stopsOf(goal: GoalDoc): readonly string[] {
  if (goal.type === 'gates') return goal.checkpoints;
  if (goal.type === 'smash') return goal.near ?? [];
  return goal.type === 'follow' ? goal.stops : [];
}

/** The parts of a mission that name markers, as written in the file or read from it. */
type MarkerUser = Pick<LevelMission, 'start'> &
  Partial<Pick<LevelMission, 'slalom' | 'timeBonus' | 'pits' | 'smallGoals'>> & {
    checkpoints?: string[];
    tail?: { start: string };
    steps?: { start?: string; goals: GoalDoc[]; limits?: LimitDoc[]; scene?: z.input<typeof Scene> }[];
  };

/** The same mission with every marker it names put through `rename`. */
export function renameMissionMarkers<M extends MarkerUser>(m: M, rename: (id: string) => string): M {
  const rows = <R extends { from: string; to: string; after?: string }>(slalom: R[]): R[] => slalom.map((r) => ({ ...r, from: rename(r.from), to: rename(r.to), ...(r.after ? { after: rename(r.after) } : {}) }));
  const bonuses = <B extends { at: string }>(bonus: B[]): B[] => bonus.map((b) => ({ ...b, at: rename(b.at) }));
  const goal = (g: GoalDoc): GoalDoc => {
    if (g.type === 'gates') return { ...g, checkpoints: g.checkpoints.map(rename), ...(g.slalom ? { slalom: rows(g.slalom) } : {}) };
    if (g.type === 'smash') return g.near ? { ...g, near: g.near.map(rename) } : g;
    return g.type === 'follow' ? { ...g, start: rename(g.start), stops: g.stops.map(rename) } : g;
  };
  const small = (g: SmallGoal): SmallGoal => (g.type === 'lead' ? { ...g, at: rename(g.at) } : g);
  const limit = (l: LimitDoc): LimitDoc => (l.type === 'time' && l.bonus ? { ...l, bonus: bonuses(l.bonus) } : l);
  return {
    ...m,
    start: rename(m.start),
    ...(m.checkpoints ? { checkpoints: m.checkpoints.map(rename) } : {}),
    ...(m.tail ? { tail: { ...m.tail, start: rename(m.tail.start) } } : {}),
    ...(m.slalom ? { slalom: rows(m.slalom) } : {}),
    ...(m.timeBonus ? { timeBonus: bonuses(m.timeBonus) } : {}),
    ...(m.pits ? { pits: m.pits.map(rename) } : {}),
    ...(m.smallGoals ? { smallGoals: m.smallGoals.map(small) } : {}),
    ...(m.steps
      ? {
          steps: m.steps.map((s) => ({
            ...s,
            ...(s.start ? { start: rename(s.start) } : {}),
            goals: s.goals.map(goal),
            ...(s.limits ? { limits: s.limits.map(limit) } : {}),
            ...(s.scene?.pits ? { scene: { ...s.scene, pits: s.scene.pits.map(rename) } } : {}),
          })),
        }
      : {}),
  };
}

/** Every marker a mission names, its start first. */
export function missionMarkers(m: MarkerUser): string[] {
  const out: string[] = [];
  renameMissionMarkers(m, (id) => (out.push(id), id));
  return out;
}

/** A kind's limits with the mission's own rule for an arrest, if it has one. */
function withArrest(limits: Limit[], arrest: LevelMission['arrest']): Limit[] {
  if (!arrest) return limits;
  const rest = limits.filter((l) => l.type !== 'arrest');
  return arrest === 'off' ? rest : [...rest, { type: 'arrest', result: arrest }];
}

const hasLimit = (sec: LevelMission['timeLimitSec']): boolean => (typeof sec === 'number' ? sec > 0 : Object.values(sec).some((s) => s > 0));

/** What each kind has always been made of. Circuits, rampages and stunt shows tow and repair a wreck; the rest end with it. */
function blocksOfKind(m: Parameters<typeof missionSteps>[0]): { goal: Goal; limits: Limit[]; scene?: Partial<Scene> } | null {
  const { checkpoints, laps = 1, order = 'fixed' } = m;
  const gates = (loop = false): Goal => ({ type: 'gates', checkpoints, order, laps, loop, ...(m.slalom ? { slalom: m.slalom } : {}) });
  switch (m.kind) {
    case 'cruise':
    case 'steps':
      return null;
    case 'blitz':
    case 'checkpoint':
      return { goal: gates(), limits: [{ type: 'wreck', result: 'wrecked' }] };
    case 'circuit':
      return { goal: gates(true), limits: [], scene: { streets: 'closed', police: POLICE_ON_CLOSED_STREETS ? 'normal' : 'off' } };
    case 'rampage':
      return { goal: { type: 'smash', count: m.targetSmashCount ?? 1, near: checkpoints }, limits: [], scene: { freshProps: true } };
    case 'stunt':
      return { goal: { type: 'stunts', points: m.targetScore ?? 1 }, limits: [] };
    case 'delivery':
      return {
        goal: gates(),
        limits: [{ type: 'wreck', result: 'cargo' }, { type: 'cargo', ...(m.fragility ? { fragility: m.fragility } : {}) }],
      };
    case 'escape':
      return {
        goal: { type: 'lose-police', ...(m.copCount ? { cops: m.copCount } : {}), ...(m.escapeSec ? { clearSec: m.escapeSec } : {}) },
        limits: [{ type: 'wreck', result: 'busted' }, { type: 'arrest', result: 'failed' }],
      };
    case 'hide':
      return {
        goal: { type: 'stay-hidden' },
        limits: [{ type: 'wreck', result: 'wrecked' }, { type: 'arrest', result: 'failed' }],
        scene: { police: 'hunt' },
      };
    case 'tail': {
      if (!m.tail) return null;
      const { prefab, start, speedMs, maxDistanceM, minDistanceM } = m.tail;
      return {
        goal: { type: 'follow', prefab, start, stops: checkpoints, speedMs, maxDistanceM, minDistanceM },
        limits: [{ type: 'wreck', result: 'lost' }, { type: 'target-alarmed' }, { type: 'target-lost' }],
      };
    }
  }
}
