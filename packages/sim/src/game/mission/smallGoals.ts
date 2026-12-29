import type { SmallGoal, SmallGoalType } from '@metro/content';
import type { MissionMoment, MissionRun } from './judge';

/** A small goal of an event being driven: its checkpoint, if it has one, by its number and its name. */
export type EventSmallGoal = Exclude<SmallGoal, { type: 'lead' }> | { type: 'lead'; gate: number; label: string };

/** `done` before the end is a promise: it still takes the win. */
export type SmallGoalState = 'open' | 'done' | 'lost';

/** One small goal and how it stands. */
export interface SmallGoalHud {
  goal: EventSmallGoal;
  state: SmallGoalState;
}

type Of<T extends SmallGoalType> = Extract<EventSmallGoal, { type: T }>;

/** How a small goal stands, from what was counted in this run. Like the other judges it keeps nothing. */
type SmallGoalJudge<G> = (goal: G, run: MissionRun) => SmallGoalState;

const KMH = 3.6;
const reached = (yes: boolean): SmallGoalState => (yes ? 'done' : 'open');
/** One that lasts to the finish. */
const kept = (yes: boolean, { finished }: MissionRun): SmallGoalState => (!yes ? 'lost' : finished ? 'done' : 'open');

const JUDGES: { readonly [T in SmallGoalType]: SmallGoalJudge<Of<T>> } = {
  clean: ({ maxDamage }, run) => kept(run.counters.damage <= maxDamage, run),
  speed: ({ kmh }, { counters }) => reached(counters.topSpeedMs * KMH >= kmh),
  stunts: ({ points }, { counters }) => reached(counters.stuntScore >= points),
  smash: ({ count }, { counters }) => reached(counters.smashedInAll >= count),
  'no-nitro': (_goal, run) => kept(run.counters.nitroSec === 0, run),
  lead: (_goal, { counters }) => (counters.ledThere === 0 ? 'open' : counters.ledThere > 0 ? 'done' : 'lost'),
};

export const smallGoalState = (goal: EventSmallGoal, run: MissionRun): SmallGoalState => (JUDGES[goal.type] as SmallGoalJudge<EventSmallGoal>)(goal, run);

/** Counts what happened in this step. `gates`: the ones passed in it; `leading`: ahead of every rival. */
export function countForSmallGoals(goals: readonly EventSmallGoal[], { counters, smashed }: MissionRun, { world, dt }: MissionMoment, gates: readonly number[], leading: boolean): void {
  counters.damage += world.damageTaken;
  counters.topSpeedMs = Math.max(counters.topSpeedMs, world.speedMs);
  counters.smashedInAll = Math.max(counters.smashedInAll, smashed);
  if (world.nitro) counters.nitroSec += dt;
  for (const goal of goals) {
    if (goal.type === 'stunts') counters.stuntScore += world.stuntPoints;
    if (goal.type === 'lead' && counters.ledThere === 0 && gates.includes(goal.gate)) counters.ledThere = leading ? 1 : -1;
  }
}
