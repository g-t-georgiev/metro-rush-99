import { runKey } from '../../game/mission/stages';
import { createRng, DEFAULT_DIFFICULTY } from '@metro/content';
import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { clamp, lerp } from '../../engine/math';
import type { AgentPhysicsBody, StaticCollider } from '../../engine/physics';
import type { CitySim } from '../../game/citySim';
import { difficultyLevel } from '../../game/content/difficulty';
import type { DifficultyTier } from '../../game/missions';
import { racePaceOf, paceAt } from '../../game/content/racerCharacters';
import { advanceGates, courseDistance, courseLength, gatesPassed, type RaceCourse } from '../../game/raceGates';
import { lineOfSightClear, planRoadRoute } from '../../game/roadRoute';
import { ribbonTurnSignal, turnSignalAhead } from '../../game/trafficRules';
import { computeAdaptivePacing } from '../../sim/adaptivePacing';
import { vehicleHeading } from '../../sim/aiDriver';
import { evaluateRibbonOvertake } from '../../sim/overtakeAvoidance';
import { aimAheadM, aimOnLine, lateralAt, lineSpeed } from '../../sim/lineFollow';
import { behindOnLine, type LineDriver } from '../../sim/linePass';
import { legsDriven, raceLine } from '../../sim/raceLine';
import { RoadCorridor } from '../../sim/roadCorridor';
import {
  advanceRibbonIndex,
  buildTrackRibbon,
  corridorFractionToOffset,
  projectOntoRibbon,
  sampleCorridorPoint,
  sightedRibbonIndex,
  solveMissionRibbon,
  solveSpeedProfileInto,
  type RibbonProjection,
  type TrackRibbon,
  type TrackRibbonOptions,
  type TrackSpeedProfile,
} from '../../sim/racingLine';
import { crossesWater, leavesUnseen, RIVAL_REPLAN_DISTANCE, RIVAL_WAYPOINT_RADIUS, waypointRadius } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PedestrianBrainComponent, PlayerVehicleComponent, RivalBrainComponent, SteeringComponent } from '../components';
import { RACER_TUNING } from '../../game/content/racerTuning';
import { CityResource, MissionResource } from '../resources';
import { noteDetour, noteGain, RivalRecovery } from './rivalRecovery';
import { BendSlips } from './bendSlips';
import { type BoxedCar as RaceCar, keepStandoff } from './standoff';
import { oncomingLimit, type OnLine, turnQueueLimit } from './raceManners';
import { RouteKeeper } from '../routeKeeper';
import { RivalWayRound } from './wayRound';
import { walkerNear } from '../walkersNear';

/** Rivals aim a little wide of a gate's middle; and further than this in a step is a reset, not driving. */
const RIVAL_GATES = { slackM: 3.5, anyWay: true, inOrder: true };
const RIVAL_JUMP_M = 6;
/** The race line's points are this far apart, m. */
const LINE_STEP_M = 5;
/** A loop at a gate begins at most this far before it, and in one a car gets on by this much at a time, m. */
const LOOP_BACK_M = 120;
const LOOP_ON_M = 20;
const { race: RACE, line: LINE, standing: STANDING, rollOut: ROLL_OUT, route: ROUTE } = RACER_TUNING;
/** However tight the corner, a rival aims at least this far ahead. */
const RIVAL_AIM_MIN_M = 9;

function surfaceFrictionFromCity(city: CitySim, x: number, z: number): number {
  if (!city.getSurfaceAt) return 1.0;
  const surf = city.getSurfaceAt(x, z);
  if (surf === 'sidewalk') return 0.92;
  if (surf === 'grass') return 0.62;
  if (surf === 'water') return 0.35;
  return 1.0;
}


/** The line's sample nearest each gate, counted on over the laps, looking on from the gate before, as the line may come by a place twice. */
function samplesAtGates(ribbon: TrackRibbon, course: RaceCourse): number[] {
  const { samples } = ribbon;
  let from = 0;
  return legsDriven(course).map((_, i) => {
    const g = course.gates[i % course.gates.length];
    let best = -1;
    let bestDist = Infinity;
    for (let k = from; k < samples.length; k++) {
      const d = Math.hypot(samples[k].cx - g.x, samples[k].cz - g.z);
      if (d < bestDist && d < g.radius + g.reachM + 10) {
        best = k;
        bestDist = d;
      } else if (best >= 0 && d > bestDist + 20) break;
    }
    if (best >= 0) from = best;
    return from;
  });
}

