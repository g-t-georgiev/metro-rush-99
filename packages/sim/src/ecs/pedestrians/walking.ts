import { flatLength, lerp, vec3 } from '../../engine/math';
import type { DynamicPropBody } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { CROSSING_SPEED, mayStartCrossing } from '../../game/crosswalks';
import { computePedestrianAvoidance, crosswalkQueueOffset, pickNextSidewalkSegment, planSidewalkErrand, type SidewalkNetwork } from '../../game/pedestrianRules';
import { PEOPLE_TUNING } from '../../game/content/peopleTuning';
import type { PedestrianBrainComponent } from '../components';
import { fearPace, isAlarmed } from './fear';
import type { Hazard } from './hazards';

/** A next leg starting further away than this gets a leg of its own to walk there. */
const LINK_MIN_M = 0.8;
/** Someone behind their line catches up at most this much faster than they walk, or at an easy stroll. */
const CATCH_UP_PACE = 1.2;
const CATCH_UP_MIN_MS = 1.1;
/** A walker further than this from where they should be stops and walks back to their line. */
const OFF_LINE_M = 2;

/** A pedestrian who stands at the ends of their walk (a crowd) stops for a while there. */
function startPause(ped: PedestrianBrainComponent): void {
  if (ped.pauseMaxSec <= 0) return;
  ped.pauseSeed = (ped.pauseSeed * 1103515245 + 12345) % 2147483648;
  ped.pauseSec = ped.pauseMaxSec * (0.3 + 0.7 * (ped.pauseSeed / 2147483648));
}

/** Everyday walking: along the sidewalks from errand to errand, waiting at the curb, and standing about in a crowd. */
export class PedestrianWalk {
  private readonly queues = new Map<number, number>();
  private readonly nearbyProps: DynamicPropBody[] = [];

  public begin(): void {
    this.queues.clear();
  }

  /** Walks on for so many steps of `stepSec`, to where that many walks of one step would lead. */
  public walk(ped: PedestrianBrainComponent, hazards: readonly Hazard[], steps: number, stepSec: number, elapsedSec: number, city: CitySim | undefined, net: SidewalkNetwork | null, isBlocked?: (x: number, z: number) => boolean): void {
    const dt = steps * stepSec;
    if (ped.pauseSec > 0) {
      this.stand(ped, dt);
      return;
    }
    if (isAlarmed(ped)) this.turnBack(ped);
    const pace = ped.walkSpeed * fearPace(ped) * (ped.waits && !ped.crossing ? PEOPLE_TUNING.groups.waitPace : 1);
    ped.waits = false;
    const segLen = flatLength(ped.homeB.x - ped.homeA.x, ped.homeB.z - ped.homeA.z) || 1;
    // A crosser at the curb waits for the traffic they cross to have a long enough red.
    const atCurb = (ped.walkT <= 0 && ped.walkDir > 0) || (ped.walkT >= 1 && ped.walkDir < 0);
    const waiting = ped.crossing !== null && atCurb && !mayStartCrossing(ped.crossing.node, ped.crossing.span, elapsedSec);
    // Knocked off their line (a dive, a parked car): they walk back to it before going on.
    const offLine = flatLength(lerp(ped.homeA.x, ped.homeB.x, ped.walkT) - ped.position.x, lerp(ped.homeA.z, ped.homeB.z, ped.walkT) - ped.position.z);
    const fromT = ped.walkT;
    if (!waiting && offLine < OFF_LINE_M) ped.walkT += (pace / segLen) * ped.walkDir * dt;
    // At the end they walk to: one knocked off the start of a leg still has it all to walk.
    const arrived = ped.walkDir > 0 ? ped.walkT >= 1 : ped.walkT <= 0;
    // How far the point they follow comes in each step.
    const onX = arrived ? 0 : ((ped.homeB.x - ped.homeA.x) * (ped.walkT - fromT)) / steps;
    const onZ = arrived ? 0 : ((ped.homeB.z - ped.homeA.z) * (ped.walkT - fromT)) / steps;
    if (!waiting && arrived) this.nextLeg(ped, net, isBlocked);
    let targetX = lerp(ped.homeA.x, ped.homeB.x, ped.walkT);
    let targetZ = lerp(ped.homeA.z, ped.homeB.z, ped.walkT);
    if (ped.crossing !== null && waiting) {
      // Several waiting at a red light stand in neat rows at the curb.
      const curbPt = ped.walkT >= 1 ? ped.homeB : ped.homeA;
      const { node, span } = ped.crossing;
      const atEndB = flatLength(curbPt.x - span.b.x, curbPt.z - span.b.z) < flatLength(curbPt.x - span.a.x, curbPt.z - span.a.z);
      const key = node.id * 2 + (atEndB ? 1 : 0);
      const slot = this.queues.get(key) ?? 0;
      this.queues.set(key, slot + 1);
      const row = crosswalkQueueOffset(span, atEndB, slot);
      targetX += row.ox;
      targetZ += row.oz;
    } else if (!waiting) {
      // Round stopped vehicles and street props.
      const props = city?.propGrid ? city.propGrid.query(ped.position.x, ped.position.z, 3.0, this.nearbyProps) : undefined;
      const avoid = computePedestrianAvoidance(ped.position.x, ped.position.z, hazards, hazards.length, props);
      targetX += avoid.sx * 0.85;
      targetZ += avoid.sz * 0.85;
    }
    // Capped per step, so nobody slides across a block after a corner or a dive.
    const mostM = Math.max(pace * CATCH_UP_PACE, CATCH_UP_MIN_MS) * stepSec;
    for (let left = steps - 1; left >= 0; left--) {
      const dx = targetX - onX * left - ped.position.x;
      const dz = targetZ - onZ * left - ped.position.z;
      const far = flatLength(dx, dz);
      if (far <= 0.001) continue;
      const move = Math.min(far * Math.min(1, 4 * stepSec), mostM);
      ped.position.x += (dx / far) * move;
      ped.position.z += (dz / far) * move;
    }
    if (ped.hopTimer <= 0) ped.headingRad = Math.atan2(-(ped.homeB.x - ped.homeA.x) * ped.walkDir, -(ped.homeB.z - ped.homeA.z) * ped.walkDir);
  }

