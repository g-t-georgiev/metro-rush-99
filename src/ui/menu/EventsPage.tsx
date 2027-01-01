import { type ReactNode, useMemo, useState } from 'react';
import { isRaceMission } from '@metro/shared';
import { listLevels } from '@metro/sim/game/content/levels';
import { DifficultyButtons } from './DifficultyButtons';
import { CITY_MISSIONS, MissionDefinition, MissionKind } from '@metro/sim/game/missions';
import { CAR_CLASS_LABELS } from '@metro/sim/game/vehicles';
import { Film, Flag, Library, LogOut, MapPin, Pencil, Play, RotateCcw, Route, SkipForward, Trash2 } from 'lucide-react';
import { useGameEvent, useGameHost, useGameWorld } from '../../hooks';
import type { CityMapLayout } from '../../game/cityBuilder';
import { LeaderboardPanel } from './LeaderboardPanel';
import { LevelPacksPanel, useLevelPacksRevision } from './LevelPacksPanel';
import { useTelemetry } from '../useTelemetry';
import { practiceFor, raceAfter, raceSetup, type RaceSetup } from '@metro/sim/game/raceSetup';
import { smallGoalWords } from '../smallGoalWords';
import { faultWords } from './raceDraft';
import { RaceSetupPanel } from './RaceSetupPanel';

/** The two pages there are of what a city has to do: races and shows, and jobs that tell what to do. */
export type EventsPageKind = 'events' | 'missions';

const KINDS: Readonly<Record<EventsPageKind, ReadonlyArray<{ id: MissionKind; label: string }>>> = {
  events: [
    { id: 'blitz', label: 'Blitz' },
    { id: 'checkpoint', label: 'Checkpoint' },
    { id: 'circuit', label: 'Circuit' },
    { id: 'rampage', label: 'Rampage' },
    { id: 'stunt', label: 'Stunt' },
  ],
  missions: [
    { id: 'delivery', label: 'Delivery' },
    { id: 'escape', label: 'Escape' },
    { id: 'hide', label: 'Hide' },
    { id: 'tail', label: 'Tail' },
    { id: 'steps', label: 'Several steps' },
  ],
};

const KIND_BADGE: Record<MissionKind, string> = {
  blitz: 'border-amber-400/50 text-amber-300',
  checkpoint: 'border-cyan-400/50 text-cyan-300',
  circuit: 'border-emerald-400/50 text-emerald-300',
  rampage: 'border-rose-400/50 text-rose-300',
  delivery: 'border-orange-400/50 text-orange-300',
  escape: 'border-red-400/50 text-red-300',
  hide: 'border-teal-400/50 text-teal-300',
  stunt: 'border-purple-400/50 text-purple-300',
  tail: 'border-sky-400/50 text-sky-300',
  steps: 'border-lime-400/50 text-lime-300',
  cruise: 'border-slate-500/50 text-slate-300',
};

