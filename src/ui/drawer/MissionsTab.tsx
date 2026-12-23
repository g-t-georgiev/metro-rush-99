import { useMemo, useState } from 'react';
import { isRaceMission } from '@metro/shared';
import { listLevels } from '@metro/sim/game/content/levels';
import { CITY_MISSIONS, DifficultyTier, MissionDefinition, MissionKind } from '@metro/sim/game/missions';
import { CAR_CLASS_LABELS } from '@metro/sim/game/vehicles';
import { Flag, MapPin, Play } from 'lucide-react';
import { useGameEvent, useGameHost, useGameWorld } from '../../hooks';
import type { CityMapLayout } from '../../game/cityBuilder';
import { LeaderboardPanel } from './LeaderboardPanel';
import { useLevelPacksRevision } from './LevelPacksPanel';
import { useTelemetry } from '../useTelemetry';

const TIERS: DifficultyTier[] = ['amateur', 'professional'];

const MODE_FILTERS: ReadonlyArray<{ id: 'all' | MissionKind; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'blitz', label: 'Blitz' },
  { id: 'checkpoint', label: 'Checkpoint' },
  { id: 'circuit', label: 'Circuit' },
  { id: 'rampage', label: 'Rampage' },
  { id: 'delivery', label: 'Delivery' },
  { id: 'escape', label: 'Escape' },
  { id: 'stunt', label: 'Stunt' },
  { id: 'tail', label: 'Tail' },
  { id: 'cruise', label: 'Cruise' },
];

const KIND_BADGE: Record<MissionKind, string> = {
  blitz: 'border-amber-400/50 text-amber-300',
  checkpoint: 'border-cyan-400/50 text-cyan-300',
  circuit: 'border-emerald-400/50 text-emerald-300',
  rampage: 'border-rose-400/50 text-rose-300',
  delivery: 'border-orange-400/50 text-orange-300',
  escape: 'border-red-400/50 text-red-300',
  stunt: 'border-purple-400/50 text-purple-300',
  tail: 'border-sky-400/50 text-sky-300',
  cruise: 'border-slate-500/50 text-slate-300',
};

