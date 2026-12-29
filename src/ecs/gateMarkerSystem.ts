import type { GateLook } from '@metro/content';
import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { mat4, quat, vec3 } from '@metro/sim/engine/math';
import { PlayerVehicleComponent } from '@metro/sim/ecs/components';
import { MissionResource } from '@metro/sim/ecs/resources';
import type { GateMark, RaceGateMarks } from '../game/raceGateMarks';
import { CameraRigComponent, GateMarkerComponent } from './presentationComponents';

/** Puts up the gates over the next checkpoints: each entity with a `GateMarkerComponent` is one. */
export class GateMarkerSystem extends System {
  public readonly name = 'GateMarkerSystem';
  public override readonly phase = 'presentation';
  private readonly turn = quat.identity();
  private readonly at = vec3.create();
  private readonly size = vec3.create();

  constructor(
    private readonly marks: RaceGateMarks,
    private readonly look: GateLook,
    private readonly groundAt: (x: number, z: number) => number,
    private readonly streetFinish: () => { x: number; z: number } | null,
  ) {
    super();
  }

  public update(world: ECSWorld, _ctx: SystemContext): void {
    const missions = world.getResource(MissionResource)?.manager;
    const [player] = world.query(PlayerVehicleComponent);
    if (!missions || player === undefined) return;
    // A replay has no next checkpoint.
    const replay = world.getComponent(player, CameraRigComponent)?.controller.isOverridden;
    const marks = replay ? [] : this.marks.update(missions, world.requireComponent(player, PlayerVehicleComponent).vehicle.position, this.streetFinish());
    world.query(GateMarkerComponent).forEach((id, i) => this.pose(world.requireComponent(id, GateMarkerComponent), marks[i]));
  }

  private pose(gate: GateMarkerComponent, mark: GateMark | undefined): void {
    gate.visible = mark !== undefined;
    if (!mark) return;
    const { barM, postM, glow } = this.look;
    const { color, opacity, clearM = this.look.clearM }: GateLook['next'] & { clearM?: number } = this.look[mark.look];
    const [left, right, bar] = gate.items;
    bar.mesh = mark.look === 'finish' ? gate.finishBar : gate.plainBar;
    quat.fromEulerYXZ(this.turn, mark.yawRad, 0, 0);
    const y = this.groundAt(mark.x, mark.z);
    const [ax, az] = [Math.cos(mark.yawRad), -Math.sin(mark.yawRad)];
    const height = clearM + barM;
    for (const [post, side] of [[left, -1], [right, 1]] as const) {
      vec3.set(this.at, mark.x + ax * mark.halfWidthM * side, y, mark.z + az * mark.halfWidthM * side);
      vec3.set(this.size, postM, height, postM);
      mat4.fromPositionQuatScale(post.worldMatrix, this.at, this.turn, this.size);
      vec3.copy(post.boundingCenter, this.at);
      post.boundingScale = height;
    }
    vec3.set(this.at, mark.x, y + clearM + barM / 2, mark.z);
    vec3.set(this.size, mark.halfWidthM * 2 - postM, barM, postM);
    mat4.fromPositionQuatScale(bar.worldMatrix, this.at, this.turn, this.size);
    vec3.copy(bar.boundingCenter, this.at);
    bar.boundingScale = mark.halfWidthM * 2;
    for (const item of gate.items) {
      item.tint = [color[0], color[1], color[2], opacity];
      item.emissive = glow;
    }
  }
}