export class RivalRaceSystem extends System {
  public readonly name = 'RivalRaceSystem';
  public difficulty: DifficultyTier = DEFAULT_DIFFICULTY;
  /** Which bends they get wrong; seeded, so races repeat. */
  public random: () => number = createRng(1);
  /** Off during an online race: the other cars are people, not AI. */
  public enabled = true;

  private ribbonCity: CitySim | null = null;
  private ribbonMissionId = '';
  private ribbonCircuitActive = false;
  private cachedRibbon: TrackRibbon | null = null;
  /** On an open race, the line's sample at each gate; empty on a circuit. */
  private gateSamples: number[] = [];
  /** The first sample a car can be at once through each gate: the same, or where the loop round it begins. */
  private passedSamples: number[] = [];
  /** How many have finished this race. */
  private parked = 0;

  private readonly aim = { x: 0, z: 0 };
  private readonly losScratch: StaticCollider[] = [];
  private readonly raceObstacles: RaceCar[] = [];
  /** Those that do not stand: a car that does is `RivalWayRound`'s alone. Two minds about its side would steer straight into it. */
  private readonly goingObstacles: RaceCar[] = [];
  private readonly raceObstaclePool: RaceCar[] = [];
  private readonly wayRound = new RivalWayRound();
  private readonly slips = new BendSlips();
  private readonly ways = new RouteKeeper();
  /** The rivals still racing on an open line, by entity. */
  private readonly onLine = new Map<number, OnLine>();
  /** Brings those who got stuck back to the line, unseen. */
  public readonly recovery = new RivalRecovery();
  private courseM = 0;
  private readonly speedProfiles = new Map<number, TrackSpeedProfile>();

  private getOrBuildRibbon(city: CitySim, mission: ReturnType<MissionResource['manager']['getCurrentMission']>, course: RaceCourse): TrackRibbon | null {
    const circuitActive = Boolean(city.circuitActive);
    if (
      this.cachedRibbon &&
      this.ribbonCity === city &&
      this.ribbonMissionId === runKey(mission) &&
      this.ribbonCircuitActive === circuitActive
    ) {
      return this.cachedRibbon;
    }
    this.ribbonCity = city;
    this.ribbonMissionId = runKey(mission);
    this.ribbonCircuitActive = circuitActive;
    if (!city.roadGraph || city.roadGraph.nodes.length === 0 || mission.checkpoints.length === 0) {
      this.cachedRibbon = null;
      return null;
    }
    const closed = mission.kind === 'circuit';
    const corridor = new RoadCorridor(city, LINE.besideM);
    const options: TrackRibbonOptions = {
      closed,
      roadGraph: city.roadGraph,
      spatialGrid: city.spatialGrid,
      stepM: LINE_STEP_M,
      getSurfaceGrip: (x, z) => surfaceFrictionFromCity(city, x, z),
      roomAt: (x, z, tx, tz, halfStepM) => corridor.roomAt(x, z, tx, tz, halfStepM),
    };
    let loops: ReadonlyMap<number, { x: number; z: number }> = new Map();
    if (closed) this.cachedRibbon = solveMissionRibbon(city.roadGraph, mission.spawn, mission.checkpoints, options);
    else {
      // An open race's line starts at the grid, like the course: one that began at the first junction could be too far off to follow.
      const line = raceLine(city, course);
      loops = line.loopStarts;
      this.cachedRibbon = buildTrackRibbon(line.points, { ...options, halfWidthAt: line.halfWidthAt });
    }
    const { samples } = this.cachedRibbon;
    this.gateSamples = closed ? [] : samplesAtGates(this.cachedRibbon, course);
    this.passedSamples = this.gateSamples.map((at, gate) => {
      const start = loops.get(gate);
      if (!start) return at;
      const off = (i: number) => Math.hypot(samples[i].cx - start.x, samples[i].cz - start.z);
      let best = at;
      for (let i = at; i >= 0 && at - i < LOOP_BACK_M / LINE_STEP_M; i--) if (off(i) < off(best)) best = i;
      return best;
    });
    return this.cachedRibbon;
  }

