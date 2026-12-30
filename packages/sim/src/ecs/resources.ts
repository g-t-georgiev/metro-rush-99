import type { CitySim } from '../game/citySim';
import type { MissionManager } from '../game/missions';
import type { SignalDemand } from '../game/signalDemand';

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

/** Who is coming to which traffic light: drivers tell it, `SignalControlSystem` reads it. */
export class SignalDemandResource {
  public static readonly typeName = 'SignalDemandResource';
  constructor(public readonly demand: SignalDemand) {}
}
