import { ContentFormat, PoliceTuning } from '@metro/content';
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
  if (!tuning) {
    const base: Record<string, unknown> = { ...POLICE_TUNING };
    for (const [section, numbers] of Object.entries((POLICE_TUNING.tiers as Record<string, object | undefined>)[tier] ?? {})) {
      base[section] = { ...(base[section] as object), ...numbers };
    }
    tuning = base as PoliceTuning;
    byTier.set(tier, tuning);
  }
  return tuning;
}