  /** Standing about: facing what the crowd looks at, or what scared them. */
  private stand(ped: PedestrianBrainComponent, dt: number): void {
    ped.pauseSec = Math.max(0, ped.pauseSec - dt);
    const at = isAlarmed(ped) ? ped.scare : ped.facing;
    if (!at) return;
    const turn = Math.atan2(-(at.x - ped.position.x), -(at.z - ped.position.z)) - ped.headingRad;
    ped.headingRad += Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, 3 * dt);
  }

  /** A walker whose way leads towards what scared them goes back the way they came, once per fright. Never on a crossing. */
  private turnBack(ped: PedestrianBrainComponent): void {
    if (ped.turnedBack || ped.crossing || ped.pauseMaxSec > 0 || ped.walkT <= 0 || ped.walkT >= 1) return;
    ped.turnedBack = true;
    const ahead = ((ped.homeB.x - ped.homeA.x) * (ped.scare.x - ped.position.x) + (ped.homeB.z - ped.homeA.z) * (ped.scare.z - ped.position.z)) * ped.walkDir;
    if (ahead <= 0) return;
    ped.walkDir = -ped.walkDir;
    ped.errandQueue.length = 0;
  }

  private nextLeg(ped: PedestrianBrainComponent, net: SidewalkNetwork | null, isBlocked?: (x: number, z: number) => boolean): void {
    const atB = ped.walkT >= 1;
    const end = atB ? ped.homeB : ped.homeA;
    const stands = ped.pauseMaxSec > 0;
    const next = !stands && net ? this.pickLeg(ped, net, end, isBlocked) : undefined;
    if (!next) {
      // Nowhere to go on to, or only shuffling about: back again.
      ped.walkT = atB ? 1 : 0;
      ped.walkDir = atB ? -1 : 1;
      startPause(ped);
      return;
    }
    if (flatLength(next.ax - end.x, next.az - end.z) > LINK_MIN_M) {
      // Walk over to where the next leg starts first, rather than cutting the corner through the road.
      ped.errandQueue.unshift(next);
      vec3.copy(ped.homeA, end);
      vec3.set(ped.homeB, next.ax, 0, next.az);
      ped.crossing = null;
      ped.walkSpeed = ped.baseWalkSpeed;
    } else {
      vec3.set(ped.homeA, next.ax, 0, next.az);
      vec3.set(ped.homeB, next.bx, 0, next.bz);
      ped.routeSegKey = next.segKey;
      ped.crossing = next.crossing;
      ped.walkSpeed = next.crossing ? CROSSING_SPEED : ped.baseWalkSpeed;
    }
    ped.walkT = 0;
    ped.walkDir = 1;
  }

  /** The next leg of the errand they are on, or the first of a new one. */
  private pickLeg(ped: PedestrianBrainComponent, net: SidewalkNetwork, end: { x: number; z: number }, isBlocked?: (x: number, z: number) => boolean) {
    ped.pauseSeed = (ped.pauseSeed * 1103515245 + 12345) % 2147483648;
    const queued = ped.errandQueue.shift();
    if (queued && !(isBlocked && (isBlocked(queued.ax, queued.az) || isBlocked(queued.bx, queued.bz)))) return queued;
    ped.errandQueue.length = 0;
    const errand = planSidewalkErrand(net, end.x, end.z, ped.routeSegKey, ped.pauseSeed, isBlocked);
    const first = errand.shift();
    if (!first) return pickNextSidewalkSegment(net, end.x, end.z, ped.routeSegKey, ped.pauseSeed, isBlocked) ?? undefined;
    ped.errandQueue.push(...errand);
    return first;
  }
}
