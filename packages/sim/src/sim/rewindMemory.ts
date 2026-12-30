import type { ComponentConstructor, ECSWorld } from '@metro/shared';
import { ActiveComponent, HelicopterComponent, KinematicBodyComponent, ParkedCarComponent, PoliceBrainComponent, RivalBrainComponent, RoamerBrainComponent, RouteFollowerComponent, TailTargetComponent, TrafficBrainComponent } from '../ecs/components';
import type { PolicePursuitSystem } from '../ecs/police/policePursuitSystem';
import type { ActiveRoadblock, PoliceState } from '../ecs/police/policeState';
import type { PoliceRecoverySystem } from '../ecs/policeRecoverySystem';
import { clamp, lerp } from '../engine/math';
import type { RaycastVehicle } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import type { PoliceOrder } from '../game/policeOrders';
import { PlainFields } from './plainFields';

/** How often it is written, a second. What drivers have in mind changes slowly. */
export const MEMORY_HZ = 5;
/** A car further on than this one memory later was put somewhere: it is at the one place or the other, never between, m. */
export const PUT_ELSEWHERE_M = 20;

/** Whose mind is remembered. A street racer's is not: a race with the player goes on. */
const MINDS = [PoliceBrainComponent, RivalBrainComponent, TrafficBrainComponent, TailTargetComponent] as const;
/** Who is remembered at all: every car with somebody at the wheel. */
const DRIVERS = [...MINDS, RoamerBrainComponent] as const;
/** What of each. */
const PARTS: readonly { type: ComponentConstructor<object>; fields: PlainFields }[] = [...MINDS, ParkedCarComponent, RouteFollowerComponent, ActiveComponent].map((type) => ({ type, fields: new PlainFields() }));
/** The player's settings are not part of the past. */
const POLICE_FIELDS = new PlainFields(['density', 'level']);
const HELICOPTER_FIELDS = new PlainFields();

/** What a crash changes on a car. */
interface CarHurt {
  health: number;
  engineHealth: number;
  engineHeat: number;
  disabledTimer: number;
  deform: [number, number, number, number];
  frontBumper: boolean;
  rearBumper: boolean;
  spoiler: boolean;
  hood: boolean;
}

interface DriverMemory {
  id: number;
  x: number;
  y: number;
  z: number;
  headingRad: number;
  velX: number;
  velY: number;
  velZ: number;
  stunSec: number;
  parts: unknown[][];
  has: boolean[];
  hurt: CarHurt;
  /** What a police car was told to do. */
  order: PoliceOrder | null;
}

interface PoliceMemory {
  fields: unknown[];
  roadblock: ActiveRoadblock | null;
  roadblockAge: number;
  exits: PoliceState['exits'];
  taken: PoliceState['taken'];
  escape: PoliceState['escape'];
  escapeStarted: boolean;
  escapeToldSec: number;
  toCome: number;
}

interface Memory {
  time: number;
  count: number;
  drivers: DriverMemory[];
  police: PoliceMemory;
  helicopter: { fields: unknown[]; x: number; y: number; z: number };
  barriers: number[];
  cones: number[];
}

export interface Remembered {
  readonly ecs: ECSWorld;
  readonly city: CitySim;
  readonly police: PolicePursuitSystem;
  readonly recovery: PoliceRecoverySystem;
}

const unhurt = (): CarHurt => ({ health: 100, engineHealth: 100, engineHeat: 0, disabledTimer: 0, deform: [0, 0, 0, 0], frontBumper: false, rearBumper: false, spoiler: false, hood: false });
const NO_CAR = { ...unhurt(), deformLevels: [0, 0, 0, 0], detachedParts: { frontBumper: false, rearBumper: false, spoiler: false, hood: false } };
const scratch = unhurt();

const newDriver = (): DriverMemory => ({
  id: -1, x: 0, y: 0, z: 0, headingRad: 0, velX: 0, velY: 0, velZ: 0, stunSec: 0,
  parts: PARTS.map(() => []),
  has: PARTS.map(() => false),
  hurt: unhurt(),
  order: null,
});

const newMemory = (): Memory => ({
  time: 0,
  count: 0,
  drivers: [],
  police: { fields: [], roadblock: null, roadblockAge: 0, exits: [], taken: [], escape: null, escapeStarted: false, escapeToldSec: 0, toCome: 0 },
  helicopter: { fields: [], x: 0, y: 0, z: 0 },
  barriers: [],
  cones: [],
});

