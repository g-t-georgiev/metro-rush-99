export type GameAction =
  | 'throttle'
  | 'brake'
  | 'steerLeft'
  | 'steerRight'
  | 'handbrake'
  | 'horn'
  | 'shiftUp'
  | 'shiftDown'
  | 'toggleTransmission'
  | 'resetVehicle'
  | 'resetProps'
  | 'cycleCamera'
  | 'toggleWideFov'
  | 'toggleMinimap'
  | 'toggleHeadlights'
  | 'toggleRetro'
  | 'toggleFog'
  | 'nextMission'
  | 'cycleRadio'
  | 'toggleRearViewMirror'
  | 'rewind'
  | 'nitro'
  | 'openWorldMap';

export const GAME_ACTION_LABELS: Record<GameAction, string> = {
  throttle: 'Accelerate',
  brake: 'Brake / Reverse',
  steerLeft: 'Steer Left',
  steerRight: 'Steer Right',
  handbrake: 'Handbrake / Drift',
  horn: 'Horn',
  shiftUp: 'Manual Shift Up',
  shiftDown: 'Manual Shift Down',
  toggleTransmission: 'Auto / Manual Gearbox',
  resetVehicle: 'Reset Car',
  resetProps: 'Reset City Props',
  cycleCamera: 'Cycle Camera',
  toggleWideFov: 'Toggle Wide FOV',
  toggleMinimap: 'Toggle Minimap',
  toggleHeadlights: 'Toggle Headlights',
  toggleRetro: '1999 Low-Res Mode',
  toggleFog: 'Toggle Distance Fog',
  nextMission: 'Cycle Mission',
  cycleRadio: 'Next Radio Station',
  toggleRearViewMirror: 'Toggle Rear-View Mirror',
  rewind: 'Rewind Time (Hold)',
  nitro: 'N2O Nitro Boost (Hold)',
  openWorldMap: 'World Map / Fast Travel',
};

export type KeyBindingMap = Record<GameAction, string[]>;

export const DEFAULT_KEY_BINDINGS: KeyBindingMap = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  steerLeft: ['KeyA', 'ArrowLeft'],
  steerRight: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  horn: ['KeyB'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
  toggleTransmission: ['KeyG'],
  resetVehicle: ['KeyR'],
  resetProps: ['KeyT'],
  cycleCamera: ['KeyC'],
  toggleWideFov: ['KeyZ'],
  toggleMinimap: ['Tab'],
  toggleHeadlights: ['KeyH'],
  toggleRetro: ['KeyV'],
  toggleFog: ['KeyF'],
  nextMission: ['KeyM'],
  cycleRadio: ['KeyN'],
  toggleRearViewMirror: ['KeyU'],
  rewind: ['KeyX'],
  nitro: ['ShiftLeft', 'ShiftRight'],
  openWorldMap: ['KeyY'],
};

export interface DriveInputs {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // -1 (right) .. +1 (left)
  handbrake: boolean;
  nitro?: boolean;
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
