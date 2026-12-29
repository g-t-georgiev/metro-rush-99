import { type Goal, type GoalType, type Limit, type LimitType, missionSteps, type MissionStep } from '@metro/content';
import type { MissionDefinition } from '../missions';

const steps = new WeakMap<MissionDefinition, MissionStep | null>();

/**
 * The blocks a mission is made of (goals, limits, scene, car), or null for
 * free roam. Markers go by their number here: the mission itself has the places.
 */
export function stepOf(m: MissionDefinition): MissionStep | null {
  let step = steps.get(m);
  if (step === undefined) {
    const { tail } = m;
    step =
      m.blocks ??
      missionSteps({
        kind: m.kind,
        start: 'start',
        checkpoints: m.checkpoints.map((_, i) => String(i)),
        timeLimitSec: m.timeLimitByTier ?? m.timeLimitSec,
        timeBonus: m.bonusSec?.flatMap((sec, i) => (sec > 0 ? [{ at: String(i), sec }] : [])),
        pits: m.pits?.map((_, i) => String(i)),
        laps: m.laps,
        rivals: m.hasRivals,
        carClass: m.carClass,
        targetSmashCount: m.targetSmashCount,
        fragility: m.fragility,
        copCount: m.copCount,
        escapeSec: m.escapeSec,
        police: m.police,
        policeShift: m.policeShift,
        traffic: m.traffic,
        arrest: m.arrest,
        targetScore: m.targetScore,
        tail: tail && { ...tail, start: 'tail-start' },
      })?.[0] ?? null;
    steps.set(m, step);
  }
  return step;
}

export function goalOf<T extends GoalType>(m: MissionDefinition, type: T): Extract<Goal, { type: T }> | null {
  return (stepOf(m)?.goals.find((g) => g.type === type) as Extract<Goal, { type: T }> | undefined) ?? null;
}

export function limitOf<T extends LimitType>(m: MissionDefinition, type: T): Extract<Limit, { type: T }> | null {
  return (stepOf(m)?.limits.find((l) => l.type === type) as Extract<Limit, { type: T }> | undefined) ?? null;
}

/** Whether the player has the streets to themselves while the mission runs. */
export const noTraffic = (m: MissionDefinition): boolean => stepOf(m)?.scene.traffic === 'off';

/** Whether the level's circuit barriers are up while the mission runs. */
export const closesStreets = (m: MissionDefinition): boolean => stepOf(m)?.scene.streets === 'closed';
