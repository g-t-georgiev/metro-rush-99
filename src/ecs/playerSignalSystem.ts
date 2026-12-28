import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { PlayerVehicleComponent } from '@metro/sim/ecs/components';
import { CAR_LAMPS } from '@metro/sim/game/content/carLamps';
import { PlayerSignals, SignalFlasher, type SignalMode } from '../game/carSignals';
import { PlayerVisualComponent } from './presentationComponents';

/** Render system: the turn signals of the player's own car. */
export class PlayerSignalSystem extends System {
  public readonly name = 'PlayerSignalSystem';
  public override readonly phase = 'presentation';
  private readonly signals = new PlayerSignals();
  private readonly flasher = new SignalFlasher();
  private lastMode: SignalMode | null = null;

  constructor(private readonly mode: () => SignalMode) {
    super();
  }

  /** One of the two keys; they only count while the signals are manual. */
  public press(dir: -1 | 1): void {
    if (this.mode() === 'manual') this.signals.press(dir);
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const mode = this.mode();
    if (mode !== this.lastMode) this.signals.reset();
    this.lastMode = mode;
    for (const id of world.query(PlayerVehicleComponent, PlayerVisualComponent)) {
      const { vehicle } = world.requireComponent(id, PlayerVehicleComponent);
      this.signals.step(mode, vehicle.wheels[0].steerAngle, vehicle.forwardSpeedMs, ctx.dt, CAR_LAMPS.player);
      const { bodyRenderItem } = world.requireComponent(id, PlayerVisualComponent);
      bodyRenderItem.signalState = this.flasher.lit(this.signals.wanted, ctx.elapsedTime, CAR_LAMPS.signals);
    }
  }
}
