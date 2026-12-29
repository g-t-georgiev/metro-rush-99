import type { RaceStateDTO } from '@metro/shared';
import { courseDistance, type RaceCourse } from '@metro/sim/game/raceGates';

/** One car in a race, now. */
export interface Racer {
  id: string;
  name: string;
  me: boolean;
  /** Metres of the course it has done. */
  distanceM: number;
  /** Its time at the finish line, s; null while it is on the way. */
  finishSec: number | null;
  /** Out of the race: it will not finish. */
  out?: boolean;
}

export interface StandingRow {
  id: string;
  place: number;
  name: string;
  me: boolean;
  /** To the player's car: "-1.4" is that many seconds ahead, "+0.8" behind; "Out", or empty when there is nothing to say yet. */
  gap: string;
}

/** A racer's track is kept in steps of this many metres. */
const SAMPLE_M = 4;
/** The list changes no more often than this, or the tenths would be a blur. */
const REFRESH_SEC = 0.25;

/** Who was how far, when. */
class Track {
  private readonly at: number[] = [];
  private readonly sec: number[] = [];

  public add(distanceM: number, sec: number): void {
    // Rewound: what has not happened yet is forgotten.
    while (this.sec.length > 0 && this.sec[this.sec.length - 1] > sec) {
      this.sec.pop();
      this.at.pop();
    }
    if (this.at.length > 0 && distanceM < this.at[this.at.length - 1] + SAMPLE_M) return;
    this.at.push(distanceM);
    this.sec.push(sec);
  }

  /** When it first was `distanceM` into the race; null when it never was, or stood further on at the start. */
  public whenAt(distanceM: number): number | null {
    const { at, sec } = this;
    if (at.length === 0 || distanceM < at[0] || distanceM > at[at.length - 1] + SAMPLE_M) return null;
    let lo = 0;
    let hi = at.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[mid] < distanceM) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return sec[0];
    if (lo === at.length) return sec[lo - 1];
    return sec[lo - 1] + ((sec[lo] - sec[lo - 1]) * (distanceM - at[lo - 1])) / (at[lo] - at[lo - 1]);
  }
}

/** Finished cars by their times, then by how far each has got, then the ones that are out. */
function order(racers: readonly Racer[]): Racer[] {
  return [...racers].sort((a, b) => {
    if (a.finishSec !== null || b.finishSec !== null) return (a.finishSec ?? Infinity) - (b.finishSec ?? Infinity);
    if (!!a.out !== !!b.out) return a.out ? 1 : -1;
    return b.distanceM - a.distanceM;
  });
}

/**
 * The places in a race and the seconds between each car and the player's. A
 * gap is real time, not metres over speed: how long ago the car in front was
 * where the one behind is now, so it holds still through corners.
 */
export class RaceStandings {
  private race = '';
  private readonly tracks = new Map<string, Track>();
  private rows: StandingRow[] | null = null;
  private refreshedSec = -Infinity;
  private lastSec = -Infinity;

  /**
   * `race` names the race being driven, so a new one starts afresh; `ranked`
   * says that `racers` are in order already (the server's). Null with nobody
   * to race. The same array comes back until something is worth showing.
   */
  public update(race: string, sec: number, racers: readonly Racer[], ranked = false): StandingRow[] | null {
    if (race !== this.race) this.clear(race);
    if (racers.length < 2 || !racers.some((r) => r.me)) return (this.rows = null);
    for (const r of racers) {
      let track = this.tracks.get(r.id);
      if (!track) this.tracks.set(r.id, (track = new Track()));
      track.add(r.distanceM, sec);
    }
    const due = sec - this.refreshedSec >= REFRESH_SEC || sec < this.lastSec || this.rows?.length !== racers.length;
    this.lastSec = sec;
    if (this.rows && !due) return this.rows;
    this.refreshedSec = sec;

    const sorted = ranked ? racers : order(racers);
    const mine = sorted.findIndex((r) => r.me);
    this.rows = sorted.map((r, i) => ({ id: r.id, place: i + 1, name: r.name, me: r.me, gap: r.me ? '' : this.gap(r, sorted[mine], i < mine, sec) }));
    return this.rows;
  }

  /** The rows as last shown. */
  public get current(): StandingRow[] | null {
    return this.rows;
  }

  public clear(race = ''): void {
    this.race = race;
    this.tracks.clear();
    this.rows = null;
    this.refreshedSec = this.lastSec = -Infinity;
  }

  private gap(other: Racer, me: Racer, ahead: boolean, now: number): string {
    if (other.out) return 'Out';
    let sec: number | null;
    if (other.finishSec !== null && me.finishSec !== null) sec = Math.abs(other.finishSec - me.finishSec);
    else {
      const [front, back] = ahead ? [other, me] : [me, other];
      const then = this.tracks.get(front.id)!.whenAt(back.distanceM);
      sec = then === null ? null : now - then;
    }
    return sec === null || sec < 0 ? '' : `${ahead ? '-' : '+'}${sec.toFixed(1)}`;
  }
}

/** The cars in the room's race, in the server's order; empty when there is none, or the player only watches. */
export function onlineRacers(
  race: Readonly<RaceStateDTO> | null,
  localPeerId: string | null,
  course: RaceCourse,
  me: Readonly<{ x: number; y?: number; z: number }>,
  peers: readonly Readonly<{ peerId: string; x: number; y?: number; z: number }>[],
): Racer[] {
  if (!race || race.mode === 'pursuit' || race.phase === 'lobby') return [];
  const grid = race.racers.filter((r) => r.slot >= 0);
  if (!grid.some((r) => r.peerId === localPeerId)) return [];
  return grid.map((r) => {
    const mine = r.peerId === localPeerId;
    const at = mine ? me : peers.find((p) => p.peerId === r.peerId);
    return {
      id: r.peerId,
      name: r.name,
      me: mine,
      // Nowhere (no state from it yet) counts as at its last checkpoint.
      distanceM: courseDistance(course, { ...r, taken: r.gatesTaken }, at?.x ?? NaN, at?.z ?? NaN, at?.y),
      finishSec: r.finishMs === null ? null : r.finishMs / 1000,
      out: r.dnf,
    };
  });
}
