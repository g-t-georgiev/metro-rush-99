import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, ParkedCarComponent, TrafficBrainComponent, TransformComponent } from '@metro/sim/ecs/components';
import { quat, vec3 } from '@metro/sim/engine/math';
import { RemoteVehicleComponent } from './presentationComponents';
import { type DrawnGate, type GateCar, moveGates } from '../game/exitGates';

/** Lifts the gates at the edge of the map for traffic that drives out of town. */
export class ExitGateSystem extends System {
  public readonly name = 'ExitGateSystem';
  public override readonly phase = 'presentation';
  private readonly cars: GateCar[] = [];
  private readonly forward = vec3.create();

  /** `edgeM`: how far from the middle of the map cars come near a gate. */
  constructor(private readonly gates: readonly DrawnGate[], private readonly edgeM: number, private readonly inReplay: () => boolean) {
    super();
  }

  public update(world: ECSWorld, { dt }: SystemContext): void {
    this.cars.length = 0;
    if (this.inReplay()) this.addReplayed(world);
    else this.addTraffic(world);
    moveGates(this.gates, this.cars, dt);
  }

  private addTraffic(world: ECSWorld): void {
    for (const id of world.query(TrafficBrainComponent, KinematicBodyComponent, ActiveComponent)) {
      if (!world.requireComponent(id, ActiveComponent).active || world.getComponent(id, ParkedCarComponent)?.parked) continue;
      const { position, headingRad } = world.requireComponent(id, KinematicBodyComponent).body;
      this.add(position, headingRad);
    }
  }

  /** In a replay every car is drawn as another player's. */
  private addReplayed(world: ECSWorld): void {
    for (const id of world.query(RemoteVehicleComponent, TransformComponent)) {
      if (world.requireComponent(id, RemoteVehicleComponent).outOfBubble) continue;
      const { position, rotation } = world.requireComponent(id, TransformComponent);
      quat.getForward(this.forward, rotation);
      this.add(position, Math.atan2(-this.forward.x, -this.forward.z));
    }
  }

  private add({ x, y, z }: Readonly<{ x: number; y: number; z: number }>, headingRad: number): void {
    if (Math.max(Math.abs(x), Math.abs(z)) > this.edgeM) this.cars.push({ x, y, z, headingRad });
  }
}
