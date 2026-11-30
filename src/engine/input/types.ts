export type GameAction =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'handbrake'
  | 'resetVehicle'
  | 'resetProps'
  | 'cycleCamera'
  | 'toggleRetro'
  | 'toggleFog'
  | 'nextMission';

export const GAME_ACTION_LABELS: Record<GameAction, string> = {
  throttle: 'Accelerate',
  brake: 'Brake / Reverse',
  steerLeft: 'Steer Left',
  steerRight: 'Steer Right',
  handbrake: 'Handbrake / Drift',
  resetVehicle: 'Reset Car',
  resetProps: 'Reset City Props',
  cycleCamera: 'Cycle Camera',
  toggleRetro: '1999 Low-Res Mode',
  toggleFog: 'Toggle Distance Fog',
  nextMission: 'Cycle Mission',
};

export type KeyBindingMap = Record<GameAction, string[]>;

export const DEFAULT_KEY_BINDINGS: KeyBindingMap = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  steerLeft: ['KeyA', 'ArrowLeft'],
  steerRight: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  resetVehicle: ['KeyR'],
  resetProps: ['KeyT'],
  cycleCamera: ['KeyC'],
  toggleRetro: ['KeyV'],
  toggleFog: ['KeyF'],
  nextMission: ['KeyM'],
};

export interface DriveInputs {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // -1 (right) .. +1 (left)
  handbrake: boolean;
}

export interface InputFrameBuffer {
  analog: Record<GameAction, number>;
  pressed: Set<GameAction>;
}

export interface IGameInputAdapter {
  readonly id: string;
  readonly label: string;
  enabled: boolean;

  attach(): void;
  detach(): void;
  poll(buffer: InputFrameBuffer, bindings: KeyBindingMap): void;
}
