import { raceGridPose, RaceStateDTO } from '@metro/shared';

/** What following an online race needs from the game world. */
export interface OnlineRaceHooks {
  /** The level this client is driving; it can only race on that one. */
  readonly levelId: string;
  /** Starts the mission locally (checkpoints, HUD) and returns its start pose. */
  startMission(missionId: string): { spawn: { x: number; y: number; z: number; yawRad: number } };
  /** Holds the car still on a pose, or lets it go with null. */
  holdAt(pose: { x: number; y: number; z: number; yawRad: number } | null): void;
  /** AI rivals race offline only: the other cars in an online race are people. */
  setAiRivals(enabled: boolean): void;
  snapCamera(): void;
}

/**
 * Follows the server's race on this client: at the countdown it starts the
 * mission and parks the car on its grid slot, at GO it lets go (a cop in cops
 * and robbers waits out the robber's head start first), and back in the
 * lobby it gives the AI rivals back. The server decides everything; this
 * only reacts to the states it sends.
 */
export class OnlineRaceSync {
  /** The car is on the grid or racing in the current race. */
  private inRace = false;
  private holding = false;
  private robber = false;

  constructor(private readonly hooks: OnlineRaceHooks) {}

  public get racing(): boolean {
    return this.inRace;
  }

  /** The robber in a running cops and robbers: a reset would be a jump away from the cops, which the server calls a bust. */
  public get blocksReset(): boolean {
    return this.robber;
  }

  public update(race: RaceStateDTO | null, localPeerId: string | null): void {
    const me = race?.racers.find((r) => r.peerId === localPeerId);
    this.robber = race?.mode === 'pursuit' && race.phase === 'racing' && me?.role === 'robber';
    const mine = !!race && !!me && me.slot >= 0 && race.levelId === this.hooks.levelId && race.missionId !== null;

    if (race && mine && race.phase === 'countdown' && !this.inRace) {
      const mission = this.hooks.startMission(race.missionId!);
      this.hooks.setAiRivals(false);
      this.hooks.holdAt(raceGridPose(mission.spawn, me!.slot));
      this.hooks.snapCamera();
      this.inRace = true;
      this.holding = true;
      return;
    }
    const waiting =
      !!race && (race.phase === 'countdown' || (race.phase === 'racing' && me?.role === 'cop' && race.copsInMs > 0));
    if (this.holding && (!waiting || !mine)) {
      this.hooks.holdAt(null);
      this.holding = false;
    }
    if (this.inRace && (!race || !mine || race.phase === 'lobby')) {
      this.hooks.setAiRivals(true);
      this.inRace = false;
    }
  }
}
