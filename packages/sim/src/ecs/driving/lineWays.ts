import { clamp, flatLength } from '../../engine/math';
import type { AgentPhysicsBody } from '../../engine/physics';
import { RACER_TUNING } from '../../game/content/racerTuning';
import type { RibbonProjection, TrackRibbon, TrackSpeedProfile } from '../../sim/racingLine';
import { placesBesideCars } from '../../sim/linePass';
import type { KinematicBodyComponent } from '../components';
import type { CarAbout } from '../lookAhead';
import type { BoxedCar } from '../rivals/standoff';
import { LineCourse, overTo } from './courses';
import type { DrivenCar } from './driveInHead';
import { WayChooser, type WayQuestion } from './wayChooser';

const { ways: RULES } = RACER_TUNING;
const { tight: TIGHT } = RULES;
const TIGHT_RULES = { ...RULES, roomM: TIGHT.roomM, lookSec: TIGHT.lookSec, stepSec: TIGHT.stepSec };

/** What a driver on a racing line found when it last looked. */
export interface LineWayMemory {
  /** How far to the right of the line it is on its way to now, m. */
  currentLateralOffsetM: number;
  /** Steps until it looks again; below 0 before the first look. */
  wayInSteps: number;
  /** The place it chose, m to the right of the line, and for how much longer it stays there while that is free, s; `wayAside` is false where that is the place it wants anyway. */
  waySideM: number;
  wayHoldSec: number;
  wayAside: boolean;
  /** No faster than this, m/s, and whether nothing is on that way. */
  wayLimitMs: number;
  wayClear: boolean;
}

/** One driver's place on its line, and what it wants there. */
export interface LineQuestion {
  id: number;
  ribbon: TrackRibbon;
  at: Readonly<RibbonProjection>;
  /** How far to the right of the line it is, and would like to be, m. */
  offLineM: number;
  wantedM: number;
  /** What the line allows at each of its samples, and how fast it may go at most besides, m/s. */
  speeds: TrackSpeedProfile['targetSpeeds'];
  speedMs: number;
  cornerMs2: number;
  /** Times the room it leaves others. */
  room: number;
  /** With no way free it pushes past the player's car. */
  shoves: boolean;
}

/** Cars further apart in height than this, what the line climbs in between left out, are on different roads, m. */
const LEVEL_M = 2.5;
/** Who is further back than this minds us, not we them, m. */
const BEHIND_M = 3;
/** Less than this off the place it wants is there, m. */
const THERE_M = 0.2;
/** It looks as far as one this fast at least, m/s. */
const SETS_OFF_MS = 6;
const ROOM_M = 8;
/** It looks for gaps beside the cars this far ahead, m. */
const GAPS_M = 60;
/** The player's car in the lists of cars. */
const PLAYER_ID = -1;

/** Chooses a racing driver's place beside its line by the best way there (`WayChooser`), as `PoliceWays` does for a cop, and takes it over there. */
export class LineWays {
  private readonly chooser = new WayChooser();
  private readonly cars: CarAbout[] = [];