/** A car that moves without physics cannot be hurt. */
function noteHurt(v: RaycastVehicle | typeof NO_CAR, out: CarHurt): void {
  out.health = v.health;
  out.engineHealth = v.engineHealth;
  out.engineHeat = v.engineHeat;
  out.disabledTimer = v.disabledTimer;
  for (let i = 0; i < 4; i++) out.deform[i] = v.deformLevels[i];
  const { frontBumper, rearBumper, spoiler, hood } = v.detachedParts;
  Object.assign(out, { frontBumper, rearBumper, spoiler, hood });
}

function hurtAgain(v: RaycastVehicle, was: CarHurt): void {
  v.health = was.health;
  v.engineHealth = was.engineHealth;
  v.engineHeat = was.engineHeat;
  v.disabledTimer = was.disabledTimer;
  for (let i = 0; i < 4; i++) v.deformLevels[i] = was.deform[i];
  const { frontBumper, rearBumper, spoiler, hood } = was;
  Object.assign(v.detachedParts, { frontBumper, rearBumper, spoiler, hood });
}

/**
 * The other half of a rewind: `RewindRingBuffer` puts back the player, the
 * mission and the poses of the cars nearby; this puts back everybody at the
 * wheel, near and far, with what they had in mind and how hurt their cars were
 * (police and rivals, traffic, the car to tail), and the chase with its heat
 * and roadblock. Its memories are reused, so driving allocates nothing.
 */
export class RewindMemory {
  private readonly ring: Memory[] = [];
  private head = 0;
  private count = 0;
  private readonly later = new Map<number, DriverMemory>();

  constructor(private readonly capacity: number) {}

  public clear(): void {
    this.head = this.count = 0;
  }

  /** Forgets what came after `time`. */
  public forgetAfter(time: number): void {
    while (this.count > 1 && this.at(this.count - 1).time > time) {
      this.head = (this.head + this.capacity - 1) % this.capacity;
      this.count--;
    }
  }

  private at(i: number): Memory {
    return this.ring[(this.head - this.count + i + this.capacity) % this.capacity];
  }

  public keep({ ecs, city, police, recovery }: Remembered, time: number): void {
    const m = (this.ring[this.head] ??= newMemory());
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
    m.time = time;
    m.count = 0;
    for (const type of DRIVERS) for (const id of ecs.query(type, KinematicBodyComponent)) this.keepDriver(ecs, id, (m.drivers[m.count++] ??= newDriver()));

    const { state } = police;
    POLICE_FIELDS.keep(state, m.police.fields);
    for (const id of ecs.query(HelicopterComponent)) {
      const h = ecs.requireComponent(id, HelicopterComponent);
      HELICOPTER_FIELDS.keep(h, m.helicopter.fields);
      ({ x: m.helicopter.x, y: m.helicopter.y, z: m.helicopter.z } = h);
    }
    m.police.roadblock = state.roadblock;
    m.police.roadblockAge = state.roadblock?.age ?? 0;
    m.police.exits = state.exits;
    m.police.taken = state.taken;
    m.police.escape = state.escape;
    m.police.escapeStarted = state.escape?.started ?? false;
    m.police.escapeToldSec = state.escape?.toldSec ?? 0;
    m.police.toCome = recovery.stillToCome;
    city.roadBarriers?.keep(m.barriers);
    city.cones?.keep(m.cones);
  }

  private keepDriver(ecs: ECSWorld, id: number, d: DriverMemory): void {
    const { body, vehicle } = ecs.requireComponent(id, KinematicBodyComponent);
    d.id = id;
    ({ x: d.x, y: d.y, z: d.z } = body.position);
    ({ x: d.velX, y: d.velY, z: d.velZ } = body.velocity);
    d.headingRad = body.headingRad;
    d.stunSec = body.stunTimer;
    noteHurt(vehicle ?? NO_CAR, d.hurt);
    d.order = ecs.getComponent(id, PoliceBrainComponent)?.order ?? null;
    for (let i = 0; i < PARTS.length; i++) {
      const part = ecs.getComponent(id, PARTS[i].type);
      d.has[i] = !!part;
      if (part) PARTS[i].fields.keep(part, d.parts[i]);
    }
  }

