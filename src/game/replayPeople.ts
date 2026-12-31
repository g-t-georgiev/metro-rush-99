import type { ECSWorld, EntityId } from '@metro/shared';
import { ActiveComponent, PedestrianBrainComponent } from '@metro/sim/ecs/components';
import type { RaceReplayPlayer } from '@metro/sim/sim/raceReplay';

/** Moved by less than this from one picture to the next, they stand, m. */
const STILL_M = 0.0005;
/** Makes them look as if they walk: a step too small to see, but one, m. */
const STRIDE_M = 0.003;

interface Before {
  id: EntityId;
  active: boolean;
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  headingRad: number;
  prevHeadingRad: number;
  diveTimer: number;
  hopTimer: number;
}

/**
 * Has the people of the city stand in for themselves in a replay, and puts
 * them back where they were after it. Who was not noted is not shown.
 */
export class ReplayPeople {
  private readonly before: Before[] = [];
  private readonly pose = { x: 0, y: 0, z: 0, headingRad: 0, leap: 0 };

  public begin(ecs: ECSWorld): void {
    this.before.length = 0;
    for (const id of ecs.query(PedestrianBrainComponent)) {
      const { position: p, prevPosition: prev, headingRad, prevHeadingRad, diveTimer, hopTimer } = ecs.requireComponent(id, PedestrianBrainComponent);
      const active = ecs.getComponent(id, ActiveComponent)?.active !== false;
      this.before.push({ id, active, x: p.x, y: p.y, z: p.z, prevX: prev.x, prevY: prev.y, prevZ: prev.z, headingRad, prevHeadingRad, diveTimer, hopTimer });
    }
  }

  public show(ecs: ECSWorld, replay: RaceReplayPlayer): void {
    const { pose } = this;
    this.before.forEach(({ id }, index) => {
      const here = replay.person(index, pose);
      ecs.requireComponent(id, ActiveComponent).active = here;
      if (!here) return;
      const ped = ecs.requireComponent(id, PedestrianBrainComponent);
      const { position: p, prevPosition: prev } = ped;
      const walks = Math.abs(pose.x - p.x) + Math.abs(pose.z - p.z) > STILL_M;
      Object.assign(p, { x: pose.x, y: pose.y, z: pose.z });
      Object.assign(prev, { x: pose.x + (walks ? STRIDE_M : 0), y: pose.y, z: pose.z });
      ped.headingRad = ped.prevHeadingRad = pose.headingRad;
      ped.diveTimer = Math.max(0, pose.leap) * ped.diveDuration;
      ped.hopTimer = Math.max(0, -pose.leap) * ped.hopDuration;
    });
  }

  public end(ecs: ECSWorld): void {
    for (const { id, active, x, y, z, prevX, prevY, prevZ, ...was } of this.before) {
      const ped = ecs.requireComponent(id, PedestrianBrainComponent);
      ecs.requireComponent(id, ActiveComponent).active = active;
      Object.assign(ped.position, { x, y, z });
      Object.assign(ped.prevPosition, { x: prevX, y: prevY, z: prevZ });
      Object.assign(ped, was);
    }
    this.before.length = 0;
  }
}
