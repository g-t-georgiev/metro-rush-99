import { ContentFormat } from '@metro/content';
import { RACE_MISSION_KINDS } from '@metro/shared';
import { GAME_CONTENT } from '../../../../src/game/content/catalog';
import { MissionKind, missionsFromLevel } from '../../../../src/game/missions';

/** What the server needs of a mission to referee a race on it. */
export interface RaceTrack {
  levelId: string;
  missionId: string;
  title: string;
  kind: MissionKind;
  laps: number;
  checkpoints: ReadonlyArray<{ x: number; z: number; radius: number }>;
  spawn: { x: number; y: number; z: number; yawRad: number };
}

export type RaceTrackLookup = (levelId: string, missionId: string) => RaceTrack | null;

export function isRaceable(m: { kind: MissionKind; checkpoints: readonly unknown[] }): boolean {
  return RACE_MISSION_KINDS.includes(m.kind) && m.checkpoints.length > 0;
}

/** Races from the game's own levels, as bundled with the server (the same content the clients load). */
export const contentRaceTrack: RaceTrackLookup = (levelId, missionId) => {
  const level = GAME_CONTENT.get(ContentFormat.Level, levelId);
  if (!level) return null;
  const m = missionsFromLevel(level).find((x) => x.id === missionId);
  if (!m || !isRaceable(m)) return null;
  return {
    levelId,
    missionId,
    title: m.title,
    kind: m.kind,
    laps: Math.max(1, m.laps ?? 1),
    checkpoints: m.checkpoints.map(({ x, z, radius }) => ({ x, z, radius })),
    spawn: { ...m.spawn },
  };
};
