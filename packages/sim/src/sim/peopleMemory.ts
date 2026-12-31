import type { ECSWorld, EntityId } from '@metro/shared';
import { ActiveComponent, PedestrianBrainComponent } from '../ecs/components';
import { flatLength, lerp } from '../engine/math';
import { CellStore } from './cellStore';
import { PlainFields } from './plainFields';

/** Whoever is this near to the player, in the middle of a leap or just put elsewhere is kept each time, m. */
const NEAR_M = 130;
/** All others this often: they are walking somewhere far off. */
const FAR_EVERY = 5;
/** Further on than this one memory later, somebody was put elsewhere: they are at the one place or the other, never between, m. */
const PUT_ELSEWHERE_M = 12;
/** Makes them look as if they walk while time runs back: a step too small to see, but one, m. */
const STRIDE_M = 0.003;
/** Kept by themselves, or worked out anew in the next step. */
const PLAIN = new PlainFields(['headingRad', 'prevHeadingRad', 'walkT', 'pauseSec', 'glideX', 'glideZ', 'glideSteps', 'hemmedIn', 'waits']);
/** In a row: what changes with every step comes first, then what seldom does, then the plain fields. */
const FIRST_PLAIN = 17;

interface PeopleThen {
  time: number;
  /** Where each person's row begins in `rows`, by their place in the list; -1 for those who were not kept this time. */
  starts: Int32Array;
  rows: Int32Array;
  used: number;
}

/**
 * The people of a rewind: where each of them was, which way they were going,
 * and what they were doing, so that the same people walk back and go on from
 * there. Those far off are kept less often. What is the same as before is kept
 * once (`CellStore`).
 */
export class PeopleMemory {
  private readonly ring: PeopleThen[] = [];
  private head = 0;
  private count = 0;
  private readonly store = new CellStore();
  private ids: readonly EntityId[] = [];
  /** The last row of each person, to share with; none where `known` is 0. */
  private last = new Int32Array(0);
  private known = new Uint8Array(0);
  /** Where each was then, x and z. */
  private lastAt = new Float64Array(0);
  private rowBlocks = 0;
  private turn = 0;
  private readonly cells: unknown[] = [];
  private readonly later: unknown[] = [];

  constructor(private readonly capacity: number) {}

  public get bytes(): number {
    return this.ring.reduce((sum, m) => sum + m.starts.byteLength + m.rows.byteLength, this.store.bytes);
  }

  public clear(): void {
    this.head = this.count = 0;
    for (const m of this.ring) m.used = 0;
    this.known.fill(0);
    this.store.clear();
  }

  public forgetAfter(time: number): void {
    while (this.count > 1 && this.at(this.count - 1).time > time) {
      this.head = (this.head + this.capacity - 1) % this.capacity;
      this.count--;
      this.empty(this.ring[this.head]);
    }
    this.known.fill(0);
  }

  private at(i: number): PeopleThen {
    return this.ring[(this.head - this.count + i + this.capacity) % this.capacity];
  }

  private empty(m: PeopleThen): void {
    this.store.release(m.rows, 0, m.used);
    m.used = 0;
  }

  public keep(ecs: ECSWorld, player: Readonly<{ x: number; z: number }>, time: number): void {
    const ids = ecs.query(PedestrianBrainComponent);
    if (this.store.full || ids.length !== this.ids.length) this.clear();
    if (ids.length !== this.ids.length) {
      this.ids = [...ids];
      this.known = new Uint8Array(ids.length);
      this.lastAt = new Float64Array(ids.length * 2);
      this.ring.length = 0;
    }
    if (ids.length === 0) return;
    const m = (this.ring[this.head] ??= { time: 0, starts: new Int32Array(ids.length), rows: new Int32Array(0), used: 0 });
    this.empty(m);
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
    m.time = time;
    this.turn++;
    for (let i = 0; i < ids.length; i++) {
      const ped = ecs.requireComponent(ids[i], PedestrianBrainComponent);
      const { x, z } = ped.position;
      const isNear = ped.diveTimer > 0 || ped.hopTimer > 0 || flatLength(x - player.x, z - player.z) < NEAR_M || flatLength(x - this.lastAt[i * 2], z - this.lastAt[i * 2 + 1]) > PUT_ELSEWHERE_M;
      if (this.known[i] && !isNear && (this.turn + i) % FAR_EVERY !== 0) m.starts[i] = -1;
      else this.keepOne(m, i, ped, ecs.getComponent(ids[i], ActiveComponent)?.active !== false);
    }
  }

