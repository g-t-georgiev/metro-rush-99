import { clamp } from '@metro/sim/engine/math';
import { GameAction, IGameInputAdapter, InputFrameBuffer, KeyBindingMap } from '@metro/sim/engine/input/types';

export class TouchInputAdapter implements IGameInputAdapter {
  public readonly id = 'touch';
  public readonly label = 'Touch / On-Screen';
  public enabled = true;

  private readonly activeValues = new Map<GameAction, number>();
  private readonly queuedPresses = new Set<GameAction>();

  public attach(): void {}

  public detach(): void {
    this.releaseAll();
  }

  public releaseAll(): void {
    this.activeValues.clear();
    this.queuedPresses.clear();
  }

  public setActionState(action: GameAction, value: number): void {
    const clamped = clamp(value, 0, 1);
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
    for (const action of this.queuedPresses) {
      buffer.pressed.add(action);
    }
    this.queuedPresses.clear();
  }
}
