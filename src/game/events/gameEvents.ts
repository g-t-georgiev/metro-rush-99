import type { FrameCost } from '../frameMeter';
import type { OutboxReport } from '../services/RunOutbox';
import type { StorageHealthMetrics } from '@metro/storage';
import type { NetworkStatusSnapshot } from '../../network/RealtimeClient';
import type { CityMapLayout } from '@metro/sim/game/cityBake';
import type { CitySelection } from '../services/CityPreference';
import type { TelemetrySnapshot } from '../gameWorld';
import type { RadioKind } from '@metro/content';
import type { CourseNews, MissionKind } from '@metro/sim/game/missions';
import type { SmallGoalHud } from '@metro/sim/game/mission/smallGoals';
import { GameEventBus } from './GameEventBus';

export type HostStatus = 'detached' | 'loading' | 'running' | 'context-lost' | 'error';

export interface HostState {
  status: HostStatus;
  paused: boolean;
  errorMessage: string | null;
}

/**
 * Every event the game publishes to the outside world. "State" events (the
 * ones in `GameStateEventKey`) are also cached by `GameHost` so late
 * subscribers can read the latest value.
 */
export interface GameEventMap {
  /** Host lifecycle: loading, running, paused, WebGL context lost, init error. */
  HOST_STATE: HostState;
  /** While a world is built (`loading`): the part it is on and the share done (0..1). */
  BUILD_PROGRESS: { city: CitySelection; part: string; progress: number };
  /** A (re)built world is up; carries the static minimap layout. */
  WORLD_READY: { mapLayout: CityMapLayout; city: CitySelection };
  /** HUD snapshot, published at a fixed rate (GameWorld.TELEMETRY_HZ), not every frame. */
  TELEMETRY: TelemetrySnapshot;
  /** What the last frames cost, twice a second while the read-out is on. */
  FRAME_COST: FrameCost;
  NETWORK_STATUS: NetworkStatusSnapshot;
  STORAGE_STATUS: StorageHealthMetrics;
  /** The minimap key was pressed in game. */
  MINIMAP_TOGGLE_REQUESTED: undefined;
  /** The world map / fast travel key was pressed in game. */
  WORLD_MAP_REQUESTED: undefined;
  CHECKPOINT_CLEARED: { missionId: string };
  /** A checkpoint gave time, a slalom gate was missed, or a pit gate repaired the car. */
  COURSE_NEWS: CourseNews;
  /** A small goal of the event was reached, or can no longer be. */
  SMALL_GOAL: SmallGoalHud;
  MISSION_COMPLETED: { missionId: string; kind: MissionKind; elapsedSec: number; wonRace: boolean };
  /** A step of a mission is done and saved; the next one runs already. */
  STEP_COMPLETED: { missionId: string; done: string; next: string };
  /** A wrecked car was repaired to half at the roadside. */
  CAR_PATCHED_UP: undefined;
  /** A police car has just seen the player and begins a chase. */
  POLICE_SPOTTED: undefined;
  /** A race with a street racer has just begun. */
  STREET_RACE_STARTED: { name: string };
  /** A line over the police radio, a call or the answer to the last one: who says it, what, and the place it names, if any. */
  POLICE_RADIO: { kind: RadioKind; part: 'call' | 'answer'; who: string; text: string; place: { x: number; z: number } | null };
  /** A class race put the player in another car (theirs was of another class). */
  CAR_SWAPPED: { vehicleId: string; carName: string; classLabel: string; missionTitle: string };
  /** Time trial runs kept while offline were sent, and this is what the server made of them. */
  RUNS_SYNCED: { reports: OutboxReport[] };
}

export type GameEventName = keyof GameEventMap;

export type GameStateEventKey = 'HOST_STATE' | 'BUILD_PROGRESS' | 'WORLD_READY' | 'TELEMETRY' | 'NETWORK_STATUS' | 'STORAGE_STATUS';

export type GameEvents = GameEventBus<GameEventMap>;