  /** The world as it was at `time`: the cars where they were, the rest as last remembered before that. */
  public putBack({ ecs, city, police, recovery }: Remembered, time: number): void {
    if (this.count === 0) return;
    let i = this.count - 1;
    while (i > 0 && this.at(i).time > time) i--;
    const m = this.at(i);
    const next = i + 1 < this.count ? this.at(i + 1) : m;
    const t = next === m ? 0 : clamp((time - m.time) / (next.time - m.time), 0, 1);
    this.later.clear();
    for (let k = 0; k < next.count; k++) this.later.set(next.drivers[k].id, next.drivers[k]);
    for (let k = 0; k < m.count; k++) this.putDriverBack(ecs, m.drivers[k], this.later.get(m.drivers[k].id) ?? m.drivers[k], t);

    const { state } = police;
    POLICE_FIELDS.putBack(state, m.police.fields);
    for (const id of ecs.query(HelicopterComponent, ActiveComponent)) {
      const h = ecs.requireComponent(id, HelicopterComponent);
      HELICOPTER_FIELDS.putBack(h, m.helicopter.fields);
      ecs.requireComponent(id, ActiveComponent).active = h.phase !== 'away';
      const { x, y, z } = next.helicopter;
      const s = Math.hypot(x - h.x, z - h.z) > PUT_ELSEWHERE_M ? 0 : t;
      h.x = lerp(h.x, x, s);
      h.y = lerp(h.y, y, s);
      h.z = lerp(h.z, z, s);
    }
    state.roadblock = m.police.roadblock;
    if (state.roadblock) state.roadblock.age = m.police.roadblockAge;
    state.exits = m.police.exits;
    state.taken = m.police.taken;
    state.escape = m.police.escape;
    if (state.escape) {
      state.escape.started = m.police.escapeStarted;
      state.escape.toldSec = m.police.escapeToldSec;
    }
    // Who has which place round the player is worked out afresh.
    state.tail = -1;
    state.boxers[0] = state.boxers[1] = -1;
    state.nudge = null;
    recovery.stillToCome = m.police.toCome;
    city.roadBarriers?.putBack(m.barriers);
    city.cones?.putBack(m.cones);
  }

  private putDriverBack(ecs: ECSWorld, d: DriverMemory, next: DriverMemory, t: number): void {
    const kin = ecs.getComponent(d.id, KinematicBodyComponent);
    if (!kin) return;
    for (let i = 0; i < PARTS.length; i++) {
      const part = d.has[i] ? ecs.getComponent(d.id, PARTS[i].type) : undefined;
      if (part) PARTS[i].fields.putBack(part, d.parts[i]);
    }
    const cop = ecs.getComponent(d.id, PoliceBrainComponent);
    if (cop && d.order) cop.order = d.order;
    const rival = ecs.getComponent(d.id, RivalBrainComponent);
    if (rival) rival.clearRoute();
    const racer = ecs.getComponent(d.id, RoamerBrainComponent);
    if (racer) racer.route = [];
    const tailed = ecs.getComponent(d.id, TailTargetComponent);
    if (tailed) tailed.routeKey = -1;

    const { body } = kin;
    const s = Math.hypot(next.x - d.x, next.z - d.z) > PUT_ELSEWHERE_M ? 0 : t;
    body.position.x = lerp(d.x, next.x, s);
    body.position.y = lerp(d.y, next.y, s);
    body.position.z = lerp(d.z, next.z, s);
    body.velocity.x = d.velX;
    body.velocity.y = d.velY;
    body.velocity.z = d.velZ;
    const turn = next.headingRad - d.headingRad;
    body.headingRad = d.headingRad + Math.atan2(Math.sin(turn), Math.cos(turn)) * s;
    body.stunTimer = d.stunSec;
    kin.wedgedSec = kin.reverseSec = 0;
    standCarOnBody(kin);
    if (kin.vehicle) hurtAgain(kin.vehicle, d.hurt);
  }
}

/** Puts a car under its body, where that has been put, going as fast and as hurt as it is. */
export function standCarOnBody(kin: KinematicBodyComponent): void {
  const { body, vehicle } = kin;
  const { x, y, z } = body.position;
  kin.prevX = kin.syncedX = x;
  kin.prevZ = kin.syncedZ = z;
  kin.prevHeadingRad = kin.syncedHeadingRad = body.headingRad;
  if (!vehicle) return;
  noteHurt(vehicle, scratch);
  vehicle.reset(x, y, z, body.headingRad);
  hurtAgain(vehicle, scratch);
  vehicle.velocity.x = body.velocity.x;
  vehicle.velocity.y = body.velocity.y;
  vehicle.velocity.z = body.velocity.z;
  vehicle.forwardSpeedMs = -Math.sin(body.headingRad) * body.velocity.x - Math.cos(body.headingRad) * body.velocity.z;
}
