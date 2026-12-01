import { StorageHealthMetrics } from '@metro/storage';
import { TelemetrySnapshot } from '../game/gameWorld';
import { CITY_MISSIONS } from '../game/missions';
import { NetworkStatusSnapshot } from '../network/RealtimeClient';

/** What the HUD shows before the first event of each kind arrives. */
export const INITIAL_TELEMETRY: TelemetrySnapshot = {
  speedKmh: 0,
  speedMph: 0,
  rpmNorm: 0.14,
  gear: 'N',
  transmissionMode: 'auto',
  health: 100,
  disabledTimer: 0,
  surface: 'asphalt',
  vehicleId: 'kestrel_gt',
  vehicleName: 'Kestrel GT',
  drivetrain: 'RWD',
  isDrifting: false,
  airborne: false,
  propsSmashed: 0,
  totalProps: 0,
  topSpeedKmh: 0,
  cameraMode: 'chase',
  wideFov: false,
  retroMode: false,
  fogEnabled: true,
  headlightsMode: 'auto',
  timeOfDay: 'noon',
  weather: 'clear',
  difficulty: 'amateur',
  trafficDensity: 0.75,
  policeDensity: 0.75,
  policeChasing: false,
  audioMuted: false,
  missionWins: 0,
  unlockAll: false,
  fps: 60,
  drawCalls: 0,
  ecsEntityCount: 0,
  drawbridgeOpenRatio: 0,
  playerX: -30,
  playerZ: 60,
  playerHeadingRad: -Math.PI * 0.5,
  remotePeers: [],
  aiMarkers: [],
  mission: {
    missionId: CITY_MISSIONS[0].id,
    title: CITY_MISSIONS[0].title,
    kind: CITY_MISSIONS[0].kind,
    status: 'idle',
    checkpointIndex: 0,
    totalCheckpoints: CITY_MISSIONS[0].checkpoints.length,
    lap: 1,
    totalLaps: 1,
    racePosition: 1,
    totalRacers: 1,
    timeRemainingSec: CITY_MISSIONS[0].timeLimitSec,
    elapsedSec: 0,
    targetPosition: CITY_MISSIONS[0].checkpoints[0]
      ? { x: CITY_MISSIONS[0].checkpoints[0].x, y: 0, z: CITY_MISSIONS[0].checkpoints[0].z }
      : null,
    targetRadius: CITY_MISSIONS[0].checkpoints[0]?.radius ?? 0,
    targetLabel: CITY_MISSIONS[0].checkpoints[0]?.label ?? '',
    distanceMeters: 0,
    bearingRad: 0,
    smashGoal: 0,
    smashProgress: 0,
  },
};

export const INITIAL_NETWORK: NetworkStatusSnapshot = {
  wsState: 'disconnected',
  wsRttMs: 0,
  roomId: 'midtown-open',
  localPeerId: null,
  callsign: 'Kestrel-01',
  peers: [],
};

export const INITIAL_STORAGE: StorageHealthMetrics = {
  driver: 'indexeddb',
  label: 'Browser IndexedDB',
  state: 'disconnected',
  latencyMs: 0,
  recordCounts: { profiles: 0, runs: 0, peers: 0, replays: 0 },
  lastOperationAt: null,
  errorMessage: null,
};