function CoursePreviewMap({ layout, mission }: { layout: CityMapLayout | undefined; mission: MissionDefinition }) {
  const half = layout?.halfExtent ?? 460;
  const viewSize = half * 2;

  const routePoints = useMemo(() => {
    // One drawn by the player knows its roads.
    const pts = mission.roads?.flat() ?? [mission.spawn, ...mission.checkpoints];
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
            <span className="w-2 h-2 rounded-full bg-sky-400 inline-block" /> {mission.checkpoints.length} CPs{mission.anyOrder && ', any order'}
          </span>
          {mission.laps && <span>{mission.laps} Laps</span>}
          {mission.timeLimitSec > 0 && <span>{mission.timeLimitSec}s</span>}
        </div>
        <span className={`px-1.5 py-0.5 text-[10px] uppercase border font-semibold ${KIND_BADGE[mission.kind]}`}>
          {mission.stages ? `${mission.stages.length} steps` : mission.kind}
        </span>
      </div>
    </div>
  );
}

/** The city's events or its missions, and the city itself. */
export function EventsPage({ page, onDrive, selected, onMakeRace, onReplays }: { page: EventsPageKind; onDrive: () => void; selected: string | null; onMakeRace: (editId: string | null) => void; onReplays: () => void }) {
  const host = useGameHost();
  const world = useGameWorld();
  useLevelPacksRevision();
  const ready = useGameEvent('WORLD_READY');
  const city = ready?.city ?? host.getCity();
  const layout = ready?.mapLayout ?? world?.getMapLayout();

  const t = useTelemetry((s) => ({
    missionId: s.mission.missionId,
    setup: s.mission.setup,
    canLeave: world?.canLeaveEvent ?? false,
    stickShiftMode: s.stickShiftMode,
    vehicleName: s.vehicleName,
    drivetrain: s.drivetrain,
    topSpeedKmh: s.topSpeedKmh,
    propsSmashed: s.propsSmashed,
    totalProps: s.totalProps,
    replayAvailable: s.replayAvailable,
  }));
  const all = world?.missions.list() ?? CITY_MISSIONS;
  const kinds = KINDS[page];
  const missions = useMemo(() => all.filter((m) => kinds.some((k) => k.id === m.kind)), [all, kinds]);
  const levels = listLevels();

  const [modeFilter, setModeFilter] = useState<'all' | 'own' | MissionKind>('all');
  const [selectedId, setSelectedId] = useState<string>(selected ?? t.missionId);
  const ownRaces = page === 'events' && (modeFilter === 'all' || modeFilter === 'own') ? (world?.ownRaces.list() ?? []) : [];
  /** The one of the player's own races asked about before it is deleted. */
  const [deleting, setDeleting] = useState<string | null>(null);
  const [, redraw] = useState(0);
  /** Races the player set up, by mission: until the menu closes, or the one being driven. */
  const [setups, setSetups] = useState<Readonly<Record<string, RaceSetup | null>>>({});

  const filtered = useMemo(
    () => (modeFilter === 'all' ? missions : missions.filter((m) => m.kind === modeFilter)),
    [missions, modeFilter],
  );

  const ownPicked = ownRaces.find((r) => r.id === selectedId) ?? (modeFilter === 'own' ? ownRaces[0] : undefined);
  const ownPlan = ownPicked && world?.ownRaces.plan(ownPicked.id);
  const previewMission = ownPicked ? (ownPlan?.mission ?? undefined) : modeFilter === 'own' ? undefined : filtered.find((m) => m.id === selectedId) ?? missions.find((m) => m.id === selectedId) ?? filtered[0] ?? missions[0];

  const options = (previewMission && world?.raceOptions(previewMission)) ?? null;
  const setupOf = (id: string): RaceSetup | null => setups[id] ?? (id in setups || id !== t.missionId || !t.setup ? null : raceAfter(t.setup));
  const stages = previewMission?.stages;
  const begun = !!stages?.some((s) => world?.progression.isStepDone(s.id, s.stage!.id));
  const launch = (id: string, { over = false, practice = false } = {}) => {
    if (world?.missions.find(id)?.own ? !world.canDriveOwnRaces : ownRaces.some((r) => r.id === id)) return;
    world?.startMission(id, over, practice ? practiceFor(setupOf(id)) : (setupOf(id) ?? undefined));
    onDrive();
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <RunButton icon={<RotateCcw className="h-3.5 w-3.5" />} label="Reset car" hotkey="R" onClick={() => {
          world?.resetVehicle();
          onDrive();
        }} />
        <RunButton icon={<SkipForward className="h-3.5 w-3.5" />} label="Next event" hotkey="J" onClick={() => {
          world?.cycleMission();
          onDrive();
        }} />
        {t.canLeave && (
          <RunButton icon={<LogOut className="h-3.5 w-3.5" />} label="Leave event" onClick={() => {
            world?.leaveEvent();
            onDrive();
          }} />
        )}
        {t.replayAvailable && (
          <RunButton icon={<Film className="h-3.5 w-3.5" />} label="Watch replay" onClick={() => {
            if (world?.enterReplayTheatre()) onDrive();
          }} />
        )}
        {page === 'events' && <RunButton icon={<Library className="h-3.5 w-3.5" />} label="Replays" onClick={onReplays} />}
        <span className="ml-auto text-slate-400">
          {t.vehicleName}, {t.drivetrain}. Best {t.topSpeedKmh} km/h, {t.propsSmashed} of {t.totalProps} props smashed
        </span>
      </div>
      {/* City Switcher & Difficulty Row */}
      <div className="grid grid-cols-1 stage-sm:grid-cols-2 gap-2.5">
        <div>
          <div className="text-[11px] font-semibold text-amber-400 mb-1 flex items-center gap-1">
            <MapPin className="w-3 h-3" /> City
          </div>
          <div className="flex flex-wrap gap-1">
            {levels.map((l) => (
              <button
                key={l.id}
                type="button"
                onClick={() => host.selectCity({ levelId: l.id, themeId: l.theme })}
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
            <Flag className="w-3 h-3" /> Difficulty
          </div>
          <div className="grid grid-cols-4 gap-1">
            <DifficultyButtons />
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
        {missions.length > 0 && [{ id: 'all' as const, label: 'All' }, ...kinds, ...(page === 'events' ? [{ id: 'own' as const, label: 'Yours' }] : [])].map((f) => (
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

      <div className="grid items-start gap-3 stage-sm:grid-cols-2">
      <div className="space-y-3 stage-sm:order-2">
      {/* Course preview and start */}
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
            {options && (
              <button
                type="button"
                title="Learn the way: no opponents, no time limit"
                onClick={() => launch(previewMission.id, { practice: true })}
                className="shrink-0 cursor-pointer border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-amber-400"
              >
                Practice
              </button>
            )}
            <button
              type="button"
              onClick={() => launch(previewMission.id)}
              className="shrink-0 flex items-center gap-1.5 px-3 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{begun ? 'Go on' : 'Start'}</span>
            </button>
          </div>
          {options && (
            <RaceSetupPanel
              options={options}
              chosen={setupOf(previewMission.id)}
              onChoose={(wanted) => setSetups({ ...setups, [previewMission.id]: raceSetup(options, wanted) })}
            />
          )}
          {previewMission.smallGoals && (
            <div className="border border-white/10 bg-slate-900/80 p-2.5 text-[11px]">
              <div className="mb-1 text-slate-400">Small goals, to reach in a win</div>
              <ul className="space-y-1">
                {previewMission.smallGoals.map((goal) => {
                  const done = world?.progression.isSmallGoalDone(previewMission.id, goal.type);
                  return (
                    <li key={goal.type} className={done ? 'text-emerald-400' : 'text-slate-300'}>
                      {smallGoalWords(goal)}
                      {done && ' (done)'}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {stages && (
            <div className="flex items-end justify-between gap-3 border border-white/10 bg-slate-900/80 p-2.5 text-[11px]">
              <ol className="space-y-1">
                {stages.map(({ id, stage }) => {
                  const done = world?.progression.isStepDone(id, stage!.id);
                  return (
                    <li key={stage!.id} className={done ? 'text-emerald-400' : 'text-slate-300'}>
                      {stage!.index + 1}. {stage!.title}
                      {done && ' (done)'}
                    </li>
                  );
                })}
              </ol>
              {begun && (
                <button type="button" onClick={() => launch(previewMission.id, { over: true })} className="shrink-0 cursor-pointer border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:border-amber-400">
                  Start over
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {ownPicked && (
        <div className="space-y-2 border border-white/10 bg-slate-900/80 p-2.5 text-xs" data-testid="own-race">
          {ownPlan?.fault && <p className="text-amber-300">This race cannot be driven any more: {faultWords(ownPlan.fault, ownPicked)}</p>}
          {world && !world.canDriveOwnRaces && <p className="text-amber-300">Not in this room: the server only knows the city's own events.</p>}
          <p className="leading-snug text-slate-400">You drew this race. It counts toward nothing in the garage, only for your own best time.</p>
          <div className="flex flex-wrap gap-1.5">
            <RunButton icon={<Pencil className="h-3.5 w-3.5" />} label="Change it" onClick={() => onMakeRace(ownPicked.id)} />
            <RunButton
              icon={<Trash2 className="h-3.5 w-3.5" />}
              label={deleting === ownPicked.id ? 'Yes, delete it' : 'Delete'}
              onClick={() => {
                if (deleting === ownPicked.id) world?.ownRaces.remove(ownPicked.id);
                setDeleting(deleting === ownPicked.id ? null : ownPicked.id);
                redraw((n) => n + 1);
              }}
            />
          </div>
        </div>
      )}

      {/* Time trials and the leaderboard, for races */}
      {previewMission && !previewMission.own && isRaceMission(previewMission) && (
        <LeaderboardPanel missionId={previewMission.id} onStarted={onDrive} />
      )}
      </div>

      <div className="space-y-1.5">
        {page === 'events' && (
          <button
            type="button"
            onClick={() => onMakeRace(null)}
            className="flex min-h-11 w-full cursor-pointer items-center gap-2 border border-dashed border-amber-400/60 bg-slate-900/70 px-3 text-left text-xs font-semibold text-amber-300 hover:border-amber-300 hover:text-amber-200"
          >
            <Route className="h-4 w-4 shrink-0" />
            {world?.ownRaces.draft && world.ownRaces.draft.id === null && world.ownRaces.draft.stops.length > 0 ? 'Go on drawing your race' : 'Make a race: draw it on the map'}
          </button>
        )}
        {ownRaces.map((r) => (
          <div
            key={r.id}
            onClick={() => setSelectedId(r.id)}
            onDoubleClick={() => launch(r.id)}
            className={`flex w-full cursor-pointer items-center justify-between gap-2 border px-3 py-2 text-left transition-colors ${
              ownPicked === r ? 'border-amber-400 bg-amber-500/15 text-white' : r.id === t.missionId ? 'border-emerald-400/50 bg-emerald-500/10 text-slate-100' : 'border-white/10 bg-slate-900/70 text-slate-300 hover:border-white/30'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <span className="truncate">{r.title}</span>
                {r.id === t.missionId && <span className="text-[10px] font-bold text-emerald-400">ACTIVE</span>}
              </div>
              <p className="mt-0.5 truncate text-[11px] text-slate-400">Your own race</p>
            </div>
            <span className="shrink-0 font-mono-tabular text-[11px] text-amber-400">{r.loop ? `${r.laps} Laps` : 'No limit'}</span>
          </div>
        ))}
        {modeFilter === 'own' && ownRaces.length === 0 && <p className="text-xs text-slate-400">You have not made a race in this city yet.</p>}
        {missions.length === 0 && <p className="text-xs text-slate-400">This city has no {page} yet.</p>}
        {filtered.map((m) => {
          const isPreview = previewMission?.id === m.id;
          const isRunning = m.id === t.missionId;
          const goalsDone = m.smallGoals?.filter((g) => world?.progression.isSmallGoalDone(m.id, g.type)).length ?? 0;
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
              {m.smallGoals && (
                <span className={`ml-auto shrink-0 text-[11px] ${goalsDone > 0 ? 'text-emerald-400' : 'text-slate-400'}`}>
                  {goalsDone}/{m.smallGoals.length} small goals
                </span>
              )}
              <span className="shrink-0 font-mono-tabular text-[11px] text-amber-400">
                {m.stages ? `${m.stages.length} steps` : m.laps ? `${m.laps} Laps` : m.timeLimitSec > 0 ? `${m.timeLimitSec}s` : 'No limit'}
              </span>
            </div>
          );
        })}
      </div>

      </div>

      <LevelPacksPanel />
    </section>
  );
}

function RunButton({ icon, label, hotkey, onClick }: { icon: ReactNode; label: string; hotkey?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-9 cursor-pointer items-center gap-1.5 border border-slate-700 bg-slate-900 px-2.5 text-slate-200 hover:border-amber-400">
      <span className="text-amber-400">{icon}</span>
      {label}
      {hotkey && <span className="text-slate-500">{hotkey}</span>}
    </button>
  );
}
