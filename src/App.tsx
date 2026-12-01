import { useCallback, useEffect, useRef, useState } from 'react';
import { RunRecordDTO } from '@metro/shared';
import { StorageDriverType, StorageHealthMetrics } from '@metro/storage';
import {
  Camera,
  Car,
  CloudRain,
  Database,
  Flag,
  Keyboard,
  Lock,
  Navigation,
  Network,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react';
import { ControlsMapperModal } from './components/ControlsMapperModal';
import { Minimap2D } from './components/Minimap2D';
import { TouchControls } from './components/TouchControls';
import { WeatherMode } from './engine/particles';
import { TimeOfDay } from './engine/renderer';
import { CityMapLayout } from './game/cityBuilder';
import { GameWorld, TelemetrySnapshot } from './game/gameWorld';
import { BACKEND_ENABLED } from './config/runtime';
import { CITY_MISSIONS, DifficultyTier } from './game/missions';
import { VEHICLE_ROSTER } from './game/vehicles';
import { NetworkStatusSnapshot } from './network/RealtimeClient';

const INITIAL_TELEMETRY: TelemetrySnapshot = {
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
    status: 'active',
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

const INITIAL_NETWORK: NetworkStatusSnapshot = {
  wsState: 'disconnected',
  wsRttMs: 0,
  roomId: 'midtown-open',
  localPeerId: null,
  callsign: 'Kestrel-01',
  peers: [],
};

const INITIAL_STORAGE: StorageHealthMetrics = {
  driver: 'indexeddb',
  label: 'Browser IndexedDB',
  state: 'disconnected',
  latencyMs: 0,
  recordCounts: { profiles: 0, runs: 0, peers: 0, replays: 0 },
  lastOperationAt: null,
  errorMessage: null,
};

type DrawerTab = 'garage' | 'missions' | 'world' | 'network';

function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(pointer: coarse)').matches ||
    'ontouchstart' in window ||
    window.innerWidth < 768
  );
}

