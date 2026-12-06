import { clamp } from '@metro/sim/engine/math';
import { GameAction, IGameInputAdapter, InputFrameBuffer, KeyBindingMap } from '@metro/sim/engine/input/types';

export class GamepadInputAdapter implements IGameInputAdapter {
  public readonly id = 'gamepad';
  public readonly label = 'Gamepad';
  public enabled = true;
  public deadzone = 0.14;
  public connectedName: string | null = null;

  private readonly prevButtons = new Map<number, boolean>();

  public attach(): void {
    // Gamepad API is polled every step; connection events are optional
  }

  public detach(): void {
    this.prevButtons.clear();
    this.connectedName = null;
  }

  public poll(buffer: InputFrameBuffer, _bindings: KeyBindingMap): void {
    if (!this.enabled || typeof navigator === 'undefined' || !navigator.getGamepads) {
      this.connectedName = null;
      return;
    }

    const pads = navigator.getGamepads();
    let activePad: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) {
        activePad = p;
        break;
      }
    }

    if (!activePad) {
      this.connectedName = null;
      this.prevButtons.clear();
      return;
    }

    this.connectedName = activePad.id;

    // Left stick X steering
    const rawX = activePad.axes[0] ?? 0;
    if (Math.abs(rawX) > this.deadzone) {
      const mag = clamp((Math.abs(rawX) - this.deadzone) / (1 - this.deadzone), 0, 1);
      if (rawX < 0) {
        buffer.analog.steerLeft = Math.max(buffer.analog.steerLeft, mag);
      } else {
        buffer.analog.steerRight = Math.max(buffer.analog.steerRight, mag);
      }
    }

    // D-pad steering fallback (buttons 14=left, 15=right)
    if (activePad.buttons[14]?.pressed) buffer.analog.steerLeft = 1;
    if (activePad.buttons[15]?.pressed) buffer.analog.steerRight = 1;

    // Triggers (RT=7 throttle, LT=6 brake) + face button A=0 / X=2
    const rt = activePad.buttons[7]?.value ?? 0;
    const lt = activePad.buttons[6]?.value ?? 0;
    if (rt > 0.05) buffer.analog.throttle = Math.max(buffer.analog.throttle, rt);
    if (lt > 0.05) buffer.analog.brake = Math.max(buffer.analog.brake, lt);
    if (activePad.buttons[0]?.pressed) buffer.analog.throttle = 1;
    if (activePad.buttons[2]?.pressed || activePad.buttons[1]?.pressed) {
      buffer.analog.handbrake = 1;
    }

    // Edge-triggered utility buttons: Y=3 cycleCamera, Back/Select=8 resetVehicle, Start=9 nextMission
    const edgeButton = (btnIdx: number, action: GameAction): void => {
      const isDown = Boolean(activePad?.buttons[btnIdx]?.pressed);
      const wasDown = this.prevButtons.get(btnIdx) ?? false;
      if (isDown && !wasDown) {
        buffer.pressed.add(action);
      }
      this.prevButtons.set(btnIdx, isDown);
    };

    edgeButton(3, 'cycleCamera');
    edgeButton(4, 'shiftDown');
    edgeButton(5, 'shiftUp');
    edgeButton(8, 'resetVehicle');
    edgeButton(9, 'nextMission');
    edgeButton(10, 'horn'); // left stick click
  }
}
