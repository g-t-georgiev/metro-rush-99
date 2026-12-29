import { ActiveComponent, KinematicBodyComponent, type RivalBrainComponent } from '../components';
import type { ECSWorld } from '@metro/shared';
import type { StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { RACER_TUNING } from '../../game/content/racerTuning';
import { isSpotVisibleToPlayer, type VelocityCameraFrustum } from '../../game/trafficBubble';
import type { TrackRibbon } from '../../sim/racingLine';
import { putCar } from '../putCar';

const { lost: LOST } = RACER_TUNING.race;
/** Raised roads are looked for up to this height, m. */
const ABOVE_M = 30;

/**
 * A rival that gets no further along the course, as beside a ramp it missed,
 * is put back on the line where it last ran on the ground: out of the
 * player's sight, behind where it was and clear of other cars.
 */
export class RivalRecovery {
  /** What the camera sees; null without one. */
  public frustum: VelocityCameraFrustum | null = null;
  private readonly scratch: StaticCollider[] = [];

  /** `doneM`: how far along the course it is. `from`: the line's sample at the gate it passed last. True when it was put back. */
  public update(world: ECSWorld, city: CitySim, id: number, r: RivalBrainComponent, ribbon: TrackRibbon, from: number, doneM: number, player: Readonly<{ x: number; z: number }>, dt: number): boolean {
    if (Math.abs(doneM - r.gainedM) > LOST.gainM) {
      r.gainedM = doneM;
      r.noGainSec = 0;
      return false;
    }
    r.noGainSec += dt;
    if (r.noGainSec < LOST.afterSec) return false;
    // Looked for once in a while, not in every step.
    r.noGainSec = LOST.afterSec - LOST.againSec;
    const kin = world.requireComponent(id, KinematicBodyComponent);
    if (this.seen(city, player, kin.body.position)) return false;
    for (let i = Math.min(r.ribbonSampleHint, ribbon.samples.length - 1); i >= Math.max(0, from); i--) {
      const { cx: x, cz: z, tx, tz } = ribbon.samples[i];
      if (city.groundHeightAt(x, z, ABOVE_M, ABOVE_M) !== 0 || this.taken(world, id, x, z)) continue;
      if (this.seen(city, player, { x, z })) return false;
      putCar(kin, { x, y: 0, z, headingRad: Math.atan2(-tx, -tz) }, LOST.speedMs);
      r.clearRoute();
      r.ribbonSampleHint = i;
      r.currentLateralOffsetM = 0;
      r.gainedM = -Infinity;
      return true;
    }
    return false;
  }

  private seen(city: CitySim, player: Readonly<{ x: number; z: number }>, at: Readonly<{ x: number; z: number }>): boolean {
    return isSpotVisibleToPlayer(city, this.frustum, player.x, player.z, at.x, at.z, this.scratch);
  }

  private taken(world: ECSWorld, self: number, x: number, z: number): boolean {
    return world.query(KinematicBodyComponent, ActiveComponent).some((id) => {
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      return id !== self && world.requireComponent(id, ActiveComponent).active && Math.hypot(position.x - x, position.z - z) < LOST.clearM;
    });
  }
}
