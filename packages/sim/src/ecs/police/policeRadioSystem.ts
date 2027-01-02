import type { RadioKind } from '@metro/content';
import { ECSWorld, type EntityId, System, SystemContext } from '@metro/shared';
import { flatLength } from '../../engine/math';
import { POLICE_RADIO } from '../../game/content/policeRadio';
import type { PoliceOrder } from '../../game/policeOrders';
import { ActiveComponent, HelicopterComponent, KinematicBodyComponent, PoliceBrainComponent } from '../components';
import { PoliceOrderEvent, PoliceRadioEvent, PoliceSpottedEvent, type RadioPlace, type RadioUnit } from '../events';
import type { PoliceControlRoom, PoliceNews } from './policeControlRoom';
import type { PoliceState } from './policeState';

/** What is said at once, the most important first; the rest waits its turn. */
const FIRST = ['air', 'block', 'block-known', 'seen', 'gave-up', 'found', 'air-found', 'air-lost', 'air-home', 'special', 'cut-off'] as const satisfies readonly RadioKind[];
/** The window of `linesPerMin`, s. */
const MINUTE_SEC = 60;

interface Call {
  kind: RadioKind;
  /** The car it is about, -1 for none, and the place. */
  id: EntityId;
  place: RadioPlace | null;
}

/** An exchange that waits for its answer: from this car, as long as it has this order. */
interface Pending extends Call {
  order: PoliceOrder | null;
  leftSec: number;
}

/**
 * What the police say over the radio: somebody calls, the other side answers. It is made from the control room's orders and reports alone, and
 * a car answers only while it still has the order it was called for, so nobody ever says what is not so. One exchange at a time; what matters
 * most cuts in on an answer that is still to come. The words are the client's (`content/catalog/radio/`).
 */
export class PoliceRadioSystem extends System {
  public readonly name = 'PoliceRadioSystem';
  private clockSec = 0;
  private waitSec = 0;
  /** That they lost the player, until there is a moment to say it, and whether it was said. */
  private lost: RadioPlace | null = null;
  private toldLost = false;
  /** Seconds in which that is no news, as they have only just found them. */
  private foundRestSec = 0;
  /** When each special car was last called. */
  private readonly calledAt = new Map<EntityId, number>();
  private pending: Pending | null = null;
  /** The last chase's beginning; an event can be read for two steps. */
  private spotted: PoliceSpottedEvent | null = null;
  /** When the lines of the last minute were said. */
  private said: number[] = [];

  constructor(private readonly state: PoliceState, private readonly control: PoliceControlRoom) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { radio } = this.state.tuning;
    this.clockSec += ctx.dt;
    this.waitSec = Math.max(0, this.waitSec - ctx.dt);
    this.foundRestSec = Math.max(0, this.foundRestSec - ctx.dt);
    this.said = this.said.filter((at) => at > this.clockSec - MINUTE_SEC);

