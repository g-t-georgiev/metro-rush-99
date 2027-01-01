import { type Goal, type Level, missionSteps, type MissionStep, type SlalomRow, stopsOf, type TimeBonus } from '@metro/content';
import type { MissionCheckpoint, MissionDefinition } from '../missions';
import type { PitGate } from '../pits';
import { type RaceSetup, setupKey } from '../raceSetup';
import { slalomGates } from '../slalom';

/** Which step of a mission of several a definition is. */
export interface StageInfo {
  /** What it is saved under once finished. */
  id: string;
  title: string;
  /** Counted from 0. */
  index: number;
  count: number;
}

/** Looks a level's markers up: a start, a stop to drive to, and a pit gate. */
export interface MarkerPlaces {
  start(id: string): { x: number; y: number; z: number; yawRad: number };
  stop(id: string): MissionCheckpoint;
  pit(id: string): PitGate;
}

/** What stands along a course besides its checkpoints: slalom gates, pit gates and the seconds each checkpoint gives. */
export function courseExtras(
  { slalom, pits, bonus }: { slalom?: readonly SlalomRow[]; pits?: readonly string[]; bonus?: readonly TimeBonus[] },
  checkpoints: readonly string[],
  places: MarkerPlaces,
): Pick<MissionDefinition, 'slalom' | 'pits' | 'bonusSec'> {
  return {
    ...(slalom ? { slalom: slalomGates(slalom, (id) => places.start(id), checkpoints) } : {}),
    ...(pits ? { pits: pits.map((id) => places.pit(id)) } : {}),
    ...(bonus ? { bonusSec: checkpoints.map((id) => bonus.reduce((sum, b) => sum + (b.at === id ? b.sec : 0), 0)) } : {}),
  };
}

/** The kind of one-step mission a step is most like: it gives it its words on the HUD. */
function likeKind({ goals, limits }: MissionStep): MissionDefinition['kind'] {
  switch (goals[0].type) {
    case 'gates':
      return limits.some((l) => l.type === 'cargo') ? 'delivery' : 'checkpoint';
    case 'smash':
      return 'rampage';
    case 'stunts':
      return 'stunt';
    case 'lose-police':
      return 'escape';
    case 'stay-hidden':
      return 'hide';
    case 'follow':
      return 'tail';
  }
}

/**
 * The steps of a mission, each as a mission of its own with the same id, so
 * that everything that asks what is being driven knows no more than that step.
 */
export function stagesOf(m: Level['missions'][number], places: MarkerPlaces): MissionDefinition[] | undefined {
  if (!m.steps) return undefined;
  const written = m.steps;
  return missionSteps(m)!.map((step, index) => {
    const stops = step.goals.map(stopsOf).find((s) => s.length > 0) ?? [];
    const goal = <T extends Goal['type']>(type: T) => step.goals.find((g): g is Extract<Goal, { type: T }> => g.type === type);
    const clock = step.limits.find((l) => l.type === 'time');
    const time = clock?.sec ?? 0;
    const follow = goal('follow');
    const target = follow && places.start(follow.start);
    return {
      id: m.id,
      title: m.title,
      subtitle: m.subtitle ?? '',
      kind: likeKind(step),
      timeLimit: time,
      laps: goal('gates')?.laps,
      anyOrder: goal('gates')?.order === 'any',
      hasRivals: step.scene.rivals,
      carClass: m.carClass,
      targetSmashCount: goal('smash')?.count,
      tail: follow && target && { prefab: follow.prefab, start: { x: target.x, z: target.z, yawRad: target.yawRad }, speedMs: follow.speedMs, maxDistanceM: follow.maxDistanceM, minDistanceM: follow.minDistanceM },
      spawn: places.start(step.start),
      checkpoints: stops.map((id) => places.stop(id)),
      ...courseExtras({ slalom: goal('gates')?.slalom, pits: step.scene.pits, bonus: clock?.bonus }, stops, places),
      blocks: step,
      stage: { id: step.id, title: written[index].title, index, count: written.length },
    };
  }).map(({ timeLimit, ...stage }) => ({ ...stage, ...timeLimits(timeLimit) }));
}

/** A limit as a definition carries it: the base to scale by difficulty, or exact ones. */
export function timeLimits(limit: Level['missions'][number]['timeLimitSec']): Pick<MissionDefinition, 'timeLimitSec' | 'timeLimitByTier'> {
  if (typeof limit === 'number') return { timeLimitSec: limit, timeLimitByTier: undefined };
  const { easy, hard } = limit;
  return {
    timeLimitSec: limit.normal ?? easy ?? hard ?? 0,
    // One between easy's and hard's for a normal that was left out.
    timeLimitByTier: easy === undefined || hard === undefined ? limit : { normal: (easy + hard) / 2, ...limit },
  };
}

/** What is being driven, for whatever is kept per mission: each step counts for itself, and so does a race as the player chose it. */
export const runKey = (m: { id: string; stage?: Pick<StageInfo, 'id'>; setup?: RaceSetup }): string => (m.stage ? `${m.id}/${m.stage.id}` : m.setup ? `${m.id}~${setupKey(m.setup)}` : m.id);