  private keepOne(m: PeopleThen, i: number, ped: PedestrianBrainComponent, active: boolean): void {
    const { store } = this;
    const { position: p, homeA, homeB, diveVel, scare } = ped;
    for (const value of [p.x, p.y, p.z, ped.headingRad, ped.walkT, ped.pauseSec, active, ped.crossing, homeA.x, homeA.z, homeB.x, homeB.z, diveVel.x, diveVel.y, diveVel.z, scare.x, scare.z]) store.put(value);
    PLAIN.each(ped, this.put);
    const { blocks } = store;
    if (this.rowBlocks !== blocks) {
      this.rowBlocks = blocks;
      this.last = new Int32Array(this.ids.length * blocks);
      this.known.fill(0);
    }
    if (m.used + blocks > m.rows.length) {
      const longer = new Int32Array(Math.max(m.rows.length * 2, m.used + blocks * 64));
      longer.set(m.rows);
      m.rows = longer;
    }
    const at = i * blocks;
    store.keep(m.rows, m.used, this.last, at, this.known[i] ? at + blocks : at);
    for (let b = 0; b < blocks; b++) this.last[at + b] = m.rows[m.used + b];
    this.known[i] = 1;
    this.lastAt[i * 2] = p.x;
    this.lastAt[i * 2 + 1] = p.z;
    m.starts[i] = m.used;
    m.used += blocks;
  }

  private readonly put = (value: unknown): void => this.store.put(value);

  /** Everybody as they were at `time`. */
  public putBack(ecs: ECSWorld, time: number): void {
    if (this.count === 0) return;
    let now = this.count - 1;
    while (now > 0 && this.at(now).time > time) now--;
    for (let i = 0; i < this.ids.length; i++) {
      let a = now;
      while (a > 0 && this.at(a).starts[i] < 0) a--;
      let b = now + 1;
      while (b < this.count && this.at(b).starts[i] < 0) b++;
      // The first memories left may not have them yet.
      if (this.at(a).starts[i] < 0) a = b;
      if (a >= this.count) continue;
      const ped = ecs.getComponent(this.ids[i], PedestrianBrainComponent);
      if (!ped) continue;
      const m = this.at(a);
      const next = b < this.count ? this.at(b) : m;
      this.store.read(m.rows, m.starts[i], m.starts[i] + this.rowBlocks, this.cells);
      this.store.read(next.rows, next.starts[i], next.starts[i] + this.rowBlocks, this.later);
      const t = next === m ? 0 : Math.min(1, Math.max(0, (time - m.time) / (next.time - m.time)));
      this.putOneBack(ped, t);
      const active = ecs.getComponent(this.ids[i], ActiveComponent);
      if (active) active.active = this.cells[6] as boolean;
    }
  }

  private putOneBack(ped: PedestrianBrainComponent, share: number): void {
    const { cells } = this;
    PLAIN.putBack(ped, cells, FIRST_PLAIN);
    const { position: p, prevPosition: prev, homeA, homeB, diveVel, scare } = ped;
    [p.x, p.y, p.z, ped.headingRad, ped.walkT, ped.pauseSec, , , homeA.x, homeA.z, homeB.x, homeB.z, diveVel.x, diveVel.y, diveVel.z, scare.x, scare.z] = cells as number[];
    ped.crossing = cells[7] as PedestrianBrainComponent['crossing'];
    // They think again at once, and plan their errand from here.
    ped.glideSteps = 0;
    ped.errandQueue.length = 0;
    const [x, y, z, headingRad] = this.later as number[];
    const wentM = flatLength(x - p.x, z - p.z);
    const t = wentM > PUT_ELSEWHERE_M ? 0 : share;
    p.x = lerp(p.x, x, t);
    p.y = lerp(p.y, y, t);
    p.z = lerp(p.z, z, t);
    const turn = headingRad - ped.headingRad;
    ped.headingRad = ped.prevHeadingRad = ped.headingRad + Math.atan2(Math.sin(turn), Math.cos(turn)) * t;
    prev.x = p.x + (wentM > STRIDE_M * 10 && wentM <= PUT_ELSEWHERE_M ? STRIDE_M : 0);
    prev.y = p.y;
    prev.z = p.z;
  }
}