function CoursePreviewMap({ layout, mission }: { layout: CityMapLayout | undefined; mission: MissionDefinition }) {
  const half = layout?.halfExtent ?? 460;
  const viewSize = half * 2;

  const routePoints = useMemo(() => {
    const pts = [mission.spawn, ...mission.checkpoints];
    return pts.map((p) => `${p.x},${p.z}`).join(' ');
  }, [mission]);

  return (
    <div className="border border-white/15 bg-slate-950 overflow-hidden">
      <svg viewBox={`${-half} ${-half} ${viewSize} ${viewSize}`} className="w-full h-44 bg-[#0b101b]">
        {/* Areas: parks & water */}
        {layout?.areas.map((a, idx) => (
          <polygon
            key={`a-${idx}`}
            points={a.points.map(([x, z]) => `${x},${z}`).join(' ')}
            fill={a.kind === 'water' ? '#0c4a6e' : a.kind === 'park' ? '#14532d' : '#1e293b'}
            fillOpacity={0.7}
          />
        ))}
        {layout?.blocks.map((b, idx) => (
          <rect
            key={`b-${idx}`}
            x={b.x - b.w * 0.5}
            y={b.z - b.d * 0.5}
            width={b.w}
            height={b.d}
            fill={b.kind === 'water' ? '#0c4a6e' : b.kind === 'park' ? '#14532d' : '#1e293b'}
            fillOpacity={0.65}
          />
        ))}
        {/* Grid & Path Roads */}
        {layout?.avenuesX.map((ax, i) => (
          <line key={`ax-${i}`} x1={ax} y1={-half} x2={ax} y2={half} stroke="#334155" strokeWidth={half * 0.015} />
        ))}
        {layout?.streetsZ.map((sz, i) => (
          <line key={`sz-${i}`} x1={-half} y1={sz} x2={half} y2={sz} stroke="#334155" strokeWidth={half * 0.015} />
        ))}
        {layout?.pathRoads.map(([ax, az, bx, bz, w], i) => (
          <line key={`pr-${i}`} x1={ax} y1={az} x2={bx} y2={bz} stroke="#334155" strokeWidth={Math.max(w, half * 0.012)} />
        ))}
        {layout?.deckRoads.map(([ax, az, bx, bz, w], i) => (
          <line key={`dr-${i}`} x1={ax} y1={az} x2={bx} y2={bz} stroke="#475569" strokeWidth={Math.max(w, half * 0.014)} />
        ))}

        {/* Mission Course Route */}
        {mission.checkpoints.length > 0 && (
          <polyline
            points={routePoints}
            fill="none"
            stroke="#fbbf24"
            strokeWidth={half * 0.016}
            strokeDasharray={`${half * 0.03} ${half * 0.02}`}
          />
        )}

        {/* Checkpoints */}
        {mission.checkpoints.map((cp, idx) => (
          <g key={`cp-${idx}`}>
            <circle
              cx={cp.x}
              cy={cp.z}
              r={half * 0.035}
              fill={idx === mission.checkpoints.length - 1 ? '#ef4444' : '#38bdf8'}
              stroke="#020617"
              strokeWidth={half * 0.008}
            />
          </g>
        ))}

        {/* Start Marker */}
        <circle
          cx={mission.spawn.x}
          cy={mission.spawn.z}
          r={half * 0.045}
          fill="#22c55e"
          stroke="#ffffff"
          strokeWidth={half * 0.01}
        />
      </svg>

      <div className="px-3 py-2 border-t border-white/10 bg-slate-900/90 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-3 text-slate-300 font-mono-tabular">
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" /> Start
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-sky-400 inline-block" /> {mission.checkpoints.length} CPs
          </span>
          {mission.laps && <span>{mission.laps} Laps</span>}
          {mission.timeLimitSec > 0 && <span>{mission.timeLimitSec}s</span>}
        </div>
        <span className={`px-1.5 py-0.5 text-[10px] uppercase border font-semibold ${KIND_BADGE[mission.kind]}`}>
          {mission.kind}
        </span>
      </div>
    </div>
  );
}

