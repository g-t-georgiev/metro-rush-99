import { useEffect, useState } from 'react';
import { Check, Flag, Siren, Trophy, Users } from 'lucide-react';
import { formatRaceTime, PURSUIT_TIME_MS, RACE_MISSION_KINDS, RacerDTO, RaceStateDTO } from '@metro/shared';
import { useGameEvent, useGameWorld } from '../../hooks';
import { formatOrdinal } from '../format';
import { INITIAL_NETWORK } from '../initialState';
import { useTelemetry } from '../useTelemetry';

/** Re-renders every `ms` while `on`, for timers counted down from the last server state. */
function useTicker(on: boolean, ms = 100): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setNow(performance.now()), ms);
    return () => window.clearInterval(id);
  }, [on, ms]);
  return now;
}

function swatch(r: RacerDTO): string {
  const [cr, cg, cb] = r.color.map((c) => Math.round(c * 255));
  return `rgb(${cr}, ${cg}, ${cb})`;
}

/**
 * The room's online race, run by the server: lobby with ready-up, a big
 * countdown, live standings and the results; in cops and robbers, the roles,
 * the bust meter and the clock. Shown once someone else is in the room or a
 * race is on.
 */
export function RacePanel() {
  const world = useGameWorld();
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);
  const mission = useTelemetry((s) => s.mission);
  const race = network.race;
  const live = race !== null && race.phase !== 'lobby';
  const now = useTicker(live);
  if (!race || network.wsState !== 'connected') return null;
  const me = race.racers.find((r) => r.peerId === network.localPeerId) ?? null;
  if (race.phase === 'lobby' && race.racers.length < 2 && !me?.ready) return null;

  const sinceMs = now - network.raceReceivedAt;
  const levelId = world?.citySelection.levelId ?? null;
  const otherLevel = race.levelId !== null && race.levelId !== levelId;
  const pursuit = race.mode === 'pursuit';
  const copsWaitS = Math.ceil((race.copsInMs - (race.phase === 'racing' ? sinceMs : 0)) / 1000);

  return (
    <>
      {race.phase === 'countdown' && me && me.slot >= 0 && <Countdown ms={race.startsInMs - sinceMs} />}
      <div className="pointer-events-auto w-64 bg-slate-950/85 backdrop-blur-sm border border-cyan-300/30 px-3 py-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-display font-bold text-cyan-200">
            {race.phase === 'results' ? (
              <Trophy className="w-3.5 h-3.5" />
            ) : pursuit ? (
              <Siren className="w-3.5 h-3.5" />
            ) : (
              <Flag className="w-3.5 h-3.5" />
            )}
            {pursuit ? 'Cops & robbers' : 'Online race'}
          </span>
          <span className="font-mono-tabular text-slate-400">{phaseLabel(race, sinceMs)}</span>
        </div>
        <div className="mt-0.5 truncate text-slate-200">
          {pursuit ? `From ${race.title}` : race.title || 'No race picked yet'}
        </div>
        {!pursuit && race.laps > 1 && <div className="text-slate-500">{race.laps} laps</div>}
        {pursuit && race.phase === 'racing' && (
          <div className="mt-1.5" aria-label="Bust meter">
            <div className="flex justify-between text-slate-400">
              <span>{copsWaitS > 0 ? `Cops go in ${copsWaitS}s` : 'Bust meter'}</span>
              <span className="font-mono-tabular">{Math.round(race.bust * 100)}%</span>
            </div>
            <div className="mt-0.5 h-1.5 bg-slate-800">
              <div className="h-full bg-red-500 transition-[width] duration-200" style={{ width: `${race.bust * 100}%` }} />
            </div>
          </div>
        )}
        {pursuit && race.phase === 'results' && race.outcome && (
          <div className={`mt-1 font-semibold ${race.outcome === 'busted' ? 'text-sky-300' : 'text-amber-300'}`}>
            {race.outcome === 'busted' ? 'Busted! The cops win.' : 'The robber got away!'}
          </div>
        )}

        <ol className="mt-1.5 space-y-0.5 font-mono-tabular">
          {race.racers.map((r) => (
            <li key={r.peerId} className={`flex items-center gap-1.5 ${r.peerId === me?.peerId ? 'text-white' : 'text-slate-300'}`}>
              <span className="w-2.5 h-2.5 shrink-0" style={{ background: swatch(r) }} />
              <span className="flex-1 truncate">{r.name}</span>
              <RacerStatus race={race} racer={r} />
            </li>
          ))}
        </ol>

        {race.phase === 'lobby' && world && (
          <div className="mt-2 space-y-1.5">
            {otherLevel ? (
              <p className="text-amber-300">This race is in another city. Switch city to join it.</p>
            ) : (
              <>
                {RACE_MISSION_KINDS.includes(mission.kind) && (pursuit || mission.missionId !== race.missionId) && (
                  <button
                    type="button"
                    onClick={() => world.selectRace(mission.missionId)}
                    className="w-full py-1 border border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-100 cursor-pointer"
                  >
                    Race “{mission.title}”
                  </button>
                )}
                {!pursuit && (
                  <button
                    type="button"
                    onClick={() => world.selectPursuit()}
                    className="w-full py-1 border border-slate-600 bg-slate-800 hover:bg-slate-700 text-slate-100 cursor-pointer"
                  >
                    Play cops &amp; robbers
                  </button>
                )}
                <button
                  type="button"
                  disabled={!race.missionId && !RACE_MISSION_KINDS.includes(mission.kind)}
                  onClick={() => world.setRaceReady(!me?.ready)}
                  className={`w-full py-1 font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    me?.ready ? 'bg-emerald-500 text-slate-950' : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                  }`}
                >
                  {me?.ready ? 'Ready! (click to cancel)' : 'Ready'}
                </button>
                <p className="text-slate-500">
                  {pursuit
                    ? 'One robber, the rest cops. Stay out of reach or keep moving for 3 minutes; a cop close to a slow robber fills the bust meter. The robber cannot reset. Starts when all are ready (2 or more).'
                    : 'The race starts when everyone in the room is ready.'}
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function phaseLabel(race: RaceStateDTO, sinceMs: number): string {
  switch (race.phase) {
    case 'lobby': {
      const ready = race.racers.filter((r) => r.ready).length;
      return `${ready}/${race.racers.length} ready`;
    }
    case 'countdown':
      return 'starting';
    case 'racing':
      // Cops and robbers counts down to the robber's escape.
      return race.mode === 'pursuit'
        ? formatRaceTime(PURSUIT_TIME_MS - race.elapsedMs - sinceMs)
        : formatRaceTime(race.elapsedMs + sinceMs);
    case 'results':
      return `lobby in ${Math.max(0, Math.ceil((race.lobbyInMs - sinceMs) / 1000))}s`;
  }
}

function RacerStatus({ race, racer }: { race: RaceStateDTO; racer: RacerDTO }) {
  if (race.phase === 'lobby') {
    return racer.ready ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Users className="w-3 h-3 text-slate-600" />;
  }
  if (racer.slot < 0) return <span className="text-slate-500">watching</span>;
  if (race.mode === 'pursuit') {
    const label = racer.role === 'robber' ? 'Robber' : 'Cop';
    const won = racer.place === 1;
    return (
      <span className={racer.role === 'robber' ? 'text-amber-300' : 'text-sky-300'}>
        {race.phase === 'results' ? `${label} · ${won ? 'won' : 'lost'}` : label}
        {racer.flags > 0 ? <span className="text-red-400"> ⚑{racer.flags}</span> : null}
      </span>
    );
  }
  if (racer.place !== null && racer.finishMs !== null) {
    return (
      <span className="text-amber-300">
        {formatOrdinal(racer.place)} {formatRaceTime(racer.finishMs)}
      </span>
    );
  }
  if (racer.dnf) return <span className="text-red-400">DNF</span>;
  const lap = race.laps > 1 ? `L${racer.lap} ` : '';
  return (
    <span className="text-slate-400">
      {lap}CP {racer.checkpointIndex}/{race.checkpointCount}
      {racer.flags > 0 ? <span className="text-red-400"> ⚑{racer.flags}</span> : null}
    </span>
  );
}

function Countdown({ ms }: { ms: number }) {
  const secs = Math.ceil(ms / 1000);
  const text = secs > 3 ? 'Get ready' : secs > 0 ? String(secs) : 'GO!';
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-[30%] z-20 flex justify-center">
      <div className="font-display text-6xl sm:text-8xl font-black text-amber-300 drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)]">
        {text}
      </div>
    </div>
  );
}