  private collectDynamicObstacles(world: ECSWorld, player: PlayerVehicleComponent['vehicle']): void {
    const out = this.raceObstacles;
    const pool = this.raceObstaclePool;
    out.length = 0;

    const pushObs = (
      id: number,
      x: number,
      y: number,
      z: number,
      vx: number,
      vz: number,
      radius: number,
      headingRad: number,
      halfLength: number,
      halfWidth: number,
    ) => {
      let o = pool[out.length];
      if (!o) {
        o = { id: 0, x: 0, y: 0, z: 0, vx: 0, vz: 0, radius: 1.8, headingRad: 0, halfLength: 0, halfWidth: 0 };
        pool.push(o);
      }
      o.id = id;
      o.x = x;
      o.y = y;
      o.z = z;
      o.vx = vx;
      o.vz = vz;
      o.radius = radius;
      o.headingRad = headingRad;
      o.halfLength = halfLength;
      o.halfWidth = halfWidth;
      out.push(o);
    };

    const pRadius = Math.max(1.5, (player.config.halfLength + player.config.halfWidth) * 0.52);
    pushObs(
      -1,
      player.position.x,
      player.position.y,
      player.position.z,
      player.velocity.x,
      player.velocity.z,
      pRadius,
      vehicleHeading(player),
      player.config.halfLength,
      player.config.halfWidth,
    );

    this.wayRound.begin();
    this.goingObstacles.length = 0;
    if (!this.wayRound.mind(out[0])) this.goingObstacles.push(out[0]);
    const vehicles = world.query(KinematicBodyComponent, SteeringComponent, ActiveComponent);
    for (let i = 0; i < vehicles.length; i++) {
      const id = vehicles[i];
      if (!world.requireComponent(id, ActiveComponent).active) continue;
      if (world.hasComponent(id, PedestrianBrainComponent)) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      pushObs(
        id,
        body.position.x,
        body.position.y,
        body.position.z,
        body.velocity.x,
        body.velocity.z,
        body.radius,
        body.headingRad,
        body.halfLength ?? body.radius * 1.15,
        body.halfWidth ?? body.radius * 0.56,
      );
      // Rivals still racing slow down for a turn or wait on the grid: those are passed, not gone round.
      const latest = out[out.length - 1];
      const racing = world.getComponent(id, RivalBrainComponent)?.finished === false;
      if (racing || !this.wayRound.mind(latest)) this.goingObstacles.push(latest);
    }
  }

  /** Whether another car on the course sits close behind this one. */
  private pressed(id: number, body: Readonly<AgentPhysicsBody>): boolean {
    const [fx, fz] = [-Math.sin(body.headingRad), -Math.cos(body.headingRad)];
    return this.goingObstacles.some((o) => {
      const [dx, dz] = [o.x - body.position.x, o.z - body.position.z];
      const behind = -(dx * fx + dz * fz);
      return o.id !== id && behind > 0 && behind < RACE.slip.pressedM && Math.abs(-dx * fz + dz * fx) < 4 && Math.abs(o.y - body.position.y) < 2.5;
    });
  }

  private isVisibleToPlayer(city: CitySim, px: number, pz: number, ax: number, az: number): boolean {
    const dist = Math.hypot(ax - px, az - pz);
    if (dist > 165) return false;
    if (!city.spatialGrid) return dist <= 120;
    this.losScratch.length = 0;
    const cols = city.spatialGrid.queryRadius((px + ax) * 0.5, (pz + az) * 0.5, dist * 0.5 + 4, this.losScratch);
    return lineOfSightClear(cols, px, pz, ax, az);
  }

  /** Works out the racing line of the mission just chosen, so its first step does not have to. */
  public prepare(city: CitySim, manager: MissionResource['manager']): void {
    const mission = manager.getCurrentMission();
    if (this.enabled && mission.hasRivals && mission.checkpoints.length > 0) this.getOrBuildRibbon(city, mission, manager.course);
  }

