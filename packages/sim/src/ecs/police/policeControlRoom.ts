import type { ECSWorld, EntityId } from '@metro/shared';
import type { Vec3 } from '../../engine/math';
import type { PoliceJob, PoliceOrder, PolicePlace, PoliceReason } from '../../game/policeOrders';
import { nearestNodeAt } from '../../game/roadRoute';
import { KinematicBodyComponent, PoliceBrainComponent } from '../components';
import { PoliceOrderEvent, PoliceReportEvent, type PoliceReportKind } from '../events';
import { CityResource } from '../resources';
import { AirDesk } from './desks/airDesk';
import { BackupDesk } from './desks/backupDesk';
import { BlockDesk } from './desks/blockDesk';
import { CallDesk } from './desks/callDesk';
import { ChaseDesk } from './desks/chaseDesk';
import { CurbDesk } from './desks/curbDesk';
import { EventDesk } from './desks/eventDesk';
import { FrontDesk } from './desks/frontDesk';
import { HandOverDesk } from './desks/handOverDesk';
import { InterceptDesk } from './desks/interceptDesk';
import { SearchDesk } from './desks/searchDesk';
import { SpecialDesk } from './desks/specialDesk';
import { TeamDesk } from './desks/teamDesk';
import { Operators } from './operators';
import type { PoliceState } from './policeState';

export type PoliceNews = PoliceOrderEvent | PoliceReportEvent;

/**
 * The police control room: its desks decide how many units go, which and for
 * what; the police systems see to it that they get there. Every order to a unit goes through here and nobody
 * else writes one; each that changes something goes out as a
 * `PoliceOrderEvent`, and what is reported back as a `PoliceReportEvent`.
 */
export class PoliceControlRoom {
  /** Orders and reports since the radio last listened, oldest first. */
  private news: PoliceNews[] = [];
  /** Who sees to the calls for more units and leads them: while all are busy, or lead as many as they can, the next one waits. */
  public readonly operators: Operators;
  /** Who decides what: each desk answers one question of which units go, and orders them. */
  public readonly events: EventDesk;
  public readonly chase: ChaseDesk;
  public readonly team: TeamDesk;
  public readonly front: FrontDesk;
  public readonly intercepts: InterceptDesk;
  public readonly handOvers: HandOverDesk;
  public readonly calls: CallDesk;
  public readonly specials: SpecialDesk;
  public readonly blocks: BlockDesk;
  public readonly searches: SearchDesk;
  public readonly curbs: CurbDesk;
  public readonly backup: BackupDesk;
  public readonly air: AirDesk;

  constructor(state: PoliceState) {
    this.operators = new Operators(state, this);
    this.events = new EventDesk(state, this);
    this.chase = new ChaseDesk(state, this);
    this.team = new TeamDesk(state);
    this.front = new FrontDesk(state);
    this.intercepts = new InterceptDesk(state, this);
    this.handOvers = new HandOverDesk(state, this);
    this.calls = new CallDesk(state, this);
    this.specials = new SpecialDesk(state);
    this.blocks = new BlockDesk(state, this);
    this.searches = new SearchDesk(state, this);
    this.curbs = new CurbDesk(state, this);
    this.backup = new BackupDesk(state, this);
    this.air = new AirDesk(state, this);
  }

  /** Gives a unit a job, `to` a place if it has one. The job it has already is no news, unless it is sent somewhere else. */
  public order(world: ECSWorld, id: EntityId, job: PoliceJob, why: PoliceReason, to?: Readonly<Vec3>): void {
    const brain = world.requireComponent(id, PoliceBrainComponent);
    const { job: from } = brain.order;
    if (from === job && !to) return;
    // Taken from the chase for a roadblock, it goes on with the chase after it.
    const then = job === 'block' && brain.chasing ? 'chase' : 'patrol';
    this.give(world, id, brain, { job, then, why, to: to ? this.place(world, to) : null });
  }

  /** The chase is over for this unit; one that stands in a roadblock stays there. */
  public endChase(world: ECSWorld, id: EntityId, why: PoliceReason): void {
    const brain = world.requireComponent(id, PoliceBrainComponent);
    if (brain.order.job === 'chase') this.order(world, id, 'patrol', why);
    else if (brain.order.then === 'chase') brain.order = { ...brain.order, then: 'patrol' };
  }

  /** Its roadblock is over: on with what it did before. */
  public liftBlock(world: ECSWorld, id: EntityId): void {
    const { order } = world.requireComponent(id, PoliceBrainComponent);
    if (order.job === 'block') this.order(world, id, order.then, 'lifted');
  }

  /** Out of the chase and out of any roadblock. */
  public release(world: ECSWorld, id: EntityId, why: PoliceReason): void {
    const { job } = world.requireComponent(id, PoliceBrainComponent).order;
    if (job === 'chase' || job === 'block') this.order(world, id, 'patrol', why);
  }

  /** Something the units, the helicopter or a witness tell, about the place `at`. */
  public report(world: ECSWorld, kind: PoliceReportKind, at: Readonly<Vec3>, id?: EntityId): void {
    const unit = id === undefined ? 0 : world.requireComponent(id, PoliceBrainComponent).unit;
    this.tell(world, new PoliceReportEvent(kind, unit, this.place(world, at)));
  }

  public takeNews(): readonly PoliceNews[] {
    const { news } = this;
    if (news.length > 0) this.news = [];
    return news;
  }

  private give(world: ECSWorld, id: EntityId, brain: PoliceBrainComponent, order: PoliceOrder): void {
    const { job: from } = brain.order;
    brain.order = order;
    // What each does on the chase is worked out every step (ChaseDesk, TeamDesk).
    if (order.job !== 'chase') brain.role = order.job === 'block' ? 'blocker' : 'patrol';
    const { position } = world.requireComponent(id, KinematicBodyComponent).body;
    this.tell(world, new PoliceOrderEvent(id, brain.unit, from, order.job, order.why, this.place(world, position), order.to));
  }

  private tell(world: ECSWorld, news: PoliceNews): void {
    this.news.push(news);
    if (news instanceof PoliceOrderEvent) world.events.send(PoliceOrderEvent, news);
    else world.events.send(PoliceReportEvent, news);
  }

  private place(world: ECSWorld, { x, y, z }: Readonly<Vec3>): PolicePlace {
    const graph = world.getResource(CityResource)?.city.roadGraph;
    return { x, y, z, node: graph?.edges ? nearestNodeAt(graph, x, y, z) : -1 };
  }
}
