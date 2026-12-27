import { ContentCatalog, ContentFormat, TrafficProfile } from '@metro/content';
import { GAME_CONTENT } from './catalog';

/** The profile of any vehicle that names none. */
export const DEFAULT_TRAFFIC_PROFILE_ID = 'default';

/** How a type of traffic drives (`content/catalog/traffic/`), by id. */
export function trafficProfile(id: string, catalog: ContentCatalog = GAME_CONTENT): TrafficProfile {
  const profile = catalog.get(ContentFormat.TrafficProfile, id) ?? GAME_CONTENT.get(ContentFormat.TrafficProfile, id);
  if (!profile) throw new Error(`No traffic profile "${id}" in content/catalog/traffic/`);
  return profile;
}

/** An ordinary car's; cops on patrol drive by it too. */
export const DEFAULT_TRAFFIC_PROFILE: TrafficProfile = trafficProfile(DEFAULT_TRAFFIC_PROFILE_ID);
