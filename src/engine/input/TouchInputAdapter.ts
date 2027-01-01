import { clamp } from '@metro/sim/engine/math';
import { GameAction, IGameInputAdapter, InputFrameBuffer, KeyBindingMap } from '@metro/sim/engine/input/types';
import { ThumbPedals } from './ThumbPedals';

/** Who works the gas on a touch screen: the thumb, or the car itself until the brake is held. */
export type TouchGas = 'hand' | 'auto';

export class TouchInputAdapter implements IGameInputAdapter {
  public readonly id = 'touch';
  public readonly label = 'Touch / On-Screen';
  public enabled = true;

  /** Gas and N2O, which one thumb works together. */
  public readonly pedals = new ThumbPedals();
  private gas: TouchGas = 'hand';
  /** With automatic gas: the player has touched something since the car was last put to rest. */
  private underWay = false;
  private readonly activeValues = new Map<GameAction, number>();
  private readonly queuedPresses = new Set<GameAction>();

  public attach(): void {}

  public detach(): void {
    this.releaseAll();
  }

  public releaseAll(): void {
    this.activeValues.clear();
    this.queuedPresses.clear();
    this.pedals.releaseAll();
    this.restGas();
  }

  public setGas(mode: TouchGas): void {
    if (mode === this.gas) return;
    this.gas = mode;
    this.pedals.releaseAll();
    this.restGas();
  }

  /** Automatic gas waits for the next touch: at the start of an event, after the menu. */
  public restGas(): void {
    this.underWay = false;
  }

  public setActionState(action: GameAction, value: number): void {
    const clamped = clamp(value, 0, 1);
    if (clamped > 0) this.underWay = true;
    const prev = this.activeValues.get(action) ?? 0;
    if (clamped > 0.1 && prev <= 0.1) {
      this.queuedPresses.add(action);
    }
    if (clamped <= 0) {
      this.activeValues.delete(action);
    } else {
      this.activeValues.set(action, clamped);
    }
  }

  public triggerPress(action: GameAction): void {
    this.queuedPresses.add(action);
  }

  public poll(buffer: InputFrameBuffer, _bindings: KeyBindingMap): void {
    if (!this.enabled) {
      this.queuedPresses.clear();
      return;
    }

    for (const [action, val] of this.activeValues.entries()) {
      buffer.analog[action] = Math.max(buffer.analog[action], val);
    }
    this.pollPedals(buffer);
    for (const action of this.queuedPresses) {
      buffer.pressed.add(action);
    }
    this.queuedPresses.clear();
  }

  /** The brake ends nitro and the gas that nobody holds by hand. */
  private pollPedals({ analog }: InputFrameBuffer): void {
    const { gas, nitro } = this.pedals;
    if (gas || nitro) this.underWay = true;
    // A thumb that has stayed on a button since before the car was put to rest.
    for (const held of this.activeValues.values()) if (held > 0) this.underWay = true;
    const braking = (this.activeValues.get('brake') ?? 0) > 0.1;
    const auto = this.gas === 'auto' && this.underWay;
    if (gas || (!braking && (nitro || auto))) analog.throttle = 1;
    if (nitro && !braking) analog.nitro = 1;
  }
}