  public update(world: ECSWorld, ctx?: SystemContext): void {
    const dt = ctx?.dt ?? 1 / 60;
    const missionRes = world.getResource(MissionResource);
    const city = world.getResource(CityResource)?.city;
    const graph = city?.roadGraph;
    const players = world.query(PlayerVehicleComponent);
    if (!missionRes || players.length === 0) return;

    const { vehicle: player } = world.requireComponent(players[0], PlayerVehicleComponent);
    const { manager } = missionRes;

    const mission = manager.getCurrentMission();
    const rivals = world.query(RivalBrainComponent, KinematicBodyComponent, SteeringComponent, ActiveComponent);

    if (!this.enabled || !mission.hasRivals || mission.checkpoints.length === 0) {
      for (let i = 0; i < rivals.length; i++) {
        world.requireComponent(rivals[i], ActiveComponent).active = false;
      }
      manager.setRaceStandings(1, 1);
      return;
    }

    const { course } = manager;
    const hud = manager.getHudState(player.position, { x: 0, y: 0, z: -1 });
    const playerDist = manager.playerCourseDistance(player.position);

    const ribbon = city ? this.getOrBuildRibbon(city, mission, course) : null;
    const useRibbon = Boolean(ribbon && ribbon.samples.length >= 4 && ribbon.totalLengthM > 15);

    this.courseM = courseLength(course);
    if (useRibbon) {
      this.collectDynamicObstacles(world, player);
    }

    const packLanes = [-0.36, 0.36, -0.65, 0.65, 0] as const;
    let racing = 0;
    let aheadCount = 0;
    this.onLine.clear();
    for (const id of rivals) {
      const r = world.requireComponent(id, RivalBrainComponent);
      const at = ribbon?.samples[r.ribbonSampleHint];
      if (!at || r.finished || r.detour || !world.requireComponent(id, ActiveComponent).active) continue;
      const { velocity } = world.requireComponent(id, KinematicBodyComponent).body;
      this.onLine.set(id, { s: at.s, speedMs: Math.hypot(velocity.x, velocity.z) });
    }
    this.parked = rivals.filter((id) => world.requireComponent(id, RivalBrainComponent).parkAtM !== null).length;

    for (let i = 0; i < rivals.length; i++) {
      const id = rivals[i];
      const r = world.requireComponent(id, RivalBrainComponent);
      const steer = world.requireComponent(id, SteeringComponent);
      if (leavesUnseen(world, city, manager, id, player.position, this.losScratch)) {
        steer.stop();
        continue;
      }
      if (!r.racesIn(mission.carClass, mission.setup?.opponents)) {
        world.requireComponent(id, ActiveComponent).active = false;
        steer.stop();
        continue;
      }
      racing++;
      if (r.laneSlotFraction === 0 && racing > 1) {
        r.laneSlotFraction = packLanes[(racing - 1) % packLanes.length];
      }

      const kin = world.requireComponent(id, KinematicBodyComponent);
      const { body } = kin;
      world.requireComponent(id, ActiveComponent).active = true;
      steer.stop();

      if (!r.finished && hud.status === 'active') {
        const at = { x: body.position.x, z: body.position.z };
        const from = r.lastAt && Math.hypot(at.x - r.lastAt.x, at.z - r.lastAt.z) < RIVAL_JUMP_M ? r.lastAt : at;
        r.lastAt = at;
        // Pushed past a gate they turn back for it, so rivals may take one from either side.
        advanceGates(course, r, from.x, from.z, at.x, at.z, hud.elapsedSec, hud.elapsedSec + dt, RIVAL_GATES);
        if (!r.finished) {
          const target = mission.checkpoints[r.checkpointIndex];
          if (target) {
            const speedNow = Math.hypot(body.velocity.x, body.velocity.z);
            const pace = racePaceOf(r.character, difficultyLevel(this.difficulty).rivals);
            const doneM = courseDistance(course, r, body.position.x, body.position.z, body.position.y);
            // Some start fast and tire, some the other way round.
            const form = paceAt(r.character, doneM / Math.max(1, this.courseM));
            const baseTopSpeed = r.baseSpeed * pace.topSpeedFactor * form;
            // What the weather leaves of their tires' grip.
            const wet = kin.vehicle?.weatherGripMultiplier ?? 1;
            const cornerMs2 = RACE.cornerMs2 * wet;
            let steeredViaRibbon = false;

            if (city && useRibbon && ribbon) {
              // Where the road turns back at a gate, the way in is as near as the way out: the gate passed last settles which.
              const gate = gatesPassed(course, r);
              const passedAt = gate > 0 ? (this.passedSamples[gate - 1] ?? 0) : 0;
              // And round the loop it goes bit by bit, not across to the way out.
              const inLoop = gate > 0 && passedAt < this.gateSamples[gate - 1] && r.ribbonSampleHint <= this.gateSamples[gate - 1];
              const proj = projectOntoRibbon(ribbon, body.position.x, body.position.z, r.ribbonSampleHint, passedAt, inLoop ? Math.max(passedAt, r.ribbonSampleHint) + Math.round(LOOP_ON_M / LINE_STEP_M) : this.gateSamples[gate]);
              r.ribbonSampleHint = proj.sampleIndex;
              noteGain(r, doneM, dt);
              if (!ribbon.closed && this.recovery.update(world, city, id, r, ribbon, passedAt, player.position)) continue;

              if (!ribbon.closed && this.takeDetour(city, id, r, kin, steer, target, proj, ribbon, { topMs: baseTopSpeed, speedNow, cornerMs2 }, dt)) continue;

              if (proj.distSq <= 75 * 75) {
                const gapMeters = playerDist - doneM;
                const visible = this.isVisibleToPlayer(
                  city,
                  player.position.x,
                  player.position.z,
                  body.position.x,
                  body.position.z,
                );
                r.visibleToPlayer = visible;

                const pacing = computeAdaptivePacing({
                  gapMeters,
                  visibleToPlayer: visible,
                  pace,
                  referenceSpeedMs: speedNow,
                });
                r.hiddenBoostActive = pacing.hiddenEngineBoost > 1.005 || pacing.hiddenGripBoost > 1.005;

                const existingProf = this.speedProfiles.get(id);
                const prof = solveSpeedProfileInto(
                  ribbon,
                  {
                    topSpeedMs: baseTopSpeed * pacing.topSpeedScale * (kin.vehicle?.pull.topSpeed ?? 1),
                    mu: RACE.grip * wet,
                    brakeDecelMs2: RACE.brakeMs2 * wet,
                    corneringConfidence: Math.min(RACE.mostCornering, pacing.corneringConfidence * form),
                    brakingMargin: pacing.brakingMargin,
                  },
                  existingProf,
                );
                if (!existingProf) this.speedProfiles.set(id, prof);

                const lookAheadM = clamp(24 + speedNow * 0.85, 22, 46);
                const lookIdx = advanceRibbonIndex(ribbon, proj.sampleIndex, lookAheadM);
                const afterIdx = advanceRibbonIndex(ribbon, lookIdx, 24);
                const curSample = ribbon.samples[proj.sampleIndex];
                const lookSample = ribbon.samples[lookIdx];

                // Hold staggered pack corridors when racing closely; settle onto racing apex when clear.
                let nearestRacerDist = Math.hypot(player.position.x - body.position.x, player.position.z - body.position.z);
                for (let j = 0; j < rivals.length; j++) {
                  const otherId = rivals[j];
                  if (otherId === id || !world.requireComponent(otherId, ActiveComponent).active) continue;
                  const ob = world.requireComponent(otherId, KinematicBodyComponent).body;
                  const d = Math.hypot(ob.position.x - body.position.x, ob.position.z - body.position.z);
                  if (d < nearestRacerDist) nearestRacerDist = d;
                }
                const packBlend = clamp(1 - nearestRacerDist / RACE.packM, 0, 1);
                const turn = this.turnBackAt(ribbon, gate);
                this.onLine.set(id, { s: proj.s, speedMs: speedNow });
                const queueMs = turn ? turnQueueLimit({ s: proj.s, speedMs: speedNow }, turn.startM, turn.endM, this.othersOnLine(id)) : Infinity;
                const slotOffset = corridorFractionToOffset(lookSample, r.laneSlotFraction);
                // Everyone keeps to the line itself; what they decide is only how far off it to go.
                const lineAheadM = lateralAt(lookSample, 0, true);
                const lineOffsetM = lerp(lineAheadM, slotOffset, packBlend * RACE.packShare);

                const ribbonSpeed = lineSpeed(ribbon, prof, proj, speedNow);

                const bend = this.slips.update(
                  r,
                  { atM: curSample.s, speedMs: speedNow, allowedMs: Math.min(prof.targetSpeeds[lookIdx], prof.targetSpeeds[afterIdx]), pressed: this.pressed(id, body) },
                  RACE.slip,
                  this.random,
                  dt,
                );
                // To the right of the line is positive, and so is a bend to the right.
                const wantedOffsetM = lineOffsetM - Math.sign(lookSample.curvatureSigned) * bend.wideM;
                const driver: LineDriver = {
                  y: body.position.y,
                  speedMs: speedNow,
                  halfWidth: body.halfWidth ?? 1,
                  halfLength: body.halfLength ?? 2.2,
                  offLineM: proj.lateralOffsetM - lateralAt(curSample, 0, true),
                  sideM: r.currentLateralOffsetM,
                  wantedM: wantedOffsetM - lineAheadM,
                };
                const stands = this.wayRound.onLine(ribbon, proj, driver);
                const behindMs = behindOnLine(ribbon, proj, driver, id, this.goingObstacles, RACE.brakeMs2 * wet);
                const preferredOffsetM = stands ? lineAheadM + stands.offLineM : wantedOffsetM;

                const decision = evaluateRibbonOvertake({
                  selfId: id,
                  x: body.position.x,
                  y: body.position.y,
                  z: body.position.z,
                  vx: body.velocity.x,
                  vz: body.velocity.z,
                  headingRad: body.headingRad,
                  preferredOffsetM,
                  currentOffsetM: lineAheadM + r.currentLateralOffsetM,
                  sample: curSample,
                  targetSpeedMs: Math.min(ribbonSpeed * bend.speed, bend.limitMs),
                  aggression: pacing.aggressionScale,
                  room: r.character.race.room,
                  // A driver who has just missed the bend closes no door.
                  defends: r.slipSec > 0 ? 0 : r.character.race.defends,
                  obstacles: this.goingObstacles,
                  sideMs: stands ? STANDING.pass.sideMs : undefined,
                  dt,
                });

                r.currentLateralOffsetM = decision.lateralOffsetM - lineAheadM;
                r.overtaking = decision.overtaking;
                r.drafting = decision.drafting;
                r.defending = decision.defending;

                const missM = proj.lateralOffsetM - lateralAt(curSample, r.currentLateralOffsetM, false);
                const aheadM = aimAheadM(speedNow, missM);
                const aimPt = this.aim;
                const beside = aimOnLine(ribbon, proj, aheadM, r.currentLateralOffsetM, false, aimPt);
                if (beside && walkerNear(world, aimPt.x, aimPt.z, LINE.walkerM)) aimOnLine(ribbon, proj, aheadM, r.currentLateralOffsetM, true, aimPt);
                // Right in front of it there is no more line to follow: round it as it stands.
                const round = stands && speedNow > STANDING.belowMs ? null : this.wayRound.past(city, r, kin, aimPt);
                if (!round) r.passM = 0;
                const { x, z } = round ?? aimPt;
                const comingMs = oncomingLimit(id, { ...body.position, speedMs: speedNow, halfLength: body.halfLength ?? 2.2, halfWidth: body.halfWidth ?? 1 }, { x, z }, this.goingObstacles);
                const goMs = Math.min(decision.targetSpeedMs, stands?.limitMs ?? Infinity, round?.limitMs ?? Infinity, behindMs, queueMs, comingMs);
                const holdMs2 = cornerMs2 * Math.min(RACE.mostCornering, pacing.corneringConfidence * form);
                if (round) steer.seek(x, z, goMs, 3.6, holdMs2);
                else steer.follow(x, z, goMs, 3.6, holdMs2);
                if (keepStandoff(id, kin, r, this.raceObstacles, r.passM !== 0, dt)) steer.targetSpeed = 0;
                steer.signal = ribbonTurnSignal(ribbon, proj.sampleIndex);
                steer.setRaceModifiers(
                  pace.steadied ? 'assisted' : 'physics',
                  clamp(pacing.shiftThrottleScale, 0.5, 1.08),
                  pacing.hiddenEngineBoost,
                  pacing.hiddenGripBoost,
                );
                steeredViaRibbon = true;
              }
            }

            if (!steeredViaRibbon) {
              r.overtaking = false;
              r.drafting = false;
              r.defending = false;
              r.hiddenBoostActive = false;
              const wp = this.nextWaypoint(city, r, body.position.x, body.position.y, body.position.z, speedNow, target, graph);
              steer.seek(wp.x, wp.z, baseTopSpeed, 3.6, cornerMs2);
              const after = r.route[r.routeIndex + 1];
              if (after) steer.then(after.x, after.z);
              steer.signal = turnSignalAhead(body.position, wp, after);
            }
          }
        }
      }

      if (!r.finished) r.parkAtM = null;
      else if (ribbon && useRibbon) this.rollOut(ribbon, r, body, steer, id, dt);

      if (r.finished || courseDistance(course, r, body.position.x, body.position.z, body.position.y) > playerDist) aheadCount++;
    }

    manager.setRaceStandings(1 + aheadCount, 1 + racing);
  }

