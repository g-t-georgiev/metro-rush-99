import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
} from '@metro/sim/ecs/components';
import { AgentImpactEvent } from '@metro/sim/ecs/events';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, RaycastVehicle, SpatialHashGrid, StaticCollider } from '@metro/sim/engine/physics';
import type { CityWorld } from '../src/game/cityBuilder';
import { midtownRoadNodes } from './midtown';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { distancePastRoadblock, leavesRoadblock, pickRoadblockSite } from '@metro/sim/game/policeTactics';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const nodes = midtownRoadNodes();

describe('roadblock placement', () => {
  test('goes up just short of the next junction ahead on the same street', () => {
    // Heading east along z=-120 from x=-200: junctions at -120 (80 m, too close) and -30 (170 m).
    const site = pickRoadblockSite({ nodes }, { x: -200, z: -120 }, 30, 0.5);
    expect(site).not.toBeNull();
    expect(site!.z).toBe(-120);
    expect(site!.x).toBe(-30 - 18);
    expect([site!.dirX, site!.dirZ]).toEqual([1, 0]);
  });

  test('none when the player is off the street grid or nothing lies ahead', () => {
    expect(pickRoadblockSite({ nodes }, { x: -165, z: -75 }, 30, 0)).toBeNull(); // mid-block
    expect(pickRoadblockSite({ nodes }, { x: 250, z: -120 }, 30, 0)).toBeNull(); // heading off the map
    expect(pickRoadblockSite({ nodes }, { x: 0, z: -120 }, 0, 0)).toBeNull(); // standing still
  });

  test('it follows a street that bends, and stands square across it there', () => {
    // East for 60 m, then north-east; the junction at the end is 160 m on.
    const bent: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, neighbors: [1] },
      { id: 1, x: 60, z: 0, neighbors: [0, 2] },
      { id: 2, x: 140, z: -60, neighbors: [1, 3, 4] },
      { id: 3, x: 200, z: 0, neighbors: [2] },
      { id: 4, x: 200, z: -120, neighbors: [2] },
    ];
    const edges = [
      { a: 0, b: 1, halfWidth: 6, path: true },
      { a: 1, b: 2, halfWidth: 6, path: true },
    ];
    const site = pickRoadblockSite({ nodes: bent, edges }, { x: 0, y: 0.6, z: 2 }, 20, 0)!;
    expect([site.dirX, site.dirZ]).toEqual([0.8, -0.6]);
    expect(site.halfWidth).toBe(6);
    expect(Math.hypot(site.x - 140, site.z + 60)).toBeCloseTo(18);
  });

  test('its cops leave it once the player is past, turns round or stops nearby', () => {
    const site = { x: 100, z: 0, dirX: 1, dirZ: 0, halfWidth: 5 };
    expect(leavesRoadblock(site, { x: 40, z: 0 }, { x: 25, z: 0 })).toBe(false); // still coming
    expect(leavesRoadblock(site, { x: 110, z: 0 }, { x: 25, z: 0 })).toBe(true);
    expect(leavesRoadblock(site, { x: 60, z: 0 }, { x: -20, z: 0 })).toBe(true);
    expect(leavesRoadblock(site, { x: 60, z: 0 }, { x: 0, z: 0 })).toBe(true);
    expect(leavesRoadblock(site, { x: -60, z: 0 }, { x: 0, z: 0 })).toBe(false); // too far off to matter
  });

  test('distance past a roadblock', () => {
    const site = { x: 100, z: 0, dirX: 1, dirZ: 0 };
    expect(distancePastRoadblock(site, 60, 3)).toBe(-40);
    expect(distancePastRoadblock(site, 150, -2)).toBe(50);
  });
});

function setup(walls: StaticCollider[] = []) {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(walls);
  world.setResource(
    CityResource,
    new CityResource({ spatialGrid, roadGraph: { nodes } } as unknown as CityWorld),
  );
  const player = new RaycastVehicle(-200, 0.85, -120, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(
    world.createEntity(),
    PlayerVehicleComponent,
    new PlayerVehicleComponent(player),
  );
  const police = new PolicePursuitSystem();
  police.density = 1;
  world.addFixedSystem(police);
  const addCop = (x: number, z: number): number => {
    const b: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
    const id = world.createEntity();
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(b))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, PoliceBrainComponent, new PoliceBrainComponent());
    return id;
  };
  return { world, player, police, addCop };
}

const chase = (world: ECSWorld, id: number) => {
  const brain = world.requireComponent(id, PoliceBrainComponent);
  Object.assign(brain, CHASING);
  brain.heatTimer = POLICE_TUNING.lose.hiddenSec[0];
};

