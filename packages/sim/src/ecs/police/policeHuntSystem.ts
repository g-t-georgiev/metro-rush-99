import { createRng } from '@metro/content';
import { ECSWorld, EntityId, System, SystemContext } from '@metro/shared';
import { Vec3 } from '../../engine/math';
import { CitySim } from '../../game/citySim';
import { nearestRoadNode } from '../../game/roadRoute';
import { DEFAULT_RIDE_M } from '../aiSystems';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent, SteeringComponent } from '../components';
import { CityResource } from '../resources';
import { PoliceDriving } from './policeDriving';
import { PoliceState, replan } from './policeState';

/**
 * Looks for a player who hides, where the mission orders it: every so often
 * somebody reports them, roughly, and the nearest free cars search the streets
 * round that place. Whoever sees them gives chase; after it the search goes on
 * from where they were last seen.
 */
export class PoliceHuntSystem extends System {
  public readonly name = 'PoliceHuntSystem';
  private readonly random = createRng(23);
  /** Where the player is said to be, and seconds until the next report. */
  private readonly tip: Vec3 = { x: 0, y: 0, z: 0 };
  private tipSec = 0;
  private wasChasing = false;

  constructor(private readonly state: PoliceState,
    private readonly driving: PoliceDriving,
  ) {
    super();
  }

  public update(world: ECSWorld, ctx: SystemContext): void {
    const { state: s } = this;
    const { cops, hunt } = s.step;
    const chasing = s.chaseCandidates.length > 0;
    // Those on a chase know where the player is, and call whom they need.
    if (!hunt || chasing) {
      for (const id of cops) this.callOff(world.requireComponent(id, PoliceBrainComponent));
      this.wasChasing = hunt && chasing;
      this.tipSec = 0;
      return;
    }
    const { city } = world.requireResource(CityResource);
    this.tipSec -= ctx.dt;
    if (this.wasChasing || this.tipSec <= 0) this.report(world);
    this.wasChasing = false;
    for (const id of cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (p.hunting) this.search(world, city, id, p, ctx.dt);
    }
  }

  private callOff(p: PoliceBrainComponent): void {
    if (!p.hunting) return;
    p.hunting = false;
    p.offRoute = true;
  }

  /** A new report, and the cars that look into it: the nearest free ones. */
  private report(world: ECSWorld): void {
    const { state: s, tip } = this;
    const { cops, player } = s.step;
    const { cars, tipSec, tipOffM } = s.tuning.hunt;
    if (this.wasChasing) Object.assign(tip, { x: s.seenX, y: s.seenY, z: s.seenZ });
    else {
      const angle = this.random() * Math.PI * 2;
      const off = Math.sqrt(this.random()) * tipOffM;
      Object.assign(tip, { x: player.position.x + Math.cos(angle) * off, y: player.position.y, z: player.position.z + Math.sin(angle) * off });
    }
    this.tipSec = tipSec;
    s.calls.push({ kind: 'tip', x: tip.x, z: tip.z });

    const distance = (id: EntityId) => {
      const { position } = world.requireComponent(id, KinematicBodyComponent).body;
      return Math.hypot(position.x - tip.x, position.z - tip.z);
    };
    const free = cops.filter((id) => {
      const p = world.requireComponent(id, PoliceBrainComponent);
      return world.requireComponent(id, ActiveComponent).active && !p.wrecked && !p.roadblock;
    });
    const sent = new Set(free.sort((a, b) => distance(a) - distance(b)).slice(0, cars));
    for (const id of cops) {
      const p = world.requireComponent(id, PoliceBrainComponent);
      if (!sent.has(id)) {
        this.callOff(p);
        continue;
      }
      p.hunting = true;
      p.searchTimer = 0;
      p.searchLeg = 0;
      replan(p);
    }
  }

  /** Drives one car to a junction near the reported place, then to another. */
  private search(world: ECSWorld, city: CitySim, id: EntityId, p: PoliceBrainComponent, dt: number): void {
    const { state: s } = this;
    const steer = world.requireComponent(id, SteeringComponent);
    if (p.wrecked || !world.requireComponent(id, ActiveComponent).active) {
      this.callOff(p);
      steer.stop();
      return;
    }
    const { hunt, search } = s.tuning;
    const kin = world.requireComponent(id, KinematicBodyComponent);
    const { x, z } = kin.body.position;
    p.searchLegSec += dt;
    if (p.searchLeg === 0 || p.searchLegSec > hunt.legSec || Math.hypot(p.lastKnownX - x, p.lastKnownZ - z) < search.reachedM) {
      const angle = this.random() * Math.PI * 2;
      const off = Math.sqrt(this.random()) * hunt.areaM;
      const node = city.roadGraph.nodes[nearestRoadNode(city.roadGraph, this.tip.x + Math.cos(angle) * off, this.tip.z + Math.sin(angle) * off)];
      p.lastKnownX = node?.x ?? this.tip.x;
      p.lastKnownY = node ? (node.y ?? 0) + DEFAULT_RIDE_M : this.tip.y;
      p.lastKnownZ = node?.z ?? this.tip.z;
      p.searchLeg++;
      p.searchLegSec = 0;
      p.replanSec = p.sightCheckSec = 0;
    }
    const way = this.driving.chaseWaypoint(city, p, kin, p.lastKnownX, p.lastKnownY, p.lastKnownZ, dt);
    steer.seek(way.x, way.z, Math.min(hunt.speedMs, this.driving.limitMs), 3.2, this.driving.grip(kin.vehicle));
  }
}
