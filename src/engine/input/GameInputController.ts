import { clamp } from '@metro/sim/engine/math';
import { GamepadInputAdapter } from './GamepadInputAdapter';
import { rebindKey, sanitizeBindings, upgradeSavedBindings } from './bindings';
import { KeyboardInputAdapter } from './KeyboardInputAdapter';
import { TouchInputAdapter } from './TouchInputAdapter';
import {
  DEFAULT_KEY_BINDINGS,
  DriveInputs,
  GameAction,
  IGameInputAdapter,
  InputFrameBuffer,
  KeyBindingMap,
} from '@metro/sim/engine/input/types';

const STORAGE_KEY = 'metro_rush_99_key_bindings_v2';
const OLD_STORAGE_KEY = 'metro_rush_99_key_bindings_v1';

function createEmptyBuffer(): InputFrameBuffer {
  return {
    analog: {
      throttle: 0,
      brake: 0,
      steerLeft: 0,
      steerRight: 0,
      handbrake: 0,
      horn: 0,
      shiftUp: 0,
      shiftDown: 0,
      toggleTransmission: 0,
      resetVehicle: 0,
      resetProps: 0,
      cycleCamera: 0,
      toggleWideFov: 0,
      toggleMinimap: 0,
      toggleHeadlights: 0,
      cycleRadio: 0,
      toggleRetro: 0,
      toggleFog: 0,
      nextMission: 0,
      toggleRearViewMirror: 0,
      rewind: 0,
      nitro: 0,
      openWorldMap: 0,
      signalLeft: 0,
      signalRight: 0,
    },
    pressed: new Set<GameAction>(),
  };
}

export class GameInputController {
  private readonly adapters = new Map<string, IGameInputAdapter>();
  private bindings: KeyBindingMap;
  private buffer: InputFrameBuffer = createEmptyBuffer();
  private menuOpen = false;

  public readonly keyboard: KeyboardInputAdapter;
  public readonly gamepad: GamepadInputAdapter;
  public readonly touch: TouchInputAdapter;

  constructor() {
    this.bindings = this.loadBindings();
    this.keyboard = new KeyboardInputAdapter();
    this.gamepad = new GamepadInputAdapter();
    this.touch = new TouchInputAdapter();

    this.registerAdapter(this.keyboard);
    this.registerAdapter(this.gamepad);
    this.registerAdapter(this.touch);
  }

  public registerAdapter(adapter: IGameInputAdapter): this {
    this.adapters.set(adapter.id, adapter);
    return this;
  }

  public getAdapters(): IGameInputAdapter[] {
    return Array.from(this.adapters.values());
  }

  public setAdapterEnabled(id: string, enabled: boolean): void {
    const adapter = this.adapters.get(id);
    if (adapter) {
      adapter.enabled = enabled;
    }
  }

  public attach(): void {
    for (const adapter of this.adapters.values()) {
      adapter.attach();
    }
  }

  public detach(): void {
    for (const adapter of this.adapters.values()) {
      adapter.detach();
    }
  }

  public getBindings(): KeyBindingMap {
    const clone = {} as KeyBindingMap;
    for (const k of Object.keys(this.bindings) as GameAction[]) {
      clone[k] = [...this.bindings[k]];
    }
    return clone;
  }

  /**
   * Bind `primaryCode` to `action`, taking it off any other action so one key
   * never drives two. Returns the action it was taken from, if any.
   */
  public setActionBinding(action: GameAction, primaryCode: string): GameAction | null {
    const { bindings, takenFrom } = rebindKey(this.bindings, action, primaryCode);
    this.bindings = bindings;
    this.saveBindings();
    return takenFrom;
  }

  public resetDefaultBindings(): KeyBindingMap {
    this.bindings = structuredClone(DEFAULT_KEY_BINDINGS);
    this.saveBindings();
    return this.getBindings();
  }

  private loadBindings(): KeyBindingMap {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) return sanitizeBindings(JSON.parse(raw));
      const old = window.localStorage.getItem(OLD_STORAGE_KEY);
      if (old) return sanitizeBindings(upgradeSavedBindings(JSON.parse(old)));
    } catch {
      // Ignore storage errors
    }
    return structuredClone(DEFAULT_KEY_BINDINGS);
  }

  private saveBindings(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.bindings));
    } catch {
      // Ignore storage errors
    }
  }

  /** Aggregates inputs from all enabled adapter plugins for the current fixed step. */
  public beginStep(): void {
    this.buffer = createEmptyBuffer();
    for (const adapter of this.adapters.values()) {
      if (adapter.enabled) {
        adapter.poll(this.buffer, this.bindings);
      }
    }
    if (this.menuOpen) this.buffer = createEmptyBuffer();
  }

  /** True while the menu has the player's keys: nothing pressed reaches the car, then or once it closes. */
  public get suspended(): boolean {
    return this.menuOpen;
  }

  public setSuspended(on: boolean): void {
    if (on === this.menuOpen) return;
    this.menuOpen = true;
    // The pedals leave the screen with the finger still on them.
    this.touch.releaseAll();
    this.beginStep();
    this.menuOpen = on;
  }

  public getActionValue(action: GameAction): number {
    return this.buffer.analog[action] ?? 0;
  }

  public wasPressed(action: GameAction): boolean {
    return this.buffer.pressed.has(action);
  }

  public getDriveInputs(): DriveInputs {
    const throttle = clamp(this.buffer.analog.throttle, 0, 1);
    const brake = clamp(this.buffer.analog.brake, 0, 1);
    const steer = clamp(this.buffer.analog.steerLeft - this.buffer.analog.steerRight, -1, 1);
    const handbrake = this.buffer.analog.handbrake > 0.5;
    const nitro = this.buffer.analog.nitro > 0.5;
    return { throttle, brake, steer, handbrake, nitro };
  }
}

export * from '@metro/sim/engine/input/types';
export * from './KeyboardInputAdapter';
export * from './GamepadInputAdapter';
export * from './TouchInputAdapter';
