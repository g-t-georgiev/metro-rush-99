import { flatLength } from '../../engine/math';
import { aimPastM, alongLineOver, lateralAt } from '../../sim/lineFollow';
import { advanceRibbonIndex, type RibbonProjection, type TrackRibbon, type TrackSpeedProfile } from '../../sim/racingLine';
import type { DriveInHead } from './driveInHead';

/** Writes the point a driver steers for who has come this far in their head, from where the car is now, and how fast they may go there. */
export type SteerFor = (drive: Readonly<DriveInHead>, out: { x: number; z: number; mostMs: number }) => void;

/** What a driver's way is made of: a place to go to, or a racing line. The ways to choose from lie beside it. */
export interface Course {
  /** What is further along it than this is none of the driver's business yet, m. */
  readonly endM: number;
  /** It is a racing line: see `driveInHead`. */
  readonly onLine: boolean;
  /** The way `sideM` to the right of it, over there `overM` on, and what the ground there costs; null where there is none to drive on. The one the driver `wants` is always there. */
  beside(sideM: number, overM: number, wants: boolean): { ground: number; steerFor: SteerFor } | null;
}

/** Straight to a place. */
export class GoalCourse implements Course {
  public readonly onLine = false;
  public endM = 1;
  private readonly dir = { x: 0, z: 0 };
  private readonly goal = { x: 0, z: 0 };

  /** `ground` says what is under the wheels on the straight way to a place in the world: nothing to drive on, or what it costs. */
  constructor(private readonly from: Readonly<{ x: number; z: number }>, goalX: number, goalZ: number, private readonly ground: (x: number, z: number) => number | null) {
    this.goal = { x: goalX - from.x, z: goalZ - from.z };
    this.endM = flatLength(this.goal.x, this.goal.z) || 1;
    this.dir = { x: this.goal.x / this.endM, z: this.goal.z / this.endM };
  }

  public beside(sideM: number, aimM: number): { ground: number; steerFor: SteerFor } | null {
    const { x: ux, z: uz } = this.dir;
    const [overX, overZ] = sideM === 0 ? [this.goal.x, this.goal.z] : [ux * aimM - uz * sideM, uz * aimM + ux * sideM];
    const overM = sideM === 0 ? this.endM : aimM;
    const ground = sideM === 0 ? 0 : this.ground(this.from.x + overX, this.from.z + overZ);
    if (ground === null) return null;
    const steerFor: SteerFor = (drive, out) => {
      // Past that point it goes straight on, the way to the goal.
      const past = drive.x * ux + drive.z * uz > overM - 2;
      out.x = past ? drive.x + ux * 30 : overX;
      out.z = past ? drive.z + uz * 30 : overZ;
      out.mostMs = Infinity;
    };
    return { ground, steerFor };
  }
}

/** Off the road by less than this, m, a place beside the line is still on it. */
const EDGE_M = 0.05;
/** Where the line ends its driver has yet to pick a way: straight on, for all they know, m. */
const STRAIGHT_ON_M = 30;

/** Along a racing line. Moving over, a driver goes `sideMs` to the side, from `fromM` off the line (and `missM` beside that by now), just as `LinePilot` then drives it. */
export class LineCourse implements Course {
  public readonly onLine = true;
  public readonly endM = Infinity;

  constructor(private readonly from: Readonly<{ x: number; z: number }>, private readonly ribbon: TrackRibbon, private readonly at: Readonly<RibbonProjection>, private readonly fromM: number, private readonly missM: number, private readonly sideMs: number, private readonly speeds: TrackSpeedProfile['targetSpeeds']) {}

  /** Whether the road is wide enough for a place beside the line. */
  public isOnRoad(sideM: number, aheadM: number): boolean {
    const s = this.ribbon.samples[advanceRibbonIndex(this.ribbon, this.at.sampleIndex, aheadM)];
    return Math.abs(lateralAt(s, sideM, false) - s.racingOffsetM - sideM) < EDGE_M;
  }

  public beside(sideM: number, overM: number, wants: boolean): { ground: number; steerFor: SteerFor } | null {
    if (!wants && !this.isOnRoad(sideM, overM)) return null;
    const { ribbon, at, from, fromM, missM, sideMs, speeds } = this;
    const point = alongLineOver(ribbon, at);
    let [sec, lastM, lastMs] = [0, 0, 0];
    const { samples } = ribbon;
    let [i, toNextM] = [at.sampleIndex, samples[at.sampleIndex].s + samples[at.sampleIndex].segLenM - at.s];
    const steerFor: SteerFor = (drive, out) => {
      if (drive.drivenM > lastM) sec += (drive.drivenM - lastM) / Math.max(1, (drive.speedMs + lastMs) / 2);
      [lastM, lastMs] = [drive.drivenM, drive.speedMs];
      while (drive.drivenM > toNextM && (ribbon.closed || i < samples.length - 1)) {
        i = (i + 1) % samples.length;
        toNextM += samples[i].segLenM;
      }
      out.mostMs = speeds[i];
      const offM = overTo(fromM, sideM, sideMs * sec);
      const aheadM = drive.drivenM + aimPastM(drive.speedMs, missM * Math.max(0, 1 - sec));
      if (!ribbon.closed && at.s + aheadM >= ribbon.totalLengthM) {
        out.x = drive.x - Math.sin(drive.headingRad) * STRAIGHT_ON_M;
        out.z = drive.z - Math.cos(drive.headingRad) * STRAIGHT_ON_M;
        return;
      }
      point(aheadM, offM, out);
      out.x -= from.x;
      out.z -= from.z;
    };
    return { ground: 0, steerFor };
  }
}

/** From `a` to `b`, by `mostM` at most. */
export const overTo = (a: number, b: number, mostM: number): number => (Math.abs(b - a) <= mostM ? b : a + Math.sign(b - a) * mostM);