export function MissionsTab({ onMissionStarted }: { onMissionStarted: () => void }) {
  const host = useGameHost();
  const world = useGameWorld();
  useLevelPacksRevision();
  const ready = useGameEvent('WORLD_READY');
  const city = ready?.city ?? host.getCity();
  const layout = ready?.mapLayout ?? world?.getMapLayout();

  const t = useTelemetry((s) => ({
    difficulty: s.difficulty,
    missionId: s.mission.missionId,
    stickShiftMode: s.stickShiftMode,
  }));
  const missions = world?.missions.list() ?? CITY_MISSIONS;
  const levels = listLevels();

  const [modeFilter, setModeFilter] = useState<'all' | MissionKind>('all');
  const [selectedId, setSelectedId] = useState<string>(t.missionId);

  const filtered = useMemo(
    () => (modeFilter === 'all' ? missions : missions.filter((m) => m.kind === modeFilter)),
    [missions, modeFilter],
  );

  const previewMission =
    filtered.find((m) => m.id === selectedId) ??
    missions.find((m) => m.id === selectedId) ??
    filtered[0] ??
    missions[0];

  const launch = (id: string) => {
    world?.startMission(id);
    onMissionStarted();
  };

  return (
    <section className="space-y-3">
      {/* City Switcher & Difficulty Row */}
      <div className="grid grid-cols-1 stage-sm:grid-cols-2 gap-2.5">
        <div>
          <div className="text-[11px] font-semibold text-amber-400 mb-1 flex items-center gap-1">
            <MapPin className="w-3 h-3" /> City Hub
          </div>
          <div className="flex flex-wrap gap-1">
            {levels.map((l) => (
              <button
                key={l.id}
                type="button"
                onClick={() => host.selectCity({ levelId: l.id, themeId: city.themeId })}
                className={`flex-1 py-1.5 px-2 text-[11px] border cursor-pointer truncate ${
                  city.levelId === l.id
                    ? 'bg-amber-500 border-amber-400 text-slate-950 font-bold'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                }`}
              >
                {l.name}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="text-[11px] font-semibold text-amber-400 mb-1 flex items-center gap-1">
            <Flag className="w-3 h-3" /> Difficulty Tier
          </div>
          <div className="grid grid-cols-3 gap-1">
            {TIERS.map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => world?.setDifficulty(tier)}
                className={`py-1.5 px-2 text-[11px] font-semibold border capitalize cursor-pointer ${
                  t.difficulty === tier
                    ? 'bg-amber-500 border-amber-400 text-slate-950'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                }`}
              >
                {tier === 'amateur' ? 'Rookie' : 'Pro'}
              </button>
            ))}
            <button
              type="button"
              onClick={() => world?.setStickShiftMode(!t.stickShiftMode)}
              title="Force Manual Q/E shifting on mission starts for a clean-shift bonus"
              className={`py-1.5 px-2 text-[11px] font-semibold border cursor-pointer ${
                t.stickShiftMode
                  ? 'bg-cyan-500 border-cyan-300 text-slate-950'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
              }`}
            >
              Stick Shift
            </button>
          </div>
        </div>
      </div>

      {/* Mode Filters */}
      <div className="flex gap-1 overflow-x-auto pb-1 text-[11px]">
        {MODE_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setModeFilter(f.id)}
            className={`shrink-0 px-2.5 py-1 border font-medium cursor-pointer ${
              modeFilter === f.id
                ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Interactive SVG Course Preview + Launch */}
      {previewMission && (
        <div className="space-y-2">
          <CoursePreviewMap layout={layout} mission={previewMission} />
          <div className="flex items-center justify-between gap-3 p-2.5 bg-slate-900/80 border border-white/10">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-white truncate">{previewMission.title}</span>
                {previewMission.carClass && (
                  <span className="px-1 border border-sky-400/50 text-sky-300 text-[10px]">
                    {CAR_CLASS_LABELS[previewMission.carClass]}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 leading-snug mt-0.5">{previewMission.subtitle}</p>
            </div>
            <button
              type="button"
              onClick={() => launch(previewMission.id)}
              className="shrink-0 flex items-center gap-1.5 px-3 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>LAUNCH</span>
            </button>
          </div>
        </div>
      )}

      {/* Event List */}
      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
        {filtered.map((m) => {
          const isPreview = previewMission?.id === m.id;
          const isRunning = m.id === t.missionId;
          return (
            <div
              key={m.id}
              onClick={() => setSelectedId(m.id)}
              onDoubleClick={() => launch(m.id)}
              className={`w-full text-left px-3 py-2 border transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                isPreview
                  ? 'bg-amber-500/15 border-amber-400 text-white'
                  : isRunning
                    ? 'bg-emerald-500/10 border-emerald-400/50 text-slate-100'
                    : 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/30'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <span className="truncate">{m.title}</span>
                  {isRunning && <span className="text-[10px] text-emerald-400 font-bold">ACTIVE</span>}
                  {m.carClass && (
                    <span className="px-1 border border-sky-400/50 text-sky-300 text-[10px]">
                      {CAR_CLASS_LABELS[m.carClass]}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400 truncate">{m.subtitle}</p>
              </div>
              <span className="shrink-0 font-mono-tabular text-[11px] text-amber-400">
                {m.laps ? `${m.laps} Laps` : m.timeLimitSec > 0 ? `${m.timeLimitSec}s` : 'Free'}
              </span>
            </div>
          );
        })}
      </div>

      {/* Time Trial & Ghost Leaderboard for Race Missions */}
      {previewMission && isRaceMission(previewMission) && (
        <LeaderboardPanel missionId={previewMission.id} onStarted={onMissionStarted} />
      )}
    </section>
  );
}
