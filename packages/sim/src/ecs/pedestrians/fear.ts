import type { ECSWorld } from '@metro/shared';
import { flatLength } from '../../engine/math';
import { PEOPLE_TUNING } from '../../game/content/peopleTuning';
import { NearbyIndex } from '../../game/nearbyIndex';
import type { PedestrianBrainComponent, PlayerVehicleComponent } from '../components';
import { AgentCrashEvent } from '../events';

const { fear: FEAR } = PEOPLE_TUNING;
/** Fear jumps from person to person this often, so a fright runs through a crowd and is not there at once. */
const SPREAD_EVERY_STEPS = 8;
/** Below this it is forgotten, and the next fright is a new one. */
const CALM = 0.05;

/** How afraid people are: of what nearly hit them, of a crash, and because others are. It fades by itself. */
export class PedestrianFear {
  private readonly afraid = new NearbyIndex<PedestrianBrainComponent>();
  private step = 0;

  /** Frightens someone at least this much; `ped.scare` is where it came from. */
  public frighten(ped: PedestrianBrainComponent, amount: number): void {
    ped.fear = Math.max(ped.fear, amount);
  }

  public update(world: ECSWorld, peds: readonly PedestrianBrainComponent[], { vehicle }: PlayerVehicleComponent, dt: number): void {
    for (const ped of peds) {
      ped.fear = Math.max(0, ped.fear - dt / FEAR.fadeSec);
      if (ped.fear < CALM) ped.turnedBack = false;
    }
    if (vehicle.lastImpactDeltaV >= FEAR.crashMs) this.crash(peds, vehicle.position.x, vehicle.position.y, vehicle.position.z);
    for (const c of world.events.read(AgentCrashEvent)) if (c.impactSpeed >= FEAR.crashMs) this.crash(peds, c.x, c.y, c.z);
    if (++this.step % SPREAD_EVERY_STEPS === 0) this.spread(peds);
  }

  private crash(peds: readonly PedestrianBrainComponent[], x: number, y: number, z: number): void {
    // One up on a freeway is not theirs to mind.
    if (y > 3) return;
    for (const ped of peds) {
      if (ped.fear >= FEAR.crash || flatLength(ped.position.x - x, ped.position.z - z) > FEAR.crashRangeM) continue;
      ped.fear = FEAR.crash;
      ped.scare.x = x;
      ped.scare.z = z;
    }
  }

  private spread(peds: readonly PedestrianBrainComponent[]): void {
    this.afraid.clear();
    let any = false;
    for (const ped of peds) {
      if (ped.fear < FEAR.spreadFrom) continue;
      this.afraid.add(ped.position.x, ped.position.z, ped);
      any = true;
    }
    if (!any) return;
    for (const ped of peds) {
      for (const from of this.afraid.near(ped.position.x, ped.position.z)) {
        const caught = from.fear * FEAR.spreadShare;
        if (from === ped || caught <= ped.fear || flatLength(from.position.x - ped.position.x, from.position.z - ped.position.z) > FEAR.spreadM) continue;
        ped.fear = caught;
        ped.scare.x = from.scare.x;
        ped.scare.z = from.scare.z;
      }
    }
  }
}

/** Whether someone is too afraid to go about their business. */
export const isAlarmed = (ped: Readonly<PedestrianBrainComponent>): boolean => ped.fear >= FEAR.turnBackAbove;

/** How much faster than usual they walk. */
export const fearPace = (ped: Readonly<PedestrianBrainComponent>): number => 1 + FEAR.hurryBy * ped.fear;
