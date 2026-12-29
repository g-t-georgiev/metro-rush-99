import { Level, missionSteps, type MissionStep, ONE_STEP_FIELDS } from '@metro/content';
import { type EditResult, type LevelDoc, missionLastWaypoint } from './levelEdits';

type MissionDoc = NonNullable<LevelDoc['missions']>[number];
type StepDoc = NonNullable<MissionDoc['steps']>[number];

const freeStepId = (steps: readonly { id: string }[]): string => {
  let n = steps.length + 1;
  while (steps.some((s) => s.id === `step-${n}`)) n++;
  return `step-${n}`;
};

/** A step to go on with: lose the police. It is valid as it is, for the author to change. */
export const nextStep = (steps: readonly { id: string }[], start: string): StepDoc => ({
  id: freeStepId(steps),
  title: 'Get away',
  start,
  goals: [{ type: 'lose-police' }],
  limits: [
    { type: 'wreck', result: 'busted' },
    { type: 'arrest', result: 'failed' },
  ],
});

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

/** Turns a mission of one step into one of several: what it was, and a second step for the author to change. */
export function splitIntoSteps(doc: LevelDoc, index: number): EditResult {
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
  const steps = [first, nextStep([first], missionLastWaypoint(doc, index)?.id ?? m.start)];
  return { ok: true, doc: { ...doc, missions: doc.missions!.map((old, i) => (i === index ? { ...rest, kind: 'steps', steps } : old)) } };
}