  private othersOnLine(id: number): OnLine[] {
    return [...this.onLine].filter(([other]) => other !== id).map(([, at]) => at);
  }

  /** Where the loop of a turn back is that a rival is coming to or still in, m along the line; `gate` is its next one. */
  private turnBackAt(ribbon: TrackRibbon, gate: number): { startM: number; endM: number } | null {
    const { samples } = ribbon;
    for (const g of [gate - 1, gate]) {
      const [start, at] = [this.passedSamples[g], this.gateSamples[g]];
      if (start === undefined || start >= at) continue;
      return { startM: samples[start].s, endM: samples[Math.min(samples.length - 1, 2 * at - start)].s };
    }
    return null;
  }

  /**
   * A rival that gets no further on the line, pushed off it or below the ramp it is on, drives to its next checkpoint by
   * road from where it is, until it is on the line again. True while it does.
   */
  private takeDetour(city: CitySim, id: number, r: RivalBrainComponent, kin: KinematicBodyComponent, steer: SteeringComponent, target: Readonly<{ x: number; z: number }>, proj: Readonly<RibbonProjection>, ribbon: TrackRibbon, go: Readonly<{ topMs: number; speedNow: number; cornerMs2: number }>, dt: number): boolean {
    const { body } = kin;
    const { x, z } = body.position;
    const key = r.lap * 1000 + r.checkpointIndex;
    if (!r.detour) {
      if (r.noGainSec < RACE.detour.afterSec) return false;
      r.detour = true;
      r.detourX = r.movedX = x;
      r.detourZ = r.movedZ = z;
      r.detourSec = 0;
      r.wedges = 1;
      r.routeKey = -1;
    }
    noteDetour(r, x, z, dt);
    const { tx, tz } = ribbon.samples[proj.sampleIndex];
    const along = -Math.sin(body.headingRad) * tx - Math.cos(body.headingRad) * tz;
    const away = Math.hypot(x - r.detourX, z - r.detourZ) > RACE.detour.awayM;
    if (r.routeKey >= 0 && (key !== r.routeKey || (away && along > 0.5 && proj.distSq < RACE.detour.onLineM ** 2))) {
      r.detour = false;
      r.noGainSec = 0;
      r.currentLateralOffsetM = 0;
      return false;
    }
    if (this.ways.lost(kin, r, dt) || r.routeKey < 0) {
      this.ways.plan(city, body, r, target);
      r.routeKey = key;
    }
    this.ways.advance(body, r, Math.max(ROUTE.reachM, go.speedNow * ROUTE.reachSec));
    const wp = r.route[r.routeIndex];
    const line = this.ways.backToLine(city, body, r, go.speedNow);
    const aim = line ?? wp;
    const round = this.wayRound.past(city, r, kin, aim);
    const at = round ?? aim;
    const comingMs = oncomingLimit(id, { ...body.position, speedMs: go.speedNow, halfLength: body.halfLength ?? 2.2, halfWidth: body.halfWidth ?? 1 }, at, this.goingObstacles);
    steer.seek(at.x, at.z, Math.min(go.topMs, round?.limitMs ?? Infinity, comingMs), 3.6, go.cornerMs2);
    const after = line ? wp : r.route[r.routeIndex + 1];
    if (!round && after) steer.then(after.x, after.z);
    if (keepStandoff(id, kin, r, this.raceObstacles, r.passM !== 0, dt)) steer.targetSpeed = 0;
    steer.signal = turnSignalAhead(body.position, wp, r.route[r.routeIndex + 1]);
    r.overtaking = r.drafting = r.defending = r.hiddenBoostActive = false;
    return true;
  }