  /** One step: moves it on toward its place, and looks for a better one now and then. */
  public choose(d: LineWayMemory, kin: Readonly<KinematicBodyComponent>, q: Readonly<LineQuestion>, all: readonly Readonly<BoxedCar>[], dt: number): void {
    d.wayHoldSec = Math.max(0, d.wayHoldSec - dt);
    if (d.wayInSteps < 0) d.wayInSteps = q.id % RULES.everySteps;
    if (d.wayInSteps-- <= 0) {
      const { body } = kin;
      const around = this.around(body, q, all);
      const kept = d.wayAside ? d.waySideM : q.wantedM;
      const speedMs = flatLength(body.velocity.x, body.velocity.z);
      // The faster it is, the more room it leaves.
      const room = (q.room * (RULES.roomM + speedMs * RULES.roomSec)) / RULES.roomM;
      const question: WayQuestion = {
        car: kin.vehicle ?? standIn(body),
        course: new LineCourse(body.position, q.ribbon, q.at, d.currentLateralOffsetM, q.offLineM - d.currentLateralOffsetM, RULES.sideMs, q.speeds),
        wantedM: q.wantedM,
        speedMs: q.speedMs,
        cornerAccel: q.cornerMs2,
        cars: around,
        player: null,
        contact: 'ignore',
        posts: [],
        postShare: 1,
        roomShare: room,
        people: [],
        // The line and the road beside it are clear of walls already (`RoadCorridor`).
        open: () => true,
        keptM: kept,
        hold: d.wayHoldSec > 0,
        gapsM: placesBesideCars(q.ribbon, q.at, GAPS_M, around, body.halfWidth ?? 1, RULES.roomM * room),
      };
      let way = this.chooser.choose(question, RULES);
      if (!way.clear && speedMs < TIGHT.ms * 2) {
        const { sideM, limitMs } = way;
        way = this.chooser.choose({
          ...question,
          speedMs: Math.min(q.speedMs, TIGHT.ms),
          roomShare: 1,
          hold: false,
          gapsM: placesBesideCars(q.ribbon, q.at, GAPS_M, around, body.halfWidth ?? 1, TIGHT.roomM),
        }, TIGHT_RULES);
        way = way.clear ? { ...way, limitMs: TIGHT.ms } : { ...way, sideM, limitMs };
      }
      if (!way.clear && q.shoves) way = this.chooser.choose({ ...question, cars: this.around(body, q, all.filter((o) => o.id !== PLAYER_ID)) }, RULES);
      d.wayAside = Math.abs(way.sideM - q.wantedM) > THERE_M;
      if (d.wayAside && Math.abs(way.sideM - kept) > THERE_M) d.wayHoldSec = RULES.holdSec;
      d.wayInSteps = (way.clear && !d.wayAside ? RULES.calmSteps : RULES.everySteps) - 1;
      [d.waySideM, d.wayLimitMs, d.wayClear] = [way.sideM, way.limitMs, way.clear];
    }
    d.currentLateralOffsetM = overTo(d.currentLateralOffsetM, d.wayAside ? d.waySideM : q.wantedM, RULES.sideMs * dt);
  }

  /** The cars it could meet on its line in the time it looks ahead. */
  private around({ position: { x, y, z }, velocity, headingRad }: Readonly<AgentPhysicsBody>, { id, ribbon, at }: Readonly<LineQuestion>, all: readonly Readonly<BoxedCar>[]): readonly CarAbout[] {
    const { lookSec } = RULES;
    const ownMs = Math.max(SETS_OFF_MS, flatLength(velocity.x, velocity.z));
    const [fx, fz] = [-Math.sin(headingRad), -Math.cos(headingRad)];
    const here = ribbon.samples[at.sampleIndex];
    this.cars.length = 0;
    for (const o of all) {
      if (o.id === id) continue;
      const [dx, dz] = [o.x - x, o.z - z];
      const reachM = (ownMs + flatLength(o.vx, o.vz)) * lookSec + ROOM_M;
      const ahead = dx * fx + dz * fz;
      if (Math.abs(dx) > reachM || Math.abs(dz) > reachM || ahead < -BEHIND_M) continue;
      // On a ramp a car ahead is higher or lower, and yet on the same road.
      const climbM = here.y === undefined ? 0 : (ribbon.samples[clampIndex(ribbon, at.sampleIndex, ahead)].y ?? here.y) - here.y;
      if (Math.abs(o.y - y - climbM) > LEVEL_M) continue;
      this.cars.push({ x: o.x, y, z: o.z, headingRad: o.headingRad, halfWidth: o.halfWidth, halfLength: o.halfLength, vx: o.vx, vz: o.vz });
    }
    return this.cars;
  }
}

/** The line's sample so far ahead, near enough: its samples are a few metres apart each. */
function clampIndex({ samples, closed }: TrackRibbon, from: number, aheadM: number): number {
  const i = from + Math.round(Math.max(0, aheadM) / Math.max(1, samples[from].segLenM));
  return closed ? i % samples.length : clamp(i, 0, samples.length - 1);
}

/** A body without a car of its own, as one: far from the player, where nobody has physics. */
function standIn({ position, velocity, headingRad, halfWidth = 1, halfLength = 2.2 }: Readonly<AgentPhysicsBody>): DrivenCar {
  return {
    position,
    velocity,
    rotation: { x: 0, y: Math.sin(headingRad / 2), z: 0, w: Math.cos(headingRad / 2) },
    angularVelocity: { x: 0, y: 0, z: 0 },
    forwardSpeedMs: -Math.sin(headingRad) * velocity.x - Math.cos(headingRad) * velocity.z,
    config: { halfWidth, halfLength, topSpeedMs: TOP_MS },
  };
}
/** What a car's lock at speed goes by, where it has none of its own, m/s. */
const TOP_MS = 50;