function formatOrdinal(n: number): string {
  if (n === 1) return '1st';
  if (n === 2) return '2nd';
  if (n === 3) return '3rd';
  return `${n}th`;
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const worldRef = useRef<GameWorld | null>(null);

  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [mapLayout, setMapLayout] = useState<CityMapLayout | null>(null);
  const [network, setNetwork] = useState<NetworkStatusSnapshot>(INITIAL_NETWORK);
  const [storage, setStorage] = useState<StorageHealthMetrics>(INITIAL_STORAGE);
  const [runs, setRuns] = useState<RunRecordDTO[]>([]);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [contextLost, setContextLost] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('garage');
  const [controlsOpen, setControlsOpen] = useState(false);
  const [touchEnabled, setTouchEnabled] = useState<boolean>(() => detectTouchDevice());
  const [minimapVisible, setMinimapVisible] = useState(true);

  const [roomInput, setRoomInput] = useState('midtown-open');
  const [callsignInput, setCallsignInput] = useState('Kestrel-01');
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);

  const refreshRuns = useCallback(async (world: GameWorld) => {
    try {
      const top = await world.storage.listTopRuns(10);
      setRuns(top);
    } catch {
      setRuns([]);
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleContextRestored = () => {
      setContextLost(false);
    };

    canvas.addEventListener('webglcontextlost', handleContextLost);
    canvas.addEventListener('webglcontextrestored', handleContextRestored);

    let world: GameWorld;
    try {
      world = new GameWorld(canvas, (snap) => setTelemetry(snap));
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'Unable to initialize WebGL2 context.');
      return () => {
        canvas.removeEventListener('webglcontextlost', handleContextLost);
        canvas.removeEventListener('webglcontextrestored', handleContextRestored);
      };
    }

    worldRef.current = world;
    world.onToggleMinimapRequest = () => setMinimapVisible((v) => !v);
    setMapLayout(world.getMapLayout());

    const unsubNet = world.realtime.subscribe((netSnap) => setNetwork(netSnap));
    const unsubStorage = world.storage.subscribe((stSnap) => {
      setStorage(stSnap);
      if (stSnap.state === 'connected') {
        void refreshRuns(world);
      }
    });

    world.start();
    const onResize = () => world.handleResize();
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      unsubNet();
      unsubStorage();
      world.stop();
      worldRef.current = null;
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored);
    };
  }, [refreshRuns]);

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const world = worldRef.current;
    if (!world) return;
    const cleanRoom = roomInput.trim() || 'midtown-open';
    const cleanCallsign = callsignInput.trim() || 'Kestrel-01';
    world.realtime.joinRoom(cleanRoom, cleanCallsign, [0.92, 0.22, 0.14]);
  };

  const handleSwitchDriver = async (driver: StorageDriverType) => {
    const world = worldRef.current;
    if (!world) return;
    setStorageBusy(true);
    setStorageNotice(null);
    try {
      await world.switchStorageDriver(driver);
      await refreshRuns(world);
      setStorageNotice(`Connected to ${driver}`);
    } catch (err) {
      setStorageNotice(err instanceof Error ? err.message : 'Adapter switch failed');
    } finally {
      setStorageBusy(false);
    }
  };

  const handleSaveRun = async () => {
    const world = worldRef.current;
    if (!world) return;
    setStorageBusy(true);
    setStorageNotice(null);
    try {
      await world.saveCurrentRun(callsignInput.trim() || 'Kestrel-01');
      await refreshRuns(world);
      setStorageNotice('Run saved to active database');
    } catch (err) {
      setStorageNotice(err instanceof Error ? err.message : 'Failed to save run');
    } finally {
      setStorageBusy(false);
    }
  };

  const handleClearRuns = async () => {
    const world = worldRef.current;
    if (!world) return;
    setStorageBusy(true);
    try {
      await world.storage.clearStore('runs');
      await refreshRuns(world);
      setStorageNotice('Cleared saved run history');
    } finally {
      setStorageBusy(false);
    }
  };

  const rpmSegments = 16;
  const litSegments = Math.round(telemetry.rpmNorm * rpmSegments);
  const { mission } = telemetry;

  const healthColor =
    telemetry.health > 60 ? 'bg-emerald-400' : telemetry.health > 30 ? 'bg-amber-400' : 'bg-red-500';

  return (
    <div className="relative w-screen h-[100dvh] overflow-hidden bg-slate-950 select-none touch-none">
      {/* Full-Viewport WebGL2 Midtown City Canvas */}
      <canvas
        ref={canvasRef}
        className={`w-full h-full block touch-none ${telemetry.retroMode ? 'pixelated-canvas' : ''}`}
      />

      {/* WebGL2 Fallback / Context Loss Overlay */}
      {(webglError || contextLost) && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-slate-950/95 p-6">
          <div className="max-w-md border border-slate-800 bg-slate-900 p-6 text-slate-100">
            <h1 className="font-display text-2xl font-bold text-amber-400">
              {contextLost ? 'WebGL2 Context Paused' : 'WebGL2 Unavailable'}
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              {webglError ?? 'Graphics hardware context was interrupted. Waiting for restoration.'}
            </p>
          </div>
        </div>
      )}

      {/* Semantic HUD Overlay */}
      <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-2.5 sm:p-4 md:p-5">
        {/* Top Row: Compact Header + Action Toolbar */}
        <div className="flex flex-col gap-2">
          <header className="flex items-center justify-between gap-2">
            <div className="pointer-events-auto flex items-center gap-3 bg-slate-950/80 backdrop-blur-sm border border-white/10 px-3 py-1.5 sm:px-4 sm:py-2">
              <span className="font-display text-sm sm:text-lg font-bold tracking-wide text-amber-400 whitespace-nowrap shrink-0">
                Metro Rush 99
              </span>
              <span className="hidden lg:inline text-xs text-slate-300 whitespace-nowrap font-mono-tabular">
                {telemetry.vehicleName} ({telemetry.drivetrain}) · {telemetry.fps} FPS · Drawbridge{' '}
                {telemetry.drawbridgeOpenRatio > 0.15 ? 'LIFTED' : 'FLAT'}
              </span>
            </div>

            <div className="pointer-events-auto flex items-center gap-1 sm:gap-1.5 bg-slate-950/80 backdrop-blur-sm border border-white/10 p-1">
              <button
                type="button"
                onClick={() => worldRef.current?.cycleCamera()}
                className="flex items-center gap-1 px-2 py-1.5 sm:px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Cycle Camera (C)"
              >
                <Camera className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">{telemetry.cameraMode}</span>
              </button>

              <button
                type="button"
                onClick={() => worldRef.current?.resetVehicle()}
                className="flex items-center gap-1 px-2 py-1.5 sm:px-2.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Reset / Repair Car (R)"
              >
                <RotateCcw className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden md:inline">Reset</span>
              </button>

              <button
                type="button"
                onClick={() => worldRef.current?.toggleMuteAudio()}
                className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title={telemetry.audioMuted ? 'Unmute Audio' : 'Mute Audio'}
              >
                {telemetry.audioMuted ? (
                  <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-amber-400" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setTouchEnabled((v) => !v)}
                className={`flex items-center gap-1 px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  touchEnabled ? 'bg-amber-500/20 text-amber-300' : 'text-slate-300 hover:bg-white/10'
                }`}
                title="Toggle Touch Controls"
              >
                <Smartphone className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => setControlsOpen(true)}
                className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Key Bindings & Input Plugins"
              >
                <Keyboard className="w-3.5 h-3.5 text-amber-400" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setDrawerTab('garage');
                  setDrawerOpen((v) => !v);
                }}
                className={`flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  drawerOpen ? 'bg-amber-500 text-slate-950 font-semibold' : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Garage &amp; Race</span>
              </button>
            </div>
          </header>

          {/* Top Second Strip: Minimap (Top-Left) + Active Mission Objective Banner + Mobile Speed */}
          <div className="flex items-start justify-between gap-2">
            {/* Top-Left: 2D Flat City Minimap */}
            <div className="pointer-events-auto flex flex-col items-start gap-1">
              {minimapVisible ? (
                <div className="relative group">
                  <Minimap2D
                    layout={mapLayout}
                    playerX={telemetry.playerX}
                    playerZ={telemetry.playerZ}
                    playerHeadingRad={telemetry.playerHeadingRad}
                    drawbridgeOpenRatio={telemetry.drawbridgeOpenRatio}
                    mission={mission}
                    remotePeers={telemetry.remotePeers}
                    aiMarkers={telemetry.aiMarkers}
                  />
                  <button
                    type="button"
                    onClick={() => setMinimapVisible(false)}
                    className="absolute top-1.5 right-1.5 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 bg-slate-950/80 p-0.5 text-slate-300 hover:text-white cursor-pointer"
                    aria-label="Minimize map"
                    title="Toggle Minimap (Tab)"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setMinimapVisible(true)}
                  className="bg-slate-950/80 border border-white/15 px-2.5 py-1 text-xs text-amber-400 font-medium cursor-pointer"
                >
                  Show Map (Tab)
                </button>
              )}

              {telemetry.policeChasing && (
                <div className="bg-red-950/90 border border-red-400/60 px-2.5 py-1 text-[11px] font-bold tracking-wide text-red-200">
                  POLICE PURSUIT
                </div>
              )}
            </div>

            {/* Center: Active Mission Objective, Race Standing & Directional Bearing */}
            <div className="pointer-events-auto flex-1 max-w-sm bg-slate-950/80 backdrop-blur-sm border border-white/10 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Flag className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="font-display text-xs sm:text-sm font-bold text-white truncate">
                    {mission.title}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0 font-mono-tabular text-xs sm:text-sm font-bold">
                  {mission.totalRacers > 1 && (
                    <span className="text-cyan-300">
                      {formatOrdinal(mission.racePosition)}/{mission.totalRacers}
                    </span>
                  )}
                  {mission.totalLaps > 1 && (
                    <span className="text-slate-300">
                      L{mission.lap}/{mission.totalLaps}
                    </span>
                  )}
                  {mission.kind !== 'cruise' && (
                    <span
                      className={
                        mission.timeRemainingSec < 10 && mission.status === 'active'
                          ? 'text-red-400'
                          : 'text-amber-400'
                      }
                    >
                      {mission.timeRemainingSec.toFixed(1)}s
                    </span>
                  )}
                </div>
              </div>

              {mission.status === 'active' ? (
                <div className="mt-1 flex items-center justify-between gap-2 text-xs text-slate-300 font-mono-tabular">
                  {mission.kind === 'cruise' ? (
                    <span className="text-slate-400">
                      Free Roam · {telemetry.timeOfDay} · {telemetry.weather}
                    </span>
                  ) : mission.kind === 'rampage' ? (
                    <span>
                      Smashed: {mission.smashProgress} / {mission.smashGoal} props
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 truncate">
                      <Navigation
                        className="w-3.5 h-3.5 text-amber-400 shrink-0"
                        style={{ transform: `rotate(${mission.bearingRad}rad)` }}
                      />
                      <span className="truncate">
                        CP {mission.checkpointIndex + 1}/{mission.totalCheckpoints}: {mission.targetLabel} (
                        {mission.distanceMeters}m)
                      </span>
                    </span>
                  )}

                  <button
                    type="button"
                    onClick={() => worldRef.current?.cycleMission()}
                    className="text-[11px] text-amber-400 hover:underline shrink-0 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              ) : (
                <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                  <span
                    className={`font-semibold ${
                      mission.status === 'completed' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {mission.status === 'completed'
                      ? mission.totalRacers > 1
                        ? `Finished ${formatOrdinal(mission.racePosition)} in ${mission.elapsedSec.toFixed(1)}s`
                        : `Completed in ${mission.elapsedSec.toFixed(1)}s`
                      : 'Time Expired'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => worldRef.current?.restartMission()}
                      className="px-2 py-0.5 bg-amber-500 text-slate-950 font-semibold cursor-pointer"
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => worldRef.current?.cycleMission()}
                      className="px-2 py-0.5 bg-slate-800 text-white cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Compact Speedometer + Health on Small Screens */}
            {touchEnabled && (
              <div className="sm:hidden bg-slate-950/80 backdrop-blur-sm border border-white/10 px-2.5 py-1.5 text-right shrink-0 min-w-[78px]">
                <div className="font-display font-mono-tabular text-xl font-bold leading-none text-white">
                  {telemetry.speedKmh}
                </div>
                <div className="text-[10px] font-mono-tabular text-amber-400">
                  KM/H · {telemetry.gear}
                </div>
                <div className="mt-1 h-1 w-full bg-slate-800">
                  <div className={`h-full ${healthColor}`} style={{ width: `${telemetry.health}%` }} />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Engine Disabled Towing Notice */}
        {telemetry.disabledTimer > 0 && (
          <div className="self-center bg-red-950/90 border border-red-400 px-4 py-2 text-xs font-mono-tabular font-bold text-red-100">
            VEHICLE DISABLED — ROADSIDE REPAIR ({telemetry.disabledTimer.toFixed(1)}s)
          </div>
        )}

        {/* Bottom HUD Row */}
        <div
          className={`flex items-end justify-between gap-4 ${
            touchEnabled ? 'hidden sm:flex sm:mb-24' : 'flex'
          }`}
        >
          {/* Bottom-Left: Controls & Live Network/DB Summary */}
          <div className="pointer-events-auto hidden md:block bg-slate-950/75 backdrop-blur-sm border border-white/10 px-4 py-3 max-w-md">
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="font-semibold text-amber-400">Drive:</span> WASD
              <span className="mx-1.5 text-slate-600">/</span>
              <span className="font-semibold text-amber-400">Drift:</span> Space
              <span className="mx-1.5 text-slate-600">/</span>
              <span className="font-semibold text-amber-400">Shift:</span> Q/E ({telemetry.transmissionMode})
              <span className="mx-1.5 text-slate-600">/</span>
              <span className="font-semibold text-amber-400">Map:</span> Tab
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 font-mono-tabular">
              <span>
                WS: {network.wsState}
                {network.wsState === 'connected' && network.wsRttMs > 0 ? ` (${network.wsRttMs}ms)` : ''}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Room: {network.roomId} ({network.peers.length + 1} online)
              </span>
              <span aria-hidden="true">·</span>
              <span>DB: {storage.label}</span>
            </div>
          </div>

          {/* Bottom-Right: Retro 1999 Speedometer, Tachometer & Damage Gauge */}
          <div className="ml-auto bg-slate-950/80 backdrop-blur-sm border border-white/10 px-4 py-3 sm:px-5 sm:py-4 min-w-[235px] sm:min-w-[275px]">
            <div className="flex items-baseline justify-between gap-4">
              <div>
                <div className="font-display font-mono-tabular text-4xl sm:text-5xl font-bold leading-none text-white tracking-tight">
                  {telemetry.speedKmh}
                </div>
                <div className="mt-1 flex items-center gap-2 text-xs text-slate-400 font-mono-tabular">
                  <span>KM/H</span>
                  <span aria-hidden="true">/</span>
                  <span>{telemetry.speedMph} MPH</span>
                </div>
              </div>

              <div className="text-right">
                <div className="text-xs text-slate-400 font-mono-tabular">
                  {telemetry.transmissionMode === 'manual' ? 'Manual' : 'Auto'}
                </div>
                <div className="font-display font-mono-tabular text-2xl sm:text-3xl font-bold leading-none text-amber-400">
                  {telemetry.gear}
                </div>
              </div>
            </div>

            {/* Segmented RPM Bar */}
            <div className="mt-2.5 grid grid-cols-16 gap-1" aria-label="Engine RPM">
              {Array.from({ length: rpmSegments }).map((_, idx) => {
                const active = idx < litSegments;
                const colorClass =
                  idx >= 13 ? 'bg-red-500' : idx >= 10 ? 'bg-amber-400' : 'bg-emerald-400';
                return (
                  <div
                    key={idx}
                    className={`h-2 transition-colors ${active ? colorClass : 'bg-slate-800'}`}
                  />
                );
              })}
            </div>

            {/* Damage / Integrity Bar */}
            <div className="mt-2.5 flex items-center gap-2 text-[11px] font-mono-tabular">
              <span className="text-slate-400 w-12 shrink-0">DMG</span>
              <div className="flex-1 h-1.5 bg-slate-800">
                <div
                  className={`h-full transition-all ${healthColor}`}
                  style={{ width: `${telemetry.health}%` }}
                />
              </div>
              <span className="text-slate-200 w-9 text-right">{telemetry.health}%</span>
            </div>

            <div className="mt-2 flex items-center justify-between text-xs font-mono-tabular">
              <span className="text-slate-300">
                Props: {telemetry.propsSmashed}/{telemetry.totalProps}
              </span>
              <span
                className={`font-semibold ${
                  telemetry.airborne
                    ? 'text-cyan-400'
                    : telemetry.isDrifting
                      ? 'text-amber-400'
                      : telemetry.surface === 'water'
                        ? 'text-sky-400'
                        : telemetry.surface === 'grass'
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                }`}
              >
                {telemetry.airborne
                  ? 'AIRBORNE'
                  : telemetry.isDrifting
                    ? 'DRIFTING'
                    : telemetry.surface !== 'asphalt'
                      ? telemetry.surface.toUpperCase()
                      : `MAX ${telemetry.topSpeedKmh}`}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Responsive Touch Controls Overlay */}
      {touchEnabled && !drawerOpen && !controlsOpen && (
        <TouchControls
          touchAdapter={worldRef.current?.input.touch ?? null}
          transmissionMode={telemetry.transmissionMode}
        />
      )}

      {/* Garage, Missions, Atmosphere & Network/DB Drawer */}
      {drawerOpen && (
        <aside className="absolute top-14 right-2.5 sm:right-5 bottom-4 z-30 w-[370px] max-w-[calc(100vw-1.25rem)] bg-slate-950/95 backdrop-blur-md border border-white/15 text-slate-100 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
            <h2 className="font-display text-base font-bold text-white">
              Midtown Control Panel
            </h2>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="p-1 text-slate-400 hover:text-white cursor-pointer"
              aria-label="Close panel"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="grid grid-cols-4 border-b border-white/10 text-xs font-medium">
            {(
              [
                { id: 'garage', label: 'Garage', Icon: Car },
                { id: 'missions', label: 'Races', Icon: Flag },
                { id: 'world', label: 'World', Icon: CloudRain },
                { id: 'network', label: 'Net/DB', Icon: Database },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setDrawerTab(id)}
                className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition-colors cursor-pointer ${
                  drawerTab === id
                    ? 'border-amber-400 text-amber-400 bg-slate-900/70'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-5">
            {/* TAB 1: GARAGE & VEHICLE ROSTER */}
            {drawerTab === 'garage' && (
              <section className="space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-400 font-mono-tabular">
                    Race/Blitz Wins: {telemetry.missionWins}
                  </span>
                  <button
                    type="button"
                    onClick={() => worldRef.current?.toggleUnlockAllGarage()}
                    className={`flex items-center gap-1 px-2 py-1 border text-[11px] cursor-pointer ${
                      telemetry.unlockAll
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                        : 'bg-slate-900 border-slate-700 text-slate-300'
                    }`}
                  >
                    {telemetry.unlockAll ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                    <span>{telemetry.unlockAll ? 'All Unlocked' : 'Unlock All'}</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {VEHICLE_ROSTER.map((spec) => {
                    const unlocked = telemetry.unlockAll || telemetry.missionWins >= spec.unlockWinsRequired;
                    const active = telemetry.vehicleId === spec.id;
                    return (
                      <button
                        key={spec.id}
                        type="button"
                        disabled={!unlocked}
                        onClick={() => worldRef.current?.selectVehicle(spec.id)}
                        className={`w-full text-left p-2.5 border transition-colors ${
                          active
                            ? 'bg-amber-500/15 border-amber-400 text-white cursor-pointer'
                            : unlocked
                              ? 'bg-slate-900/70 border-white/10 text-slate-200 hover:border-white/30 cursor-pointer'
                              : 'bg-slate-950 border-slate-800 text-slate-500 cursor-not-allowed'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-semibold">
                          <span className="flex items-center gap-2">
                            <span
                              className="inline-block w-2.5 h-2.5"
                              style={{ backgroundColor: spec.accentColor }}
                            />
                            <span>{spec.name}</span>
                          </span>
                          <span className="font-mono-tabular text-[11px]">
                            {unlocked
                              ? `${spec.drivetrain} · ${Math.round(spec.mass)} kg · ${Math.round(spec.topSpeedMs * 3.6)} km/h`
                              : `Win ${spec.unlockWinsRequired} race${spec.unlockWinsRequired > 1 ? 's' : ''}`}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-400 leading-snug">{spec.tagline}</p>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* TAB 2: MISSIONS & DIFFICULTY */}
            {drawerTab === 'missions' && (
              <section className="space-y-4">
                <div>
                  <div className="text-xs font-semibold text-amber-400 mb-1.5">Difficulty Tier</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['amateur', 'professional'] as DifficultyTier[]).map((tier) => (
                      <button
                        key={tier}
                        type="button"
                        onClick={() => worldRef.current?.setDifficulty(tier)}
                        className={`py-1.5 px-2 text-xs font-medium border capitalize cursor-pointer ${
                          telemetry.difficulty === tier
                            ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold'
                            : 'bg-slate-900 border-slate-700 text-slate-300'
                        }`}
                      >
                        {tier}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-amber-400">Events &amp; Modes</div>
                  {CITY_MISSIONS.map((m) => {
                    const active = m.id === mission.missionId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          worldRef.current?.startMission(m.id);
                          setDrawerOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 border transition-colors cursor-pointer ${
                          active
                            ? 'bg-amber-500/15 border-amber-400 text-white'
                            : 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/30'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-semibold">
                          <span>{m.title}</span>
                          <span className="font-mono-tabular text-amber-400">
                            {m.laps ? `${m.laps} Laps` : m.timeLimitSec > 0 ? `${m.timeLimitSec}s` : 'Free'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-400 leading-snug">{m.subtitle}</p>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* TAB 3: TIME OF DAY, WEATHER, TRAFFIC & VISUALS */}
            {drawerTab === 'world' && (
              <section className="space-y-4">
                <div>
                  <div className="text-xs font-semibold text-amber-400 mb-1.5">Time of Day</div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['morning', 'noon', 'evening', 'night'] as TimeOfDay[]).map((tod) => (
                      <button
                        key={tod}
                        type="button"
                        onClick={() => worldRef.current?.setTimeOfDay(tod)}
                        className={`py-1.5 text-xs capitalize border cursor-pointer ${
                          telemetry.timeOfDay === tod
                            ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold'
                            : 'bg-slate-900 border-slate-700 text-slate-300'
                        }`}
                      >
                        {tod}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-semibold text-amber-400 mb-1.5">Weather &amp; Surface Grip</div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['clear', 'cloudy', 'rain', 'snow'] as WeatherMode[]).map((w) => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => worldRef.current?.setWeather(w)}
                        className={`py-1.5 text-xs capitalize border cursor-pointer ${
                          telemetry.weather === w
                            ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold'
                            : 'bg-slate-900 border-slate-700 text-slate-300'
                        }`}
                      >
                        {w}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3 border-t border-white/10 pt-3">
                  <label className="block text-xs text-slate-300">
                    <div className="flex justify-between font-mono-tabular mb-1">
                      <span>Traffic Density</span>
                      <span>{Math.round(telemetry.trafficDensity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(telemetry.trafficDensity * 100)}
                      onChange={(e) => worldRef.current?.setTrafficDensity(Number(e.target.value) / 100)}
                      className="w-full accent-amber-400"
                    />
                  </label>

                  <label className="block text-xs text-slate-300">
                    <div className="flex justify-between font-mono-tabular mb-1">
                      <span>Police Patrol Density</span>
                      <span>{Math.round(telemetry.policeDensity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(telemetry.policeDensity * 100)}
                      onChange={(e) => worldRef.current?.setPoliceDensity(Number(e.target.value) / 100)}
                      className="w-full accent-amber-400"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2 border-t border-white/10 pt-3 text-xs">
                  <button
                    type="button"
                    onClick={() => worldRef.current?.toggleTransmission()}
                    className="py-2 px-2.5 bg-slate-900 border border-slate-700 hover:border-amber-400 text-slate-200 cursor-pointer"
                  >
                    Gearbox: {telemetry.transmissionMode === 'manual' ? 'Manual (Q/E)' : 'Auto'}
                  </button>
                  <button
                    type="button"
                    onClick={() => worldRef.current?.toggleWideFov()}
                    className={`py-2 px-2.5 border cursor-pointer ${
                      telemetry.wideFov
                        ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                        : 'bg-slate-900 border-slate-700 text-slate-200'
                    }`}
                  >
                    Wide FOV (Z): {telemetry.wideFov ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={() => worldRef.current?.toggleRetroMode()}
                    className={`py-2 px-2.5 border cursor-pointer ${
                      telemetry.retroMode
                        ? 'bg-amber-500/20 border-amber-400 text-amber-300'
                        : 'bg-slate-900 border-slate-700 text-slate-200'
                    }`}
                  >
                    1999 Low-Res: {telemetry.retroMode ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={() => worldRef.current?.cycleHeadlights()}
                    className="py-2 px-2.5 bg-slate-900 border border-slate-700 hover:border-amber-400 text-slate-200 cursor-pointer"
                  >
                    Lights (H): {telemetry.headlightsMode.toUpperCase()}
                  </button>
                </div>
              </section>
            )}

            {/* TAB 4: MULTIPLAYER WEBRTC & STORAGE CONTROLLER */}
            {drawerTab === 'network' && (
              <div className="space-y-5">
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
                      <Network className="w-4 h-4" />
                      <span>WebSocket &amp; WebRTC Mesh</span>
                    </h3>
                    <span className="text-xs font-mono-tabular text-slate-400">{network.wsState}</span>
                  </div>

                  <form onSubmit={handleJoinRoom} className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <label className="block text-xs text-slate-400">
                        Callsign
                        <input
                          type="text"
                          value={callsignInput}
                          onChange={(e) => setCallsignInput(e.target.value)}
                          maxLength={20}
                          className="mt-1 w-full bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                      </label>
                      <label className="block text-xs text-slate-400">
                        Room ID
                        <input
                          type="text"
                          value={roomInput}
                          onChange={(e) => setRoomInput(e.target.value)}
                          maxLength={32}
                          className="mt-1 w-full bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-white focus:border-amber-400 focus:outline-none"
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      className="w-full py-2 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Join / Sync Room
                    </button>
                  </form>

                  <div className="border-t border-white/10 pt-2 space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-slate-300 font-mono-tabular">
                      <span>{network.callsign} (You)</span>
                      <span className="text-slate-400">{network.localPeerId ?? 'connecting'}</span>
                    </div>
                    {network.peers.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Open a second tab to see live WebRTC P2P multiplayer cars in Midtown.
                      </p>
                    ) : (
                      network.peers.map((peer) => (
                        <div
                          key={peer.peerId}
                          className="flex items-center justify-between text-xs bg-slate-900/80 border border-white/5 px-2.5 py-1.5 font-mono-tabular"
                        >
                          <span className="text-slate-200 truncate max-w-[140px]">{peer.name}</span>
                          <span className="flex items-center gap-2 text-slate-400">
                            <Wifi className="w-3 h-3 text-amber-400" />
                            <span>
                              {peer.activeTransport === 'webrtc' ? 'WebRTC' : 'WS'} ·{' '}
                              {peer.lastSnapshot?.speedKmh ?? 0} km/h
                            </span>
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </section>

                <section className="space-y-3 border-t border-white/10 pt-4">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-400">
                      <Database className="w-4 h-4" />
                      <span>StorageController</span>
                    </h3>
                    <span className="text-xs font-mono-tabular text-slate-400">{storage.latencyMs} ms</span>
                  </div>

                  <div className={`grid ${BACKEND_ENABLED ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5`}>
                    {(
                      [
                        { id: 'indexeddb', label: 'IndexedDB' },
                        { id: 'remote-http', label: 'SQLite API' },
                        { id: 'memory', label: 'Memory' },
                      ] as const
                    )
                      .filter((item) => BACKEND_ENABLED || item.id !== 'remote-http')
                      .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={storageBusy}
                        onClick={() => void handleSwitchDriver(item.id)}
                        className={`py-1.5 px-2 text-xs font-medium border transition-colors cursor-pointer ${
                          storage.driver === item.id
                            ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold'
                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  <div className="text-xs text-slate-400 font-mono-tabular flex items-center justify-between">
                    <span>State: {storage.state}</span>
                    <span>
                      Runs: {storage.recordCounts.runs} · Profiles: {storage.recordCounts.profiles}
                    </span>
                  </div>

                  {storageNotice && (
                    <div className="text-xs text-amber-300 bg-slate-900 border border-amber-500/30 px-2.5 py-1.5">
                      {storageNotice}
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={storageBusy}
                      onClick={() => void handleSaveRun()}
                      className="flex-1 py-2 px-3 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-medium text-white transition-colors cursor-pointer"
                    >
                      Save Run Snapshot
                    </button>
                    <button
                      type="button"
                      disabled={storageBusy}
                      onClick={() => void handleClearRuns()}
                      className="p-2 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-red-400 transition-colors cursor-pointer"
                      title="Clear Saved Runs"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-300">Saved Run Records</div>
                    {runs.length === 0 ? (
                      <p className="text-xs text-slate-500">No runs saved yet in {storage.label}.</p>
                    ) : (
                      runs.map((run) => (
                        <div
                          key={run.id}
                          className="flex items-center justify-between text-xs bg-slate-900/80 border border-white/5 px-2.5 py-1.5 font-mono-tabular"
                        >
                          <span className="text-slate-200 truncate max-w-[135px]">{run.playerName}</span>
                          <span className="text-slate-400">
                            {run.propsSmashed}p · {run.topSpeedKmh} km/h
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Mappable Controls & Input Plugins Modal */}
      <ControlsMapperModal
        open={controlsOpen}
        onClose={() => setControlsOpen(false)}
        controller={worldRef.current?.input ?? null}
        touchEnabled={touchEnabled}
        onToggleTouch={() => setTouchEnabled((v) => !v)}
      />
    </div>
  );
}
