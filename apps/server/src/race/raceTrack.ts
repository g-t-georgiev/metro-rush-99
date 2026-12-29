import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import type { CarClass } from '@metro/content';
import { isRaceMission, racesOnline } from '@metro/shared';
import { GateRules, RaceCourse, raceCourse } from '@metro/sim/game/raceGates';
import { bakedLevel } from '../content/bakedLevels';
import { freeRoamOf, MissionKind, missionsFromLevel } from '@metro/sim/game/missions';

/** What the server needs of a mission to referee a race on it. */
export interface RaceTrack {
  levelId: string;
  missionId: string;
  title: string;
  kind: MissionKind;
  laps: number;
  /** A class race: only cars of this class may be ready. */
  carClass?: CarClass;
  checkpoints: ReadonlyArray<{ x: number; z: number; radius: number; gate?: GateRules }>;
  /** Not to be raced online (`racesOnline`), only driven alone. */
  solo?: boolean;
  /** Its gates, by the same roads the clients' missions use; worked out from the checkpoints alone when left out. */
  course?: RaceCourse;
  spawn: { x: number; y: number; z: number; yawRad: number };
}

export type RaceTrackLookup = (levelId: string, missionId: string) => RaceTrack | null;

/**
 * Missions from the game's own levels, as bundled with the server (the same
 * content the clients load). Any mission: a race needs one with checkpoints
 * (`isRaceMission`, checked by `RaceRoom.select`), cops and robbers only its start.
 */
export const contentRaceTrack: RaceTrackLookup = (levelId, missionId) => {
  const level = GAME_CONTENT.get(ContentFormat.Level, levelId);
  if (!level) return null;
  const missions = missionsFromLevel(level);
  const m = [...missions, freeRoamOf(missions)].find((x) => x.id === missionId);
  if (!m) return null;
  return {
    levelId,
    missionId,
    title: m.title,
    kind: m.kind,
    laps: Math.max(1, m.laps ?? 1),
    ...(m.carClass ? { carClass: m.carClass } : {}),
    ...(isRaceMission(m) && !racesOnline(m) ? { solo: true } : {}),
    checkpoints: m.checkpoints.map(({ x, z, radius, gate }) => ({ x, z, radius, ...(gate ? { gate } : {}) })),
    ...(isRaceMission(m) ? { course: raceCourse(m, bakedLevel(level).roadGraph) } : {}),
    spawn: { ...m.spawn },
  };
};
