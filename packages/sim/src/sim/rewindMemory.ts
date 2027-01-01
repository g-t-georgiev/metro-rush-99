import type { ComponentConstructor, ECSWorld } from '@metro/shared';
import { ActiveComponent, HelicopterComponent, KinematicBodyComponent, ParkedCarComponent, PoliceBrainComponent, RivalBrainComponent, RoamerBrainComponent, RouteFollowerComponent, TailTargetComponent, TrafficBrainComponent } from '../ecs/components';
import type { PolicePursuitSystem } from '../ecs/police/policePursuitSystem';
import type { ActiveRoadblock, PoliceState } from '../ecs/police/policeState';
import type { PoliceRecoverySystem } from '../ecs/policeRecoverySystem';
import { clamp, lerp } from '../engine/math';
import type { RaycastVehicle } from '../engine/physics';
import type { CitySim } from '../game/citySim';
import type { PoliceOrder } from '../game/policeOrders';
import { CellStore } from './cellStore';
import { PeopleMemory } from './peopleMemory';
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

/** A driver as read back. */
interface DriverMemory {
  x: number;
  y: number;
  z: number;
  headingRad: number;
  velX: number;
  velY: number;
  velZ: number;
  stunSec: number;
  hurt: CarHurt;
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
  /** Every driver's id, and where their blocks in `rows` begin; one more tells where the last one's end. */
  count: number;
  ids: Int32Array;
  starts: Int32Array;
  rows: Int32Array;
  /** What each police car was told to do, by driver. */
  orders: (PoliceOrder | null)[];
  police: PoliceMemory;
  helicopter: { fields: unknown[]; x: number; y: number; z: number };
  barriers: number[];
  cones: number[];
}

export interface Remembered {
  readonly ecs: ECSWorld;
  readonly city: CitySim;
  readonly vehicle: { readonly position: { x: number; z: number } };
  readonly police: PolicePursuitSystem;
  readonly recovery: PoliceRecoverySystem;
}

const unhurt = (): CarHurt => ({ health: 100, engineHealth: 100, engineHeat: 0, disabledTimer: 0, deform: [0, 0, 0, 0], frontBumper: false, rearBumper: false, spoiler: false, hood: false });
const NO_CAR = { ...unhurt(), deformLevels: [0, 0, 0, 0], detachedParts: { frontBumper: false, rearBumper: false, spoiler: false, hood: false } };
const scratch = unhurt();

const newDriver = (): DriverMemory => ({ x: 0, y: 0, z: 0, headingRad: 0, velX: 0, velY: 0, velZ: 0, stunSec: 0, hurt: unhurt() });
/** In a driver's row: which parts it has, where the car is, how fast, and how hurt it is come first; then the parts. The first block says where. */
const HAS = 0;
const FIRST_PART = 21;
const ROOM_FOR = { drivers: 192, blocks: 1536 };

const newMemory = (): Memory => ({
  time: 0,
  count: 0,
  ids: new Int32Array(ROOM_FOR.drivers),
  starts: new Int32Array(ROOM_FOR.drivers + 1),
  rows: new Int32Array(ROOM_FOR.blocks),
  orders: [],
  police: { fields: [], roadblock: null, roadblockAge: 0, exits: [], taken: [], escape: null, escapeStarted: false, escapeToldSec: 0, toCome: 0 },
  helicopter: { fields: [], x: 0, y: 0, z: 0 },
  barriers: [],
  cones: [],
});

/** `list` with room for `count` more past the first `used`. */
function withRoom(list: Int32Array, used: number, count: number): Int32Array {
  if (used + count <= list.length) return list;
  const longer = new Int32Array(Math.max(list.length * 2, used + count));
  longer.set(list);
  return longer;
}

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
 * and roadblock. What did not change since the last memory is kept only once
 * (`CellStore`), as most drivers change little in a fifth of a second. The
 * people on foot are `PeopleMemory`'s.
 */
export class RewindMemory {
  private readonly ring: Memory[] = [];
  private head = 0;
  private count = 0;
  private readonly store = new CellStore();
  private readonly put = (value: unknown): void => this.store.put(value);
  /** Where each driver is in the memory after the one that is put back. */
  private readonly later = new Map<number, number>();
  private readonly cells: unknown[] = [];
  private readonly now = newDriver();
  private readonly then = newDriver();

  private readonly people: PeopleMemory;

  constructor(private readonly capacity: number) {
    this.people = new PeopleMemory(capacity);
  }

  /** The room it takes for what the drivers had in mind and for the people, bytes. */
  public get bytes(): number {
    return this.ring.reduce((sum, m) => sum + m.ids.byteLength + m.starts.byteLength + m.rows.byteLength, this.store.bytes + this.people.bytes);
  }

  public clear(): void {
    this.head = this.count = 0;
    for (const m of this.ring) m.count = 0;
    this.store.clear();
    this.people.clear();
  }

  /** Forgets what came after `time`. */
  public forgetAfter(time: number): void {
    this.people.forgetAfter(time);
    while (this.count > 1 && this.at(this.count - 1).time > time) {
      this.head = (this.head + this.capacity - 1) % this.capacity;
      this.count--;
      this.empty(this.ring[this.head]);
    }
  }

  private empty(m: Memory): void {
    this.store.release(m.rows, 0, m.count > 0 ? m.starts[m.count] : 0);
    m.count = 0;
  }

  private at(i: number): Memory {
    return this.ring[(this.head - this.count + i + this.capacity) % this.capacity];
  }

