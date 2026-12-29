import { ENGINE_REDLINE_NORM } from '@metro/sim/engine/physics';
import { isEventRunning } from '@metro/sim/game/missions';
import { HUD_TUNING } from '../../game/content/hudTuning';
import type { StandingRow } from '../../game/raceStandings';
import type { RaceStateDTO } from '@metro/shared';
import type { TelemetrySnapshot } from '../../game/telemetry';

/** One number on the picture, under its name. */
export interface Readout {
  label: string;
  value: string;
  /** Drawn in the accent colour: running out, or going wrong. */
  warn?: boolean;
}

/** What the driving screen shows now, in words and shares; how it looks is `hudPainter.ts`. */
export interface HudReadouts {
  stats: Readout[];
  time: Readout | null;
  /** Seconds to what the player races: the cars next to them, and the run to beat. */
  gaps: Readout[];
  /** The next stop: its name and distance, and which way it lies from the car's nose. */
  target: { text: string; bearingRad: number } | null;
  warning: string | null;
  /** Shares 0..1; null while there is nothing to say. */
  damage: number | null;
  nitro: number | null;
  trouble: string | null;
  gear: string;
  /** A manual box: time to change up, or past the redline already. */
  shift: 'soon' | 'now' | null;
  speed: number;
}

export interface Place {
  place: number;
  of: number;
}

/** The engine is worth a word from here. */
const HOT_ENGINE_C = 116;
const HOT_ENGINE_HEAT = 0.72;

/** 84.63 -> "1:24.6" */
export function formatClock(sec: number): string {
  const tenths = Math.floor(Math.max(0, sec) * 10 + 1e-6);
  const m = Math.floor(tenths / 600);
  const rest = tenths - m * 600;
  return `${m}:${String(Math.floor(rest / 10)).padStart(2, '0')}.${rest % 10}`;
}

type Source = Pick<
  TelemetrySnapshot,
  'mission' | 'standings' | 'timeTrial' | 'bustLeftSec' | 'policeChasing' | 'policeSearching' | 'health' | 'engineHealth' | 'engineHeat' | 'engineTempC' | 'nitro' | 'nitroActive' | 'gear' | 'transmissionMode' | 'overRevving' | 'rpmNorm' | 'speedKmh'
>;

/** Your standing in the room's online race, which the local mission (alone on the road) does not know. */
export function onlinePlace(race: Readonly<RaceStateDTO> | null, localPeerId: string | null): Place | null {
  if (!race || race.mode === 'pursuit' || race.phase === 'lobby') return null;
  const grid = race.racers.filter((r) => r.slot >= 0);
  const at = grid.findIndex((r) => r.peerId === localPeerId);
  return at < 0 || grid.length < 2 ? null : { place: at + 1, of: grid.length };
}

/** Seconds to the car in front and the one behind, from the standings. */
function besideInRace(rows: readonly StandingRow[]): Readout[] {
  const me = rows.findIndex((r) => r.me);
  if (me < 0) return [];
  const beside: Array<[string, StandingRow | undefined]> = [['Ahead', rows[me - 1]], ['Behind', rows[me + 1]]];
  return beside.flatMap(([label, row]) => (row && /^[-+]/.test(row.gap) ? [{ label, value: row.gap.slice(1) }] : []));
}

/** The run to beat: its time until the first gate, then how far off it the player is. */
function besideBest({ mission: m, timeTrial }: Readonly<Pick<Source, 'mission' | 'timeTrial'>>): Readout[] {
  if (m.timeToBeatSec === null) return [];
  const label = timeTrial?.ghost ? 'Ghost' : 'Best';
  const off = m.behindBestSec;
  if (off === null) return [{ label, value: formatClock(m.timeToBeatSec) }];
  return [{ label, value: `${off > 0 ? '+' : '-'}${Math.abs(off).toFixed(1)}`, warn: off > 0 }];
}

