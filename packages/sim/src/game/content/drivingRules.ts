import { ContentFormat, type DriverKind, type DrivingRules } from '@metro/content';
import { GAME_CONTENT } from './catalog';

/** What a kind of driver minds on the road (`content/catalog/driving/`). */
export function drivingRules(kind: DriverKind): DrivingRules {
  const rules = GAME_CONTENT.get(ContentFormat.DrivingRules, kind);
  if (!rules) throw new Error(`No driving rules "${kind}" in content/catalog/driving/`);
  return rules;
}