  public keep({ ecs, city, vehicle, police, recovery }: Remembered, time: number): void {
    this.people.keep(ecs, vehicle.position, time);
    if (this.store.full) this.clear();
    const before = this.count > 0 ? this.at(this.count - 1) : null;
    const m = (this.ring[this.head] ??= newMemory());
    this.empty(m);
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
    m.time = time;
    for (const type of DRIVERS) for (const id of ecs.query(type, KinematicBodyComponent)) this.keepDriver(ecs, id, m, before);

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

  private keepDriver(ecs: ECSWorld, id: number, m: Memory, before: Memory | null): void {
    const { store, put } = this;
    const { body, vehicle } = ecs.requireComponent(id, KinematicBodyComponent);
    let has = 0;
    for (let i = 0; i < PARTS.length; i++) if (ecs.getComponent(id, PARTS[i].type)) has |= 1 << i;
    const { position, velocity } = body;
    put(has);
    put(position.x);
    put(position.y);
    put(position.z);
    put(body.headingRad);
    put(velocity.x);
    put(velocity.y);
    put(velocity.z);
    put(body.stunTimer);
    const { health, engineHealth, engineHeat, disabledTimer, deformLevels, detachedParts } = vehicle ?? NO_CAR;
    put(health);
    put(engineHealth);
    put(engineHeat);
    put(disabledTimer);
    for (let i = 0; i < 4; i++) put(deformLevels[i]);
    put(detachedParts.frontBumper);
    put(detachedParts.rearBumper);
    put(detachedParts.spoiler);
    put(detachedParts.hood);
    for (let i = 0; i < PARTS.length; i++) if (has & (1 << i)) PARTS[i].fields.each(ecs.requireComponent(id, PARTS[i].type), put);

    const k = m.count++;
    m.ids = withRoom(m.ids, k, 1);
    m.starts = withRoom(m.starts, k, 2);
    if (k === 0) m.starts[0] = 0;
    const at = m.starts[k];
    const { blocks } = store;
    m.rows = withRoom(m.rows, at, blocks);
    m.ids[k] = id;
    m.starts[k + 1] = at + blocks;
    m.orders[k] = ecs.getComponent(id, PoliceBrainComponent)?.order ?? null;
    // The same drivers come in the same order nearly every time.
    const known = before !== null && k < before.count && before.ids[k] === id;
    if (known) store.keep(m.rows, at, before.rows, before.starts[k], before.starts[k + 1]);
    else store.keep(m.rows, at, m.rows, 0, 0);
  }

  /** Reads where a driver was, and with `all` the rest of them too, into `cells`. */
  private readDriver(m: Memory, k: number, out: DriverMemory, all: boolean): void {
    const { cells } = this;
    this.store.read(m.rows, m.starts[k], all ? m.starts[k + 1] : m.starts[k] + 1, cells);
    [, out.x, out.y, out.z, out.headingRad, out.velX, out.velY, out.velZ] = cells as number[];
    if (!all) return;
    const { hurt } = out;
    [, , , , , , , , out.stunSec, hurt.health, hurt.engineHealth, hurt.engineHeat, hurt.disabledTimer] = cells as number[];
    for (let i = 0; i < 4; i++) hurt.deform[i] = cells[13 + i] as number;
    [hurt.frontBumper, hurt.rearBumper, hurt.spoiler, hurt.hood] = cells.slice(17, FIRST_PART) as boolean[];
  }

  /** The world as it was at `time`: the cars where they were, the rest as last remembered before that. */
  public putBack({ ecs, city, police, recovery }: Remembered, time: number): void {
    this.people.putBack(ecs, time);
    if (this.count === 0) return;
    let i = this.count - 1;
    while (i > 0 && this.at(i).time > time) i--;
    const m = this.at(i);
    const next = i + 1 < this.count ? this.at(i + 1) : m;
    const t = next === m ? 0 : clamp((time - m.time) / (next.time - m.time), 0, 1);
    this.later.clear();
    for (let k = 0; k < next.count; k++) this.later.set(next.ids[k], k);
    for (let k = 0; k < m.count; k++) {
      const after = this.later.get(m.ids[k]);
      this.readDriver(after === undefined ? m : next, after ?? k, this.then, false);
      this.readDriver(m, k, this.now, true);
      this.putDriverBack(ecs, m.ids[k], m.orders[k], t);
    }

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

  /** Puts back the driver just read into `now`, `cells` and `then`. */
  private putDriverBack(ecs: ECSWorld, id: number, order: PoliceOrder | null, t: number): void {
    const { cells, now: d, then: next } = this;
    const kin = ecs.getComponent(id, KinematicBodyComponent);
    if (!kin) return;
    const has = cells[HAS] as number;
    let at = FIRST_PART;
    for (let i = 0; i < PARTS.length; i++) {
      if (!(has & (1 << i))) continue;
      const { type, fields } = PARTS[i];
      const part = ecs.getComponent(id, type);
      if (part) fields.putBack(part, cells, at);
      at += fields.count;
    }
    const cop = ecs.getComponent(id, PoliceBrainComponent);
    if (cop && order) cop.order = order;
    const rival = ecs.getComponent(id, RivalBrainComponent);
    if (rival) rival.clearRoute();
    const racer = ecs.getComponent(id, RoamerBrainComponent);
    if (racer) racer.route = [];
    const tailed = ecs.getComponent(id, TailTargetComponent);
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
