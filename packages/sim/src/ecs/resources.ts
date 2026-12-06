import type { CitySim } from '../game/citySim';
import type { MissionManager } from '../game/missions';

/**
 * World resources: singletons stored on the ECSWorld (`world.setResource`)
 * instead of on a placeholder entity, so systems read them directly rather
 * than querying for "the first entity with a CityComponent".
 */
export class CityResource {
  public static readonly typeName = 'CityResource';
  constructor(public readonly city: CitySim) {}
}

export class MissionResource {
  public static readonly typeName = 'MissionResource';
  constructor(public readonly manager: MissionManager) {}
}