/** Only where there is a gear to change up to. */
function shiftSign(t: Readonly<Pick<Source, 'transmissionMode' | 'gear' | 'overRevving' | 'rpmNorm'>>): HudReadouts['shift'] {
  if (t.transmissionMode !== 'manual' || !/^M[1-4]$/.test(t.gear)) return null;
  if (t.overRevving || t.rpmNorm >= ENGINE_REDLINE_NORM) return 'now';
  return t.rpmNorm >= HUD_TUNING.shiftFromRpm ? 'soon' : null;
}

export function hudReadouts(t: Readonly<Source>, online: Place | null = null): HudReadouts {
  const m = t.mission;
  const running = isEventRunning(m);
  const place = online ?? (running && m.totalRacers > 1 ? { place: m.racePosition, of: m.totalRacers } : null);
  const stats: Readout[] = [];
  let stop: string | null = null;

  if (place) stats.push({ label: 'Place', value: `${place.place}/${place.of}` });
  if (running && m.totalLaps > 1) stats.push({ label: 'Lap', value: `${m.lap}/${m.totalLaps}` });
  if (running && m.totalCheckpoints > 0 && m.kind !== 'rampage' && m.kind !== 'escape' && m.kind !== 'stunt') {
    stop = m.kind === 'delivery' ? 'Drop' : m.kind === 'tail' ? 'Stop' : 'Checkpoint';
    stats.push({ label: stop, value: `${Math.min(m.checkpointIndex + 1, m.totalCheckpoints)}/${m.totalCheckpoints}` });
  }
  if (running && m.kind === 'rampage') stats.push({ label: 'Smashed', value: `${m.smashProgress}/${m.smashGoal}` });
  if (running && m.objective) stats.push({ label: m.objective.label, value: m.objective.value, warn: m.objective.danger });
  if (t.bustLeftSec !== null) stats.push({ label: 'Busted in', value: `${t.bustLeftSec.toFixed(1)}s`, warn: true });

  const timed = m.timeRemainingSec > 0 || m.failReason === 'time';
  const integrity = Math.min(t.health, t.engineHealth);
  return {
    stats,
    time:
      !running
        ? null
        : timed
          ? { label: 'Time left', value: formatClock(m.timeRemainingSec), warn: m.status === 'active' && m.timeRemainingSec < 10 }
          : { label: m.setup?.practice ? 'Practice' : 'Time', value: formatClock(m.elapsedSec) },
    gaps: running ? [...(place && t.standings ? besideInRace(t.standings) : []), ...besideBest(t)] : [],
    target: stop && m.targetPosition ? { text: `${m.targetLabel}${m.targetBonusSec > 0 ? ` +${m.targetBonusSec} s,` : ''} ${m.distanceMeters} m`.trim(), bearingRad: m.bearingRad } : null,
    warning: running && m.wrongWay ? 'Wrong way. Turn around' : t.policeSearching ? 'Police lost you. Stay hidden' : t.policeChasing ? 'Police chasing you' : null,
    damage: integrity < 100 ? 1 - integrity / 100 : null,
    nitro: t.nitroActive || t.nitro < 0.995 ? t.nitro : null,
    trouble:
      t.engineHeat >= HOT_ENGINE_HEAT || t.engineTempC >= HOT_ENGINE_C
        ? 'Overheating'
        : t.engineHealth <= 45
          ? 'Engine failing'
          : t.engineHealth < 85
            ? 'Low power'
            : null,
    gear: t.gear,
    shift: shiftSign(t),
    speed: t.speedKmh,
  };
}

/** The same in one sentence each, for screen readers. */
export function hudText(r: Readonly<HudReadouts>): string {
  const bits = r.stats.map((s) => `${s.label} ${s.value.replace('/', ' of ')}`);
  bits.push(...r.gaps.map((g) => `${g.label} ${g.value}`));
  if (r.time) bits.push(`${r.time.label} ${r.time.value}`);
  if (r.target) bits.push(`Next: ${r.target.text}`);
  if (r.warning) bits.push(r.warning);
  bits.push(`${r.speed} km/h, gear ${r.gear}`);
  if (r.damage !== null) bits.push(`Damage ${Math.round(r.damage * 100)}%`);
  if (r.nitro !== null) bits.push(`N2O ${Math.round(r.nitro * 100)}%`);
  if (r.trouble) bits.push(r.trouble);
  return bits.join('. ');
}