    const calls = this.callsNow(world);
    let say = FIRST.map((kind) => calls.find((c) => c.kind === kind)).find((c) => c !== undefined);
    if (!say && this.lost && this.foundRestSec === 0) say = { kind: 'lost', id: this.nearestTo(world, this.lost, (p) => p.chasing), place: this.lost };
    if (!say && this.waitSec <= 0) say = calls[0];
    if (say && this.said.length < radio.linesPerMin) this.call(world, say);
    else this.answer(world, ctx.dt);
  }

  private call(world: ECSWorld, call: Call): void {
    const { radio } = this.state.tuning;
    if (call.kind === 'lost' || call.kind === 'air-lost') {
      this.toldLost = true;
      this.lost = null;
    }
    if (call.kind === 'found' || call.kind === 'air-found') this.foundRestSec = radio.lostAgainSec;
    if (call.kind === 'special') this.calledAt.set(call.id, this.clockSec);
    if (call.kind === 'found' || call.kind === 'air-found' || call.kind === 'gave-up') this.toldLost = false;
    this.waitSec = radio.againSec;
    this.pending = !POLICE_RADIO.lines[call.kind].answer ? null : { ...call, order: call.id < 0 ? null : world.requireComponent(call.id, PoliceBrainComponent).order, leftSec: radio.answerSec };
    this.speak(world, call, 'call');
  }

  private answer(world: ECSWorld, dt: number): void {
    const { pending } = this;
    if (!pending) return;
    pending.leftSec -= dt;
    if (pending.leftSec > 0) return;
    this.pending = null;
    // One line a minute is kept free, for a call that matters.
    if (this.said.length >= this.state.tuning.radio.linesPerMin - 1) return;
    if (pending.id >= 0) {
      const brain = world.requireComponent(pending.id, PoliceBrainComponent);
      if (brain.order !== pending.order || brain.wrecked || !isActive(world, pending.id)) return;
    }
    this.speak(world, pending, 'answer');
  }

  private speak(world: ECSWorld, { kind, id, place }: Call, part: 'call' | 'answer'): void {
    this.said.push(this.clockSec);
    const { x, y, z } = this.state.step.player.position;
    const { velocity } = this.state.step.player;
    // Where the player is and goes is told only by who sees them.
    const suspect = kind === 'seen' || kind === 'found' || kind === 'air-found' ? { x, y, z, vx: velocity?.x ?? 0, vz: velocity?.z ?? 0 } : null;
    world.events.send(PoliceRadioEvent, new PoliceRadioEvent(kind, part, id < 0 ? null : unitOf(world, id), place, suspect));
  }

  /** What there is to say of this step's orders and reports. */
  private callsNow(world: ECSWorld): Call[] {
    const calls: Call[] = [];
    const { player } = this.state.step;
    const [spotted] = world.events.read(PoliceSpottedEvent);
    if (spotted && spotted !== this.spotted) {
      this.spotted = spotted;
      calls.push({ kind: 'seen', id: spotted.entity, place: player.position });
    }
    for (const news of this.control.takeNews()) {
      const call = this.callOf(world, news);
      if (call) calls.push(call);
    }
    return calls;
  }

  /** What is said of an order or a report; null for what is kept quiet. */
  private callOf(world: ECSWorld, news: PoliceNews): Call | null {
    const { state: s } = this;
    if (news instanceof PoliceOrderEvent) {
      const { why, entity: id, to } = news;
      if (why === 'called' || why === 'brought') return { kind: 'sent', id, place: seenAt(s) };
      if (why === 'special') return this.clockSec - (this.calledAt.get(id) ?? -Infinity) < s.tuning.radio.sameCarSec ? null : { kind: 'special', id, place: seenAt(s) };
      return (why === 'block' || why === 'block-known') && to ? { kind: why, id, place: to } : null;
    }
    const { kind, at, unit } = news;
    switch (kind) {
      case 'hit':
      case 'wrecked':
      case 'cut-off':
      case 'stuck':
        return { kind, id: s.step.cops.find((c) => world.requireComponent(c, PoliceBrainComponent).unit === unit) ?? -1, place: at };
      case 'tip':
        return { kind, id: this.nearestTo(world, at, (p) => p.hunting), place: at };
      case 'lost':
        this.lost = at;
        return null;
      case 'found':
      case 'gave-up': {
        this.lost = null;
        if (!this.toldLost) return null;
        if (kind === 'gave-up') return { kind, id: -1, place: null };
        const id = this.nearestTo(world, at, (p) => p.chasing && p.seesPlayer);
        if (id >= 0) return { kind, id, place: at };
        const seenFromAbove = world.query(HelicopterComponent).some((h) => world.requireComponent(h, HelicopterComponent).sees);
        return seenFromAbove ? { kind: 'air-found', id: -1, place: at } : null;
      }
      default:
        return { kind, id: -1, place: kind === 'air-lost' ? at : null };
    }
  }

  /** The nearest car that can speak and for which `fits` holds; -1 for none. */
  private nearestTo(world: ECSWorld, at: Readonly<RadioPlace>, fits: (p: Readonly<PoliceBrainComponent>) => boolean): EntityId {
    let [best, bestM] = [-1, Infinity];
    for (const id of this.state.step.cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.wrecked || !fits(p) || !isActive(world, id)) continue;
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      const distM = flatLength(position.x - at.x, position.z - at.z);
      if (distM < bestM) [best, bestM] = [id, distM];
    }
    return best;
  }
}

function isActive(world: ECSWorld, id: EntityId): boolean {
  return world.getComponent(id, ActiveComponent)?.active !== false;
}

function seenAt(s: Readonly<PoliceState>): RadioPlace {
  return { x: s.seenX, y: s.seenY, z: s.seenZ };
}

function unitOf(world: ECSWorld, id: EntityId): RadioUnit {
  const { unit, reserve } = world.requireComponent(id, PoliceBrainComponent);
  const { position: p, velocity: v } = world.requireComponent(id, KinematicBodyComponent).body;
  return { no: unit, special: reserve, x: p.x, y: p.y, z: p.z, vx: v.x, vz: v.z };
}