  /**
   * Past the finish a rival drives on, off the pace, and pulls up at the kerb:
   * the first ones furthest on, so that nobody stands where others still race.
   */
  private rollOut(ribbon: TrackRibbon, r: RivalBrainComponent, body: AgentPhysicsBody, steer: SteeringComponent, id: number, dt: number): void {
    const { samples, closed, totalLengthM } = ribbon;
    const { x, y, z } = body.position;
    const proj = projectOntoRibbon(ribbon, x, z, r.ribbonSampleHint);
    r.ribbonSampleHint = proj.sampleIndex;
    if (r.parkAtM === null) {
      const place = this.parked++;
      const room = closed ? Infinity : totalLengthM - proj.s - ROLL_OUT.endM;
      r.parkAtM = proj.s + Math.max(0, Math.min(ROLL_OUT.firstM, room) - place * ROLL_OUT.gapM);
    }
    const left = r.parkAtM - proj.s - (closed && proj.s > r.parkAtM + totalLengthM / 2 ? -totalLengthM : 0);
    if (left < 1 || proj.distSq > 75 * 75) return;
    const speedNow = Math.hypot(body.velocity.x, body.velocity.z);
    const ahead = clamp(speedNow, RIVAL_AIM_MIN_M, 24);
    const aim = samples[sightedRibbonIndex(ribbon, proj.sampleIndex, x, z, r.currentLateralOffsetM, RIVAL_AIM_MIN_M, ahead)];
    const decision = evaluateRibbonOvertake({
      selfId: id, x, y, z, vx: body.velocity.x, vz: body.velocity.z, headingRad: body.headingRad,
      preferredOffsetM: corridorFractionToOffset(aim, 1),
      currentOffsetM: r.currentLateralOffsetM,
      sample: samples[proj.sampleIndex],
      targetSpeedMs: Math.min(ROLL_OUT.speedMs, Math.sqrt(2 * ROLL_OUT.brakeMs2 * left)),
      aggression: 1,
      obstacles: this.raceObstacles,
      dt,
    });
    r.currentLateralOffsetM = decision.lateralOffsetM;
    const at = sampleCorridorPoint(aim, decision.lateralOffsetM);
    steer.seek(at.x, at.z, decision.targetSpeedMs, 3.6, RACE.cornerMs2);
  }

