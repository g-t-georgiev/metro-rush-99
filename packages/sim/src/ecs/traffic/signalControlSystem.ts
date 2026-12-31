import { type ECSWorld, System, type SystemContext } from '@metro/shared';
import { flatLength, quat, vec3 } from '../../engine/math';
import type { CitySim } from '../../game/citySim';
import { STREET_RULES } from '../../game/content/streetRules';
import { SignalDemand } from '../../game/signalDemand';
import { roadToClear, roadToServe } from '../../game/signalReact';
import { withGreenNow } from '../../game/signalPlans';
import { junctionInFront } from '../../game/stopAtLight';
import { approachKey, type SignalPlan } from '../../game/trafficRules';
import { DEFAULT_RIDE_M } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PedestrianBrainComponent, PlayerVehicleComponent, PoliceBrainComponent } from '../components';
import { CityResource } from '../resources';

const { react: REACT, onCall: ON_CALL } = STREET_RULES.signals;
const STEPS_PER_SEC = 60;
/** Counted in steps, never by the clock, so that every run of a game is the same. */
const CHECK_STEPS = Math.max(1, Math.round(REACT.checkSec * STEPS_PER_SEC));

/**
 * Lets the traffic lights react: green sooner for cars that wait while nobody
 * comes the other way, and for those on a call. It runs after all
 * drivers and before the people on foot, who then see the lights as they will
 * be. The calls made are kept with each plan for `keepSec`, so that a rewind
 * finds the lights as they were.
 */
export class SignalControlSystem extends System {
  public readonly name = 'SignalControlSystem';
  public readonly demand = new SignalDemand();
  /** Whether the police in a chase are on call. If not, they change no light: their siren gets them through. */
  public policeOnCall = ON_CALL.police;
  private readonly changed = new Set<SignalPlan>();
  private steps = 0;
  private lastSec = 0;
  private on = true;
  private readonly fwd = vec3.create();

  constructor(private readonly keepSec: number) {
    super();
  }

  /** Off where the lights have to be the same for everybody: all follow their plan. */
  public set allowed(on: boolean) {
    this.on = on;
    if (!on) this.forget();
  }

  public update(world: ECSWorld, { elapsedTime: t }: SystemContext): void {
    const city = world.getResource(CityResource)?.city;
    if (!city || !this.on) return this.demand.drop();
    if (t < this.lastSec) this.goBackTo(t);
    this.lastSec = t;
    const step = ++this.steps % CHECK_STEPS;
    if (step !== 0) {
      // Not every driver thinks in the step of the look: what the last few steps saw counts.
      if (step < CHECK_STEPS - STREET_RULES.think.farEvery) this.demand.drop();
      return;
    }
    this.lookAtPlayer(world, city);
    this.lookAtPolice(world, city);
    let walked: Map<SignalPlan, Set<number>> | null = null;
    for (const [plan, roads] of this.demand.take()) {
      const onFoot = (phase: number): boolean => (walked ??= phasesWalkedOver(world)).get(plan)?.has(phase) ?? false;
      const urgent = roadToClear(plan, roads, t, onFoot);
      const key = urgent ?? roadToServe(plan, roads, t, onFoot);
      if (key !== null) this.call(plan, key, t, urgent !== null);
    }
  }

  private call(plan: SignalPlan, key: number, t: number, urgent: boolean): void {
    const { call } = withGreenNow(plan, key, t);
    if (!call || call === plan.call) return;
    if (urgent) call.urgent = true;
    plan.call = call;
    this.changed.add(plan);
    for (let c = call; c.before; c = c.before) {
      if (c.before.untilSec >= t - this.keepSec) continue;
      delete c.before;
      break;
    }
  }

  /** Time went back: what was called for later has not happened. */
  private goBackTo(t: number): void {
    this.demand.clear();
    for (const plan of this.changed) {
      while (plan.call && plan.call.fromSec > t) plan.call = plan.call.before;
      if (!plan.call) this.changed.delete(plan);
    }
  }

  private forget(): void {
    this.demand.clear();
    for (const plan of this.changed) delete plan.call;
    this.changed.clear();
  }

  /** The player waits like everybody else. */
  private lookAtPlayer(world: ECSWorld, city: CitySim): void {
    for (const id of world.query(PlayerVehicleComponent)) {
      const { vehicle } = world.requireComponent(id, PlayerVehicleComponent);
      quat.getForward(this.fwd, vehicle.rotation);
      const speedMs = flatLength(vehicle.velocity.x, vehicle.velocity.z);
      const ahead = junctionInFront(city.roadGraph, vehicle.position, vehicle.position.y - DEFAULT_RIDE_M, Math.atan2(-this.fwd.x, -this.fwd.z));
      if (ahead?.approach.node.signals) this.demand.near(ahead.approach.node.signals, approachKey(ahead.approach.from, ahead.approach.node.id), ahead.toJunctionM - ahead.approach.stopM, speedMs);
    }
  }

  private lookAtPolice(world: ECSWorld, city: CitySim): void {
    for (const id of world.query(PoliceBrainComponent, KinematicBodyComponent)) {
      const cop = world.requireComponent(id, PoliceBrainComponent);
      if (cop.wrecked || cop.roadblock || cop.standby || world.getComponent(id, ActiveComponent)?.active === false) continue;
      const { body } = world.requireComponent(id, KinematicBodyComponent);
      const speedMs = flatLength(body.velocity.x, body.velocity.z);
      if (cop.chasing && (!this.policeOnCall || speedMs < ON_CALL.minMs)) continue;
      const ahead = junctionInFront(city.roadGraph, body.position, body.position.y - DEFAULT_RIDE_M, body.headingRad);
      const plan = ahead?.approach.node.signals;
      if (!plan) continue;
      const { approach, toJunctionM } = ahead;
      const key = approachKey(approach.from, approach.node.id);
      if (cop.chasing) this.demand.onCall(plan, key, toJunctionM - approach.stopM, speedMs);
      else this.demand.near(plan, key, toJunctionM - approach.stopM, speedMs);
    }
  }
}

/** Per crossing the phases whose cars have somebody on foot before them. */
function phasesWalkedOver(world: ECSWorld): Map<SignalPlan, Set<number>> {
  const out = new Map<SignalPlan, Set<number>>();
  for (const id of world.query(PedestrianBrainComponent)) {
    const { crossing, walkT } = world.requireComponent(id, PedestrianBrainComponent);
    const plan = crossing?.node.signals;
    if (!plan || !crossing.span.stops || walkT <= 0 || walkT >= 1) continue;
    let phases = out.get(plan);
    if (!phases) out.set(plan, (phases = new Set()));
    for (const key of crossing.span.stops) phases.add(plan.phaseOf[key]);
  }
  return out;
}
