import { ContentFormat } from '@metro/content';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { RACER_TUNING } from '@metro/sim/game/content/racerTuning';
import { pickStreetFinish } from '@metro/sim/game/streetFinish';
import { bakedLevel } from '../content/bakedLevels';
import type { DuelCar } from './DuelRoom';

/** Where two players of a level race to: as for a street racer, from between the two and the way the one who asked faces. */
export type DuelFinishLookup = (levelId: string, asker: Readonly<DuelCar>, other: Readonly<DuelCar>) => { x: number; z: number } | null;

export const contentDuelFinish: DuelFinishLookup = (levelId, asker, other) => {
  const level = GAME_CONTENT.get(ContentFormat.Level, levelId);
  if (!level) return null;
  const { roadGraph, halfExtent } = bakedLevel(level);
  return pickStreetFinish(roadGraph, halfExtent, (asker.x + other.x) / 2, (asker.z + other.z) / 2, asker.fwdX, asker.fwdZ, RACER_TUNING.duel);
};