describe('losing the police', () => {
  // The player is at (-200, -120); this wall stands between it and anyone north of it.
  const wall: StaticCollider = { kind: 'box', min: { x: -260, y: 0, z: -100 }, max: { x: -140, y: 20, z: -96 } };
  const steps = (world: ECSWorld, from: number, sec: number) => {
    for (let i = 0; i < sec / DT; i++) world.stepFixed(DT, from + i * DT);
  };

  test('a cop who sees the player never gives up', () => {
    const { world, police, addCop } = setup();
    const id = addCop(-200, -30);
    chase(world, id);
    steps(world, 0, 40);
    expect(world.requireComponent(id, PoliceBrainComponent).chasing).toBe(true);
    expect(police.searching).toBe(false);
  });

  test('out of sight they search, then give up after the time for the heat', () => {
    const { world, police, addCop } = setup([wall]);
    const id = addCop(-200, -30);
    chase(world, id);
    const brain = world.requireComponent(id, PoliceBrainComponent);
    const [hidden] = POLICE_TUNING.lose.hiddenSec;
    steps(world, 0, hidden - 1);
    expect(brain.chasing).toBe(true);
    expect(police.searching).toBe(true);
    steps(world, hidden, 2);
    expect(brain.chasing).toBe(false);
    expect(police.anyChasing).toBe(false);
    expect(police.searching).toBe(false);
  });

  test('they look further and further round where the player was last seen', () => {
    const { world, player, addCop } = setup();
    const id = addCop(-200, -60);
    chase(world, id);
    steps(world, 0, 0.5);
    // Gone in an instant, far out of sight.
    vec3.set(player.position, 900, 0.85, 900);
    const { body } = world.requireComponent(id, KinematicBodyComponent);
    const brain = world.requireComponent(id, PoliceBrainComponent);
    const far: number[] = [];
    let leg = 0;
    for (let i = 0; i < 9 / DT; i++) {
      world.stepFixed(DT, 1 + i * DT);
      // Put it wherever it wants to look, so it goes on to the next place.
      if (brain.searchLeg !== leg) {
        leg = brain.searchLeg;
        far.push(Math.hypot(brain.lastKnownX + 200, brain.lastKnownZ + 120));
      } else if (i % 60 === 0) {
        vec3.set(body.position, brain.lastKnownX, 0.7, brain.lastKnownZ);
      }
    }
    expect(far.length).toBeGreaterThan(3);
    expect(far[0]).toBeLessThan(10);
    expect(Math.max(...far.slice(-3))).toBeGreaterThan(50);
  });

  test('a chase that starts out of sight starts from where the player is', () => {
    const { world, addCop } = setup([wall]);
    const id = addCop(-200, -30);
    chase(world, id);
    world.stepFixed(DT, 0);
    const brain = world.requireComponent(id, PoliceBrainComponent);
    expect([brain.lastKnownX, brain.lastKnownZ]).toEqual([-200, -120]);
  });

  test('one cop who sees the player keeps the others on it', () => {
    const { world, addCop } = setup([wall]);
    const blind = addCop(-200, -30);
    const sees = addCop(-200, -170);
    chase(world, blind);
    chase(world, sees);
    steps(world, 0, 30);
    expect(world.requireComponent(blind, PoliceBrainComponent).chasing).toBe(true);
  });

  test('a cop on patrol minds speeding only where it can see it', () => {
    for (const [walls, noticed] of [[[wall], false], [[], true]] as const) {
      const { world, player, addCop } = setup([...walls]);
      const id = addCop(-200, -85);
      vec3.set(player.velocity, 40, 0, 0);
      steps(world, 0, 0.5);
      expect(world.requireComponent(id, PoliceBrainComponent).chasing).toBe(noticed);
    }
  });
});

describe('ramming', () => {
  test('a chasing cop close behind lunges at the player faster than it chases', () => {
    const { world, player, addCop } = setup();
    vec3.set(player.velocity, 0, 0, -6); // driving: round a parked car they wait instead
    const far = addCop(-200, -40); // 80 m away
    const near = addCop(-200, -108); // 12 m away
    chase(world, far);
    chase(world, near);
    world.stepFixed(DT, 0);
    const farSteer = world.requireComponent(far, SteeringComponent);
    const nearSteer = world.requireComponent(near, SteeringComponent);
    expect(nearSteer.targetSpeed).toBeGreaterThan(farSteer.targetSpeed);
    expect(nearSteer.turnRate).toBeGreaterThan(farSteer.turnRate);
  });

  test('after a ram it backs off for a moment, then comes again', () => {
    const { world, player, addCop } = setup();
    vec3.set(player.velocity, 0, 0, -6); // driving: round a parked car they wait instead
    const id = addCop(-200, -108);
    chase(world, id);
    world.stepFixed(DT, 0);
    const lunge = world.requireComponent(id, SteeringComponent).targetSpeed;

    world.events.send(AgentImpactEvent, new AgentImpactEvent(id, 9));
    world.events.swap();
    world.stepFixed(DT, DT);
    expect(world.requireComponent(id, SteeringComponent).targetSpeed).toBeLessThan(lunge * 0.6);

    for (let i = 0; i < 90; i++) world.stepFixed(DT, DT * (i + 2));
    expect(world.requireComponent(id, SteeringComponent).targetSpeed).toBe(lunge);
  });
});

