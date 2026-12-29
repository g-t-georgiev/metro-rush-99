import { type GoalType, Level, missionSteps, type MissionStep, ONE_STEP_FIELDS } from '@metro/content';
import { type EditResult, type LevelDoc } from './levelEdits';
import { missionChoices } from './fieldChoices';
import { lastWaypoint } from './routeEdits';

type MissionDoc = NonNullable<LevelDoc['missions']>[number];
type StepDoc = NonNullable<MissionDoc['steps']>[number];

const freeStepId = (steps: readonly { id: string }[]): string => {
  let n = steps.length + 1;
  while (steps.some((s) => s.id === `step-${n}`)) n++;
  return `step-${n}`;
};

type NewStep = Pick<StepDoc, 'title' | 'goals' | 'limits' | 'scene'>;

/** What a new step can be, by what there is to do in it: `label` as offered, `make` what it is to begin with. */
export const STEP_KINDS: Readonly<Record<GoalType, { label: string; make: (start: string, car: string) => NewStep }>> = {
  gates: { label: 'Drive somewhere', make: (start) => ({ title: 'Drive on', goals: [{ type: 'gates', checkpoints: [start] }] }) },
  'lose-police': {
    label: 'Lose the police',
    make: () => ({
      title: 'Get away',
      goals: [{ type: 'lose-police' }],
      limits: [
        { type: 'wreck', result: 'busted' },
        { type: 'arrest', result: 'failed' },
      ],
    }),
  },
  'stay-hidden': {
    label: 'Hide from the police',
    make: () => ({ title: 'Lie low', goals: [{ type: 'stay-hidden' }], limits: [{ type: 'arrest', result: 'failed' }], scene: { police: 'hunt' } }),
  },
  smash: { label: 'Smash things', make: () => ({ title: 'Make a mess', goals: [{ type: 'smash', count: 10 }], scene: { freshProps: true } }) },
  stunts: { label: 'Do stunts', make: () => ({ title: 'Put on a show', goals: [{ type: 'stunts', points: 300 }] }) },
  follow: {
    label: 'Follow a car',
    make: (start, prefab) => ({
      title: 'Follow the car',
      goals: [{ type: 'follow', prefab, start, stops: [start], speedMs: 14, maxDistanceM: 90, minDistanceM: 14 }],
      limits: [{ type: 'target-lost' }, { type: 'target-alarmed' }],
    }),
  },
};

/** The next step of a mission, valid as it is, for the author to change. One that leads somewhere leads to its own start until a place is picked. */
export function nextStep(steps: readonly { id: string }[], start: string, kind: GoalType = 'lose-police'): StepDoc {
  return { id: freeStepId(steps), start, ...STEP_KINDS[kind].make(start, missionChoices('steps.goals.prefab', [])![0]) };
}

/** Where a mission ends: the last place it leads to, else the last start. */
function endOf(doc: LevelDoc, mission: number): string {
  const m = doc.missions![mission];
  if (!m.steps) return lastWaypoint(doc, { mission })?.id ?? m.start;
  for (let step = m.steps.length - 1; step >= 0; step--) {
    const id = lastWaypoint(doc, { mission, step })?.id ?? m.steps[step].start;
    if (id) return id;
  }
  return m.start;
}

/** One more step at the end of a mission that has several, beginning where it ended before. */
export function addStep(doc: LevelDoc, index: number, kind?: GoalType): EditResult {
  const m = doc.missions?.[index];
  if (!m?.steps) return { ok: false, error: 'split the mission into steps first' };
  const steps = [...m.steps, nextStep(m.steps, endOf(doc, index), kind)];
  return { ok: true, doc: { ...doc, missions: doc.missions!.map((old, i) => (i === index ? { ...m, steps } : old)) } };
}

/** A mission's one step as it is written in a list of several: what is as usual is left out. */
function written({ goals, limits, scene }: MissionStep, title: string): StepDoc {
  const { rivals, streets, police, policeShift, freshProps, traffic, pits } = scene;
  const own = {
    ...(rivals ? { rivals } : {}),
    ...(streets !== 'open' ? { streets } : {}),
    ...(police !== 'normal' ? { police } : {}),
    ...(policeShift !== 0 ? { policeShift } : {}),
    ...(freshProps ? { freshProps } : {}),
    ...(traffic ? { traffic } : {}),
    ...(pits ? { pits } : {}),
  };
  return {
    id: 'step-1',
    title,
    goals: goals.map((g) => (g.type === 'gates' ? { type: g.type, checkpoints: [...g.checkpoints], ...(g.order === 'any' ? { order: g.order } : {}), ...(g.laps > 1 ? { laps: g.laps } : {}), ...(g.slalom ? { slalom: g.slalom } : {}) } : { ...g })),
    limits: limits.map((l) => ({ ...l })),
    ...(Object.keys(own).length > 0 ? { scene: own } : {}),
  };
}

/** Why a mission cannot become the first of several steps; null when it can. */
export function whyOneStep(m: MissionDoc): string | null {
  if (m.kind === 'cruise') return 'free roam has no steps';
  if (m.kind === 'circuit') return 'a circuit cannot be a step: its barriers would go up round the player';
  return null;
}

/** Turns a mission of one step into one of several: what it was, and a second step of the kind chosen. */
export function splitIntoSteps(doc: LevelDoc, index: number, kind?: GoalType): EditResult {
  const m = doc.missions?.[index];
  if (!m) return { ok: false, error: `no mission ${index}` };
  if (m.steps) return { ok: true, doc };
  const why = whyOneStep(m);
  if (why) return { ok: false, error: why };
  const read = Level.shape.missions.safeParse([m]).data?.[0];
  const only = read && missionSteps(read)?.[0];
  if (!only) return { ok: false, error: 'finish the mission first' };
  // A mission of several steps has no small goals.
  const { checkpoints: _, timeLimitSec: _t, smallGoals: _s, ...rest } = m;
  for (const key of ONE_STEP_FIELDS) delete rest[key];
  const first = written(only, m.title);
  const steps = [first, nextStep([first], endOf(doc, index), kind)];
  return { ok: true, doc: { ...doc, missions: doc.missions!.map((old, i) => (i === index ? { ...rest, kind: 'steps', steps } : old)) } };
}
