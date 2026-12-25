import type { Level } from './schemas/level';
import { MAX_HIDE_SEC } from './schemas/difficulty';
import type { Goal, Limit, MissionStep, Scene } from './schemas/missionBlocks';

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

const CONTROL_NAMES: Readonly<Record<Control, string>> = {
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
const CONTROLS: Readonly<Record<Goal['type'] | Limit['type'], readonly Control[]>> = {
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
  const { police, streets } = step.scene;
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
    if (g.type === 'lose-police' && g.clearSec !== undefined && g.clearSec >= allowed) out.push(`the time limit of ${allowed} s ends before the ${g.clearSec} s to lie low are over`);
  }
  return out;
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
      limits: hasLimit(m.timeLimitSec) ? [{ type: 'time', sec: m.timeLimitSec }, ...limits] : limits,
      scene: { rivals: m.rivals ?? false, streets: 'open', freshProps: false, policeShift: m.policeShift ?? 0, ...scene, police: m.police ?? scene?.police ?? 'normal' },
      car: m.carClass ? { class: m.carClass } : {},
    },
  ];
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
  const { checkpoints, laps = 1 } = m;
  switch (m.kind) {
    case 'cruise':
      return null;
    case 'blitz':
    case 'checkpoint':
      return { goal: { type: 'gates', checkpoints, laps, loop: false }, limits: [{ type: 'wreck', result: 'wrecked' }] };
    case 'circuit':
      return { goal: { type: 'gates', checkpoints, laps, loop: true }, limits: [], scene: { streets: 'closed', police: POLICE_ON_CLOSED_STREETS ? 'normal' : 'off' } };
    case 'rampage':
      return { goal: { type: 'smash', count: m.targetSmashCount ?? 1, near: checkpoints }, limits: [], scene: { freshProps: true } };
    case 'stunt':
      return { goal: { type: 'stunts', points: m.targetScore ?? 1 }, limits: [] };
    case 'delivery':
      return {
        goal: { type: 'gates', checkpoints, laps, loop: false },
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