describe('roadblocks during a chase', () => {
  test('out-of-sight patrol cars close the street ahead, then join the chase once passed', () => {
    const { world, player, police, addCop } = setup();
    const chaser = addCop(-215, -120);
    const patrolA = addCop(150, 240); // far away: can be called in
    const patrolB = addCop(-210, 240);
    // The street is 20 m wide: it takes three or four.
    const more = [addCop(240, 240), addCop(60, 240)];
    const nearby = addCop(-190, -100); // too close to the player to vanish
    chase(world, chaser);
    vec3.set(player.velocity, 30, 0, 0); // fleeing east at 108 km/h

    // One cop has to be after the player for a while (heat 2) before others are called in.
    for (let i = 0; i < 60 * 6; i++) world.stepFixed(DT, i * DT);
    expect(police.heatLevel).toBe(1);
    expect(police.roadblock).toBeNull();
    for (let i = 60 * 6; i < 60 * 24; i++) world.stepFixed(DT, i * DT);
    const block = police.roadblock;
    expect(block).not.toBeNull();
    expect(block!.cops.length).toBeGreaterThanOrEqual(3);
    for (const id of block!.cops) expect([patrolA, patrolB, ...more]).toContain(id);
    expect(world.requireComponent(nearby, PoliceBrainComponent).roadblock).toBe(false);
    for (const id of block!.cops) {
      const b = world.requireComponent(id, KinematicBodyComponent).body;
      expect(Math.abs(b.position.z + 120)).toBeLessThan(10); // on the street
      expect(Math.abs(Math.sin(b.headingRad))).toBeLessThan(Math.sin((POLICE_TUNING.roadblock.maxTurnDeg * Math.PI) / 180) + 1e-6); // more or less broadside to it
      expect(world.requireComponent(id, SteeringComponent).hasTarget).toBe(false);
    }

    // Player blasts through and keeps going.
    vec3.set(player.position, block!.site.x + 20, 0.85, -120);
    for (let i = 0; i < 30; i++) world.stepFixed(DT, 24 + i * DT);
    expect(police.roadblock).toBeNull();
    for (const id of block!.cops) {
      expect(world.requireComponent(id, PoliceBrainComponent).roadblock).toBe(false);
      expect(world.requireComponent(id, PoliceBrainComponent).chasing).toBe(true);
    }
  });

  test('with too few cars to close the street there is no roadblock', () => {
    const { world, player, police, addCop } = setup();
    chase(world, addCop(-215, -120));
    addCop(150, 240);
    addCop(-210, 240);
    vec3.set(player.velocity, 30, 0, 0);
    for (let i = 0; i < 60 * 30; i++) {
      world.stepFixed(DT, i * DT);
      expect(police.roadblock).toBeNull();
    }
  });

  test('ramming a roadblock car puts it on the chase', () => {
    const { world, player, police, addCop } = setup();
    const chaser = addCop(-215, -120);
    const a = addCop(150, 240);
    for (const x of [-210, 60, 240]) addCop(x, 240);
    chase(world, chaser);
    vec3.set(player.velocity, 30, 0, 0);
    for (let i = 0; i < 60 * 24; i++) world.stepFixed(DT, i * DT);
    expect(police.roadblock).not.toBeNull();

    world.events.send(AgentImpactEvent, new AgentImpactEvent(a, 12));
    world.events.swap();
    world.stepFixed(DT, 24);
    const brain = world.requireComponent(a, PoliceBrainComponent);
    expect(brain.roadblock).toBe(false);
    expect(brain.chasing).toBe(true);

    // Nobody rams the player for a moment after that; then they do again. (Too slow for the team to form up.)
    vec3.set(player.velocity, POLICE_TUNING.team.minSpeedMs - 1, 0, 0);
    const other = addCop(player.position.x - 12, player.position.z);
    chase(world, other);
    const speedOf = () => world.requireComponent(other, SteeringComponent).targetSpeed;
    world.stepFixed(DT, 24.1);
    const easedOff = speedOf();
    for (let i = 0; i < POLICE_TUNING.roadblock.noPinSec / DT; i++) world.stepFixed(DT, 24.2 + i * DT);
    expect(speedOf()).toBeGreaterThan(easedOff * 1.5);
  });
});
