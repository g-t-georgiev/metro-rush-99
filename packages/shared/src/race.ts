/**
 * Online races, run by the server (roadmap 3.3). The server owns the race:
 * who is in it, when it starts, which checkpoints each car has passed (judged
 * from the car states it relays), the finish order and the results it saves.
 * Clients only ask to pick a mission and say they are ready.
 *
 * lobby ──all ready──▶ countdown ──GO──▶ racing ──all done / cut-off──▶ results ──▶ lobby
 */
export type RacePhase = 'lobby' | 'countdown' | 'racing' | 'results';

/** Seconds of countdown between everyone being ready and GO. */
export const RACE_COUNTDOWN_MS = 4000;
/** After the first car finishes, the others have this long before they are out (DNF). */
export const RACE_FINISH_GRACE_MS = 45_000;
/** A race with no finisher ends after this long, whatever the mission's own limit. */
export const RACE_MAX_MS = 10 * 60_000;
/** How long the results stay up before the room goes back to the lobby. */
export const RACE_RESULTS_MS = 12_000;

/** Mission kinds that are a race to a finish line: cruise has no end and rampage scores smashes. */
export const RACE_MISSION_KINDS: readonly string[] = ['blitz', 'checkpoint', 'circuit'];

/** `m:ss.s` for a race time. */
export function formatRaceTime(ms: number): string {
  const tenths = Math.round(Math.max(0, ms) / 100);
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

export interface RacerDTO {
  peerId: string;
  name: string;
  color: [number, number, number];
  ready: boolean;
  /** Grid slot for this race, 0 on pole; -1 when watching (joined during a race). */
  slot: number;
  /** Next checkpoint to pass on this lap, 0-based. */
  checkpointIndex: number;
  /** Current lap, from 1. */
  lap: number;
  /** Race time at the finish line, by the server's clock; null while racing or out. */
  finishMs: number | null;
  /** Finishing place from 1, once finished. */
  place: number | null;
  dnf: boolean;
  /** Car states the server refused to count (moved faster than any car can). */
  flags: number;
}

export interface RaceStateDTO {
  phase: RacePhase;
  /** The level and mission the race runs on; null in a lobby where no one has picked one yet. */
  levelId: string | null;
  missionId: string | null;
  title: string;
  laps: number;
  checkpointCount: number;
  /** Countdown: milliseconds to GO when the server sent this. */
  startsInMs: number;
  /** Racing and results: milliseconds since GO when the server sent this. */
  elapsedMs: number;
  /** Results: milliseconds until the room goes back to the lobby. */
  lobbyInMs: number;
  racers: RacerDTO[];
}

export interface RaceResultEntryDTO {
  peerId: string;
  name: string;
  place: number | null;
  timeMs: number | null;
  dnf: boolean;
  flags: number;
}

/** One finished race, as the server saves it (`races` store). */
export interface RaceRecordDTO {
  id: string;
  roomId: string;
  levelId: string;
  missionId: string;
  title: string;
  startedAt: number;
  finishedAt: number;
  results: RaceResultEntryDTO[];
  createdAt: number;
  updatedAt?: number;
}

/**
 * Where grid slot `slot` stands behind a start pose: pole on the start, then
 * pairs of cars 3.8 m either side of the line, a row every 6.5 m back. The
 * same formula places the offline AI rivals.
 */
export function raceGridPose(
  spawn: { x: number; y: number; z: number; yawRad: number },
  slot: number,
): { x: number; y: number; z: number; yawRad: number } {
  if (slot <= 0) return { ...spawn };
  const fwdX = -Math.sin(spawn.yawRad);
  const fwdZ = -Math.cos(spawn.yawRad);
  const rightX = Math.cos(spawn.yawRad);
  const rightZ = -Math.sin(spawn.yawRad);
  const i = slot - 1;
  const side = (i % 2 === 0 ? -1 : 1) * 3.8;
  const back = (Math.floor(i / 2) + 1) * 6.5;
  return {
    x: spawn.x + rightX * side - fwdX * back,
    y: spawn.y,
    z: spawn.z + rightZ * side - fwdZ * back,
    yawRad: spawn.yawRad,
  };
}
