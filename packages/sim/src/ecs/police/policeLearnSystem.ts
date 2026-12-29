import { ECSWorld, System, SystemContext } from '@metro/shared';
import { exitBehind, learnExits } from '../../game/escapeStreets';
import { roadUnder } from '../../game/policeTactics';
import { edgesNear } from '../../game/roadNetwork';
import { CityResource } from '../resources';
import { PoliceState } from './policeState';

/** How often it looks which street the player is on, s. */
const LOOK_SEC = 0.25;
/** Slower than this the player goes nowhere, m/s. */
const DRIVES_MS = 3;
/** Unseen for this share of the time it takes, the player got away; else the chase ended some other way. */
const GOT_AWAY_SHARE = 0.9;

/**
 * Remembers how the player gets away (`learn` in the police JSON): the way they
 * left each junction shortly before nobody saw them any more and just after.
 * Roadblocks and the search for them count on it. Runs right after the heat
 * system, on the very step a chase ends.
 */
export class PoliceLearnSystem extends System {
  public readonly name = 'PoliceLearnSystem';

  constructor(private readonly state: PoliceState) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { learn, lose } = s.tuning;
    if (learn.streets === 0) return;
    s.learnSec += ctx.dt;
    // Set by the chase system, so still as it was a step ago.
    if (!s.anyChasing) {
      if (s.taken.length > 0) s.taken = [];
      s.onFrom = s.onTo = -1;
      return;
    }
    const hiddenFrom = s.learnSec - s.hiddenSec;
    if (s.chaseCandidates.length === 0) {
      const needSec = Math.min(s.step.loseAfterSec, lose.hiddenSec[0]) * GOT_AWAY_SHARE;
      if (!s.step.immune && !s.arresting && s.hiddenSec >= needSec) {
        const taken = s.taken.filter((e) => e.sec >= hiddenFrom - learn.beforeSec && e.sec <= hiddenFrom + learn.afterSec);
        if (taken.length > 0) s.exits = learnExits(s.exits, taken, learn);
      }
      s.taken = [];
      return;
    }

    s.streetLookSec -= ctx.dt;
    if (s.streetLookSec > 0) return;
    s.streetLookSec = LOOK_SEC;
    const { position: p, velocity: v } = s.step.player;
    if (s.step.speedMs < DRIVES_MS) return;
    const { nodes, edges = [] } = world.requireResource(CityResource).city.roadGraph;
    const road = roadUnder({ nodes, edges: edgesNear(nodes, edges, p.x, p.z) }, p.x, p.y, p.z, v.x / s.step.speedMs, v.z / s.step.speedMs);
    if (!road || (road.from.id === s.onFrom && road.to.id === s.onTo)) return;
    s.onFrom = road.from.id;
    s.onTo = road.to.id;
    const exit = exitBehind(nodes, road.from.id, road.to.id);
    const last = s.taken[s.taken.length - 1];
    if (!exit || (last && last.at === exit.at && last.to === exit.to)) return;
    // Never changed in place: a rewind keeps the lists as they were.
    s.taken = [...s.taken.filter((e) => e.sec >= hiddenFrom - learn.beforeSec), { ...exit, sec: s.learnSec }];
  }
}
