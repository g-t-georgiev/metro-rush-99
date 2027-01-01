import type { ECSWorld } from '@metro/shared';
import { flatLength, lerp, vec3 } from '../../engine/math';
import type { StaticCollider } from '../../engine/physics';
import type { Steps } from '../../engine/steps';
import type { CityBake } from '../../game/cityBake';
import type { CitySim } from '../../game/citySim';
import { buildSidewalkNetwork, isWalkClear, type SidewalkNetwork, sidewalkNetworkSteps, type SidewalkSegment } from '../../game/pedestrianRules';
import { PedestrianBrainComponent } from '../components';
import { pointInsideWallOrWater } from './walls';

const sidewalkNetworkCache = new WeakMap<CityBake, SidewalkNetwork>();

/** Works out where people may walk ahead of the first step, which otherwise does it in one go. */
export function* prepareSidewalks(city: CitySim): Steps<void> {
  const { bake } = city;
  if (bake.sidewalkEdges.length === 0 || sidewalkNetworkCache.has(bake)) return;
  const near: StaticCollider[] = [];
  const isBlocked = (x: number, z: number) => pointInsideWallOrWater(city, x, z, near);
  sidewalkNetworkCache.set(bake, yield* sidewalkNetworkSteps(bake.roadGraph.nodes, bake.sidewalkEdges, bake.roadGraph.crosswalks ?? [], bake.groundEdges, isBlocked));
}

export function getSidewalkNetwork(
  bake: CityBake | undefined,
  isBlocked: ((x: number, z: number) => boolean) | undefined,
): SidewalkNetwork | null {
  if (!bake || !bake.sidewalkEdges || bake.sidewalkEdges.length === 0) return null;
  let net = sidewalkNetworkCache.get(bake);
  if (!net) {
    net = buildSidewalkNetwork(
      bake.roadGraph.nodes,
      bake.sidewalkEdges,
      bake.roadGraph.crosswalks ?? [],
      bake.groundEdges,
      isBlocked,
    );
    sidewalkNetworkCache.set(bake, net);
  }
  return net;
}

/** Puts a walker down on a sidewalk strip, part of the way along it. */
export function placeOnStrip(ped: PedestrianBrainComponent, seg: SidewalkSegment, walkT: number, walkDir: number): void {
  vec3.set(ped.homeA, seg.ax, 0, seg.az);
  vec3.set(ped.homeB, seg.bx, 0, seg.bz);
  ped.walkT = walkT;
  ped.walkDir = walkDir;
  ped.routeSegKey = seg.key;
  ped.errandQueue.length = 0;
  ped.crossing = null;
  ped.glideSteps = 0;
  ped.walkSpeed = ped.baseWalkSpeed;
  vec3.set(ped.position, lerp(seg.ax, seg.bx, walkT), 0, lerp(seg.az, seg.bz, walkT));
  ped.headingRad = Math.atan2(-(seg.bx - seg.ax) * walkDir, -(seg.bz - seg.az) * walkDir);
  vec3.copy(ped.prevPosition, ped.position);
  ped.prevHeadingRad = ped.headingRad;
}

/** Walkers whose laid-out walk leads over a road start on the nearest sidewalk instead. */
export function settleWalkers(world: ECSWorld, net: SidewalkNetwork): void {
  const peds = world.query(PedestrianBrainComponent);
  for (let i = 0; i < peds.length; i++) {
    const ped = world.requireComponent(peds[i], PedestrianBrainComponent);
    if (ped.pauseMaxSec > 0) continue;
    const { homeA: a, homeB: b } = ped;
    if (ped.crossing ? !net.onRoad(a.x, a.z) && !net.onRoad(b.x, b.z) : isWalkClear(net, a.x, a.z, b.x, b.z)) continue;
    let best: SidewalkSegment | null = null;
    let bestDist = Infinity;
    for (const seg of net.segments) {
      if (seg.crossing) continue;
      const d = flatLength((seg.ax + seg.bx) * 0.5 - ped.position.x, (seg.az + seg.bz) * 0.5 - ped.position.z);
      if (d < bestDist) {
        best = seg;
        bestDist = d;
      }
    }
    if (best) placeOnStrip(ped, best, 0.1 + ((i * 17) % 80) * 0.01, i % 2 === 0 ? 1 : -1);
  }
}