  /**
   * Fallback road waypoint router with string-pull corner shortcuts when open ground is clear.
   */
  private nextWaypoint(
    city: CitySim | undefined,
    r: RivalBrainComponent,
    x: number,
    y: number,
    z: number,
    speed: number,
    target: { x: number; z: number },
    graph: CityResource['city']['roadGraph'] | undefined,
  ): { x: number; z: number } {
    if (!graph) return target;
    const key = r.lap * 1000 + r.checkpointIndex;
    let wp = r.route[r.routeIndex];
    if (r.routeKey !== key || !wp || Math.hypot(wp.x - x, wp.z - z) > RIVAL_REPLAN_DISTANCE) {
      r.route = planRoadRoute(graph, x, z, target.x, target.z);
      r.routeIndex = 0;
      r.routeKey = key;
      wp = r.route[0];
    }
    // Advance past reached corners; the last point is the checkpoint itself.
    while (r.routeIndex < r.route.length - 1 && Math.hypot(wp.x - x, wp.z - z) < waypointRadius(RIVAL_WAYPOINT_RADIUS, speed)) {
      wp = r.route[++r.routeIndex];
    }
    if (city && y < 2.2 && r.route.length > r.routeIndex + 1) {
      const maxJump = Math.min(r.route.length - 1, r.routeIndex + 2);
      for (let k = maxJump; k > r.routeIndex; k--) {
        const cand = r.route[k];
        if (Math.hypot(cand.x - x, cand.z - z) > 120) continue;
        const midX = (x + cand.x) * 0.5;
        const midZ = (z + cand.z) * 0.5;
        const reach = Math.hypot(cand.x - x, cand.z - z) * 0.5 + 4;
        const cols = city.spatialGrid.queryRadius(midX, midZ, reach, this.losScratch);
        if (lineOfSightClear(cols, x, z, cand.x, cand.z) && !crossesWater(city, x, z, cand.x, cand.z)) {
          r.routeIndex = k;
          wp = cand;
          break;
        }
      }
    }
    return wp ?? target;
  }
}
