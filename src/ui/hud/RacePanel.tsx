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
 * live standings and the results; in cops and robbers, the roles,
 * the bust meter and the clock. Shown once someone else is in the room or a
 * race is on. `compact` (phones) keeps the road clear while racing: place and
 * checkpoint are on the canvas already, so only a pursuit's meter and your own
 * role stay.
 */
export function RacePanel({ compact = false }: { compact?: boolean }) {
  const world = useGameWorld();
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);
  const mission = useTelemetry((s) => s.mission);
  const duelling = useTelemetry((s) => s.duel !== null && s.duel.phase !== 'over');
  const race = network.race;
  const live = race !== null && race.phase !== 'lobby';
  const now = useTicker(live);
  if (!race || network.wsState !== 'connected') return null;
  const me = race.racers.find((r) => r.peerId === network.localPeerId) ?? null;
  if (race.phase === 'lobby' && race.racers.length < 2 && !me?.ready) return null;

  // A race with one of the players goes on: its question and its count need the room.
  if (race.phase === 'lobby' && duelling) return null;

  const racing = race.phase === 'racing' || race.phase === 'countdown';
  if (compact && racing && race.mode !== 'pursuit') return null;

  const sinceMs = now - network.raceReceivedAt;
  const levelId = world?.citySelection.levelId ?? null;
  const otherLevel = race.levelId !== null && race.levelId !== levelId;
  const pursuit = race.mode === 'pursuit';
  const raceHere = RACE_MISSION_KINDS.includes(mission.kind) && !mission.stage;
  const copsWaitS = Math.ceil((race.copsInMs - (race.phase === 'racing' ? sinceMs : 0)) / 1000);

  return (
      <div className="hud-text w-full max-w-[20em] text-[0.875em]">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-bold text-[1em]">
            {race.phase === 'results' ? (
              <Trophy className="w-3.5 h-3.5" />
            ) : pursuit ? (
              <Siren className="w-3.5 h-3.5" />
            ) : (
              <Flag className="w-3.5 h-3.5" />
            )}
            {pursuit ? 'Cops & robbers' : 'Online race'}
          </span>
          <span>{phaseLabel(race, sinceMs)}</span>
        </div>
        <div className="mt-0.5 truncate ">
          {pursuit ? `From ${race.title}` : race.title || 'No race picked yet'}
        </div>
        {!pursuit && race.laps > 1 && <div>{race.laps} laps</div>}
        {pursuit && race.phase === 'racing' && (
          <div className="mt-1.5" aria-label="Bust meter">
            <div className="flex justify-between ">
              <span>{copsWaitS > 0 ? `Cops go in ${copsWaitS}s` : 'Bust meter'}</span>
              <span >{Math.round(race.bust * 100)}%</span>
            </div>
            <div className="mt-0.5 h-1.5 bg-[#0b0e11]">
              <div className="h-full bg-[#ffc02e] transition-[width] duration-200" style={{ width: `${race.bust * 100}%` }} />
            </div>
          </div>
        )}
        {pursuit && race.phase === 'results' && race.outcome && (
          <div className={`mt-1 font-semibold ${race.outcome === 'busted' ? '' : 'hud-accent'}`}>
            {race.outcome === 'busted' ? 'Busted! The cops win.' : 'The robber got away!'}
          </div>
        )}

        {/* In a race the places are in the standings list. */}
        <ol className="mt-1.5 space-y-0.5 text-left" hidden={racing && !pursuit && me !== null && me.slot >= 0}>
          {(compact && racing ? race.racers.filter((r) => r === me) : race.racers).map((r) => (
            <li key={r.peerId} className={`flex items-center gap-1.5 ${r.peerId === me?.peerId ? 'font-bold' : ''}`}>
              <span className="w-2.5 h-2.5 shrink-0" style={{ background: swatch(r) }} />
              <span className="flex-1 truncate">{r.name}</span>
              <RacerStatus race={race} racer={r} />
            </li>
          ))}
        </ol>

        {race.phase === 'lobby' && world && (
          <div className="mt-2 space-y-1.5">
            {otherLevel ? (
              <p className="hud-accent">This race is in another city. Switch city to join it.</p>
            ) : (
              <>
                {raceHere && (pursuit || mission.missionId !== race.missionId) && (
                  <button
                    type="button"
                    onClick={() => world.selectRace(mission.missionId)}
                    className="hud-button hud-text w-full rounded-full py-1"
                  >
                    Race “{mission.title}”
                  </button>
                )}
                {!pursuit && (
                  <button
                    type="button"
                    onClick={() => world.selectPursuit()}
                    className="hud-button hud-text w-full rounded-full py-1"
                  >
                    Play cops &amp; robbers
                  </button>
                )}
                <button
                  type="button"
                  disabled={!race.missionId && !raceHere}
                  onClick={() => world.setRaceReady(!me?.ready)}
                  className={`hud-button hud-text w-full rounded-full py-1 font-bold ${me?.ready ? 'hud-accent' : ''}`}
                >
                  {me?.ready ? 'Ready! (click to cancel)' : 'Ready'}
                </button>
                <p>
                  {pursuit
                    ? 'One robber, the rest cops. Stay out of reach or keep moving for 3 minutes; a cop close to a slow robber fills the bust meter. The robber cannot reset. Starts when all are ready (2 or more).'
                    : 'The race starts when everyone in the room is ready.'}
                </p>
              </>
            )}
          </div>
        )}
      </div>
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
    return racer.ready ? <Check className="w-3.5 h-3.5 " /> : <Users className="w-3 h-3 " />;
  }
  if (racer.slot < 0) return <span>watching</span>;
  if (race.mode === 'pursuit') {
    const label = racer.role === 'robber' ? 'Robber' : 'Cop';
    const won = racer.place === 1;
    return (
      <span className={racer.role === 'robber' ? 'hud-accent' : ''}>
        {race.phase === 'results' ? `${label} · ${won ? 'won' : 'lost'}` : label}
        {racer.flags > 0 ? <span className="hud-accent"> ⚑{racer.flags}</span> : null}
      </span>
    );
  }
  if (racer.place !== null && racer.finishMs !== null) {
    return (
      <span className="hud-accent">
        {formatOrdinal(racer.place)} {formatRaceTime(racer.finishMs)}
      </span>
    );
  }
  if (racer.dnf) return <span className="hud-accent">DNF</span>;
  const lap = race.laps > 1 ? `L${racer.lap} ` : '';
  return (
    <span>
      {lap}CP {racer.checkpointIndex}/{race.checkpointCount}
      {racer.flags > 0 ? <span className="hud-accent"> ⚑{racer.flags}</span> : null}
    </span>
  );
}

/** The big count to GO, among the notices. */
export function RaceCountdown() {
  const network = useGameEvent('NETWORK_STATUS', INITIAL_NETWORK);
  const race = network.race;
  const on = race?.phase === 'countdown' && network.wsState === 'connected' && race.racers.some((r) => r.peerId === network.localPeerId && r.slot >= 0);
  const now = useTicker(on);
  if (!race || !on) return null;
  const secs = Math.ceil((race.startsInMs - (now - network.raceReceivedAt)) / 1000);
  return (
    <div role="status" className="hud-text text-[4.5em] font-bold">
      {secs > 3 ? 'Get ready' : secs > 0 ? String(secs) : 'GO!'}
    </div>
  );
}
