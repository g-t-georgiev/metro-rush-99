import { ContentFormat, policeTierNumbers, PoliceTuning } from '@metro/content';
import { GAME_CONTENT } from './catalog';

function load(): PoliceTuning {
  const tuning = GAME_CONTENT.get(ContentFormat.PoliceTuning, 'default');
  if (!tuning) throw new Error('No police tuning "default" in content/catalog/police/');
  return tuning;
}

/** How the police notice, chase, lose and look for the player (`content/catalog/police/default.json`), as `normal` plays; the other difficulties change some. */
export const POLICE_TUNING: PoliceTuning = load();

const byTier = new Map<string, PoliceTuning>();

/** The same for one difficulty: the file's numbers, with those its `tiers` entry gives in their place. */
export function policeTuningFor(tier: string): PoliceTuning {
  let tuning = byTier.get(tier);
  if (!tuning) byTier.set(tier, (tuning = policeTierNumbers(POLICE_TUNING, tier)));
  return tuning;
}

/** The rules for a roadblock at this heat: the hotter the chase, the tighter they can be. */
export function roadblockAt({ roadblock }: Readonly<PoliceTuning>, heat: number): PoliceTuning['roadblock'] {
  return Object.assign({}, roadblock, ...roadblock.tighter.filter((t) => t.heat <= heat));
}
