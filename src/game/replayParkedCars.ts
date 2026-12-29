import type { ECSWorld, EntityId } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent } from '@metro/sim/ecs/components';
import type { RaycastVehicle } from '@metro/sim/engine/physics';
import type { RaceReplayPlayer } from '@metro/sim/sim/raceReplay';

interface Before {
  id: EntityId;
  x: number;
  y: number;
  z: number;
  headingRad: number;
  vehicle: RaycastVehicle | null;
  parked: boolean;
  leavingSec: number;
}

/** Has the cars from the curb stand in for themselves in a replay, and puts them back where they were after it. */
export class ReplayParkedCars {
  private readonly before: Before[] = [];
  private readonly pose = { x: 0, y: 0, z: 0, headingRad: 0, driving: false };

  public begin(ecs: ECSWorld): void {
    this.before.length = 0;
    for (const id of ecs.query(ParkedCarComponent, KinematicBodyComponent)) {
      const kin = ecs.requireComponent(id, KinematicBodyComponent);
      const { parked, leavingSec } = ecs.requireComponent(id, ParkedCarComponent);
      const { x, y, z } = kin.body.position;
      this.before.push({ id, x, y, z, headingRad: kin.body.headingRad, vehicle: kin.vehicle, parked, leavingSec });
      // Drawn from the recorded pose, not from its springs.
      kin.vehicle = null;
    }
  }

  public show(ecs: ECSWorld, replay: RaceReplayPlayer): void {
    const { pose } = this;
    this.before.forEach(({ id }, index) => {
      const here = replay.parkedCar(index, pose);
      ecs.requireComponent(id, ActiveComponent).active = here;
      if (!here) return;
      const car = ecs.requireComponent(id, ParkedCarComponent);
      car.parked = true;
      car.leavingSec = pose.driving ? 0 : -1;
      this.place(ecs.requireComponent(id, KinematicBodyComponent), pose);
    });
  }

  public end(ecs: ECSWorld): void {
    for (const was of this.before) {
      const kin = ecs.requireComponent(was.id, KinematicBodyComponent);
      this.place(kin, was);
      kin.vehicle = was.vehicle;
      Object.assign(ecs.requireComponent(was.id, ParkedCarComponent), { parked: was.parked, leavingSec: was.leavingSec });
    }
    this.before.length = 0;
  }

  private place(kin: KinematicBodyComponent, { x, y, z, headingRad }: Readonly<{ x: number; y: number; z: number; headingRad: number }>): void {
    Object.assign(kin.body.position, { x, y, z });
    kin.body.headingRad = headingRad;
    kin.capturePrev();
  }
}
