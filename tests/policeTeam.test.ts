import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { AgentLocomotionSystem } from '@metro/sim/ecs/agentSystems';
import { PolicePursuitSystem } from '@metro/sim/ecs/police/policePursuitSystem';
import {
  ActiveComponent,
  KinematicBodyComponent,
  PlayerVehicleComponent,
  PoliceBrainComponent,
  RouteFollowerComponent,
  SteeringComponent,
} from '@metro/sim/ecs/components';
import { PoliceRecoverySystem } from '@metro/sim/ecs/policeRecoverySystem';
import { CityResource } from '@metro/sim/ecs/resources';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, RaycastVehicle, resolveVehicleAgentCollision, SpatialHashGrid, StaticCollider } from '@metro/sim/engine/physics';
import type { CityRoadNode } from '@metro/sim/game/cityBake';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { inTeamFrame, pickCatchUpSpot, teamAim, TeamFrame } from '@metro/sim/game/policeTactics';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import type { CityWorld } from '../src/game/cityBuilder';
import { CHASING, ON_PATROL } from './policeJobs';

const DT = 1 / 60;
const { team: TEAM, nudge: NUDGE, catchUp: CATCH_UP, wreck: WRECK } = POLICE_TUNING;

/** A square grid of streets, 100 m apart. */
const SIZE = 13;
const nodes: CityRoadNode[] = [];
for (let r = 0; r < SIZE; r++) {
  for (let c = 0; c < SIZE; c++) {
    const id = r * SIZE + c;
    const neighbors = [c > 0 && id - 1, c < SIZE - 1 && id + 1, r > 0 && id - SIZE, r < SIZE - 1 && id + SIZE].filter((n) => n !== false);
    nodes.push({ id, x: (c - 6) * 100, z: (r - 6) * 100, neighbors });
  }
}

function setup(walls: StaticCollider[] = []) {
  const world = new ECSWorld();
  const spatialGrid = new SpatialHashGrid(36);
  spatialGrid.build(walls);
  world.setResource(CityResource, new CityResource({ spatialGrid, roadGraph: { nodes } } as unknown as CityWorld));
  const player = new RaycastVehicle(0, 0.7, 0, 0);
  player.applyArchetype(getVehicleArchetype('kestrel_gt'));
  world.addComponent(world.createEntity(), PlayerVehicleComponent, new PlayerVehicleComponent(player));
  const police = new PolicePursuitSystem();
  police.density = 1;
  world.addFixedSystem(new PoliceRecoverySystem(police)).addFixedSystem(police).addFixedSystem(new AgentLocomotionSystem());
  const addCop = (x: number, z: number, chasing: boolean, vehicle: RaycastVehicle | null = null) => {
    const body: AgentPhysicsBody = { position: vec3.create(x, 0.7, z), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
    const id = world.createEntity();
    const brain = new PoliceBrainComponent();
    Object.assign(brain, chasing ? CHASING : ON_PATROL);
    brain.heatTimer = chasing ? 10 : 0;
    world
      .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body, vehicle))
      .addComponent(id, SteeringComponent, new SteeringComponent())
      .addComponent(id, ActiveComponent, new ActiveComponent(true))
      .addComponent(id, RouteFollowerComponent, new RouteFollowerComponent(0, 1))
      .addComponent(id, PoliceBrainComponent, brain);
    return { id, body, brain };
  };
  /** Drives the player straight on, away from +z, for `sec`. */
  const drive = (sec: number, speedMs: number, each?: () => void) => {
    vec3.set(player.velocity, 0, 0, -speedMs);
    for (let i = 0; i < sec / DT; i++) {
      player.position.z -= speedMs * DT;
      world.stepFixed(DT, i * DT);
      each?.();
    }
  };
  return { world, player, police, addCop, drive };
}

describe('places round the player', () => {
  const frame: TeamFrame = { x: 10, z: 20, dirX: 0, dirZ: -1, speedMs: 25 };

  test('ahead and to the right are measured along the way they drive', () => {
    expect(inTeamFrame(frame, 13, 15)).toEqual({ alongM: 5, rightM: 3 });
  });

  test('in its place a cop goes as fast as the player; behind it faster, past it slower', () => {
    const speedAt = (alongM: number) => teamAim(frame, 10 + TEAM.sideM, 20 - alongM, 25, 'box', 1).speedMs;
    expect(speedAt(TEAM.aheadM)).toBeCloseTo(25);
    expect(speedAt(-10)).toBeGreaterThan(30);
    expect(speedAt(6)).toBeLessThan(25);
  });

  test('it goes out to the side before it draws level', () => {
    // Right behind the bumper: no faster than the player until it is clear of them.
    const aim = teamAim(frame, 10, 25, 25, 'box', 1);
    expect(aim.speedMs).toBeLessThan(25);
    expect(aim.x).toBeCloseTo(10 + TEAM.sideM);
  });
});

describe('police teamwork', () => {
  test('one follows and one drives on either side; a fourth waits behind', () => {
    const { player, police, addCop, drive } = setup();
    const cops = [addCop(1, 14, true), addCop(-3, 22, true), addCop(3, 30, true), addCop(0, 38, true)];
    let boxed = 0;
    drive(20, 22, () => {
      const at = cops.map(({ body }) => inTeamFrame({ x: player.position.x, z: player.position.z, dirX: 0, dirZ: -1, speedMs: 22 }, body.position.x, body.position.z));
      const beside = (sign: number) => at.some((p) => Math.abs(p.alongM) < 4.5 && p.rightM * sign > 1.2 && p.rightM * sign < 4);
      if (beside(-1) && beside(1) && at.filter((p) => p.alongM < -5).length === 2) boxed++;
    });
    expect(police.heatLevel).toBeGreaterThanOrEqual(TEAM.minHeat);
    expect(boxed * DT).toBeGreaterThan(4);
  });

  test('the one behind goes for a rear wheel now and then, not all the time', () => {
    const { player, addCop, drive } = setup();
    const { body, brain } = addCop(0.5, 14, true);
    addCop(0, 200, true);
    addCop(0, 210, true);
    let touching = false;
    let tries = 0;
    drive(30, 22, () => {
      const { alongM, rightM } = inTeamFrame({ x: player.position.x, z: player.position.z, dirX: 0, dirZ: -1, speedMs: 22 }, body.position.x, body.position.z);
      const now = alongM > -5 && alongM < 1 && Math.abs(rightM) < 1.6;
      if (now && !touching) tries++;
      touching = now;
    });
    expect(brain.chasing).toBe(true);
    expect(tries).toBeGreaterThan(0);
    expect(tries).toBeLessThan(30 / NUDGE.againSec + 1);
  });

  test('a player who creeps along is not boxed in', () => {
    const { addCop, drive, police } = setup();
    for (const z of [14, 22, 30]) addCop(0, z, true);
    drive(1, TEAM.minSpeedMs - 1);
    expect(police.heatLevel).toBeGreaterThanOrEqual(TEAM.minHeat);
    expect(police.state.tail).toBe(-1);
  });

  test('a brush leaves a cop in control, a crash does not', () => {
    const stun = (closingMs: number) => {
      const player = new RaycastVehicle(0, 0.7, 0, 0);
      player.applyArchetype(getVehicleArchetype('kestrel_gt'));
      const cop: AgentPhysicsBody = { position: vec3.create(1.8, 0.7, 0), velocity: vec3.create(-closingMs, 0, 0), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0, halfWidth: 0.95, halfLength: 2.2 };
      expect(resolveVehicleAgentCollision(player, cop).collided).toBe(true);
      return cop.stunTimer;
    };
    expect(stun(0.4)).toBeLessThan(0.2);
    expect(stun(8)).toBeGreaterThan(1);
  });
});

describe('back into the chase, out of sight', () => {
  /** Tall buildings either side of the street the player is on (x = 0) hide all the others. */
  const walls: StaticCollider[] = [-1, 1].map((s) => ({ kind: 'box', min: { x: s * 50 - 40, y: 0, z: -590 }, max: { x: s * 50 + 40, y: 30, z: 590 } }));
  const distTo = (p: RaycastVehicle, b: AgentPhysicsBody) => Math.hypot(b.position.x - p.position.x, b.position.z - p.position.z);

  test('a cop left behind joins again from a hidden street, never in view', () => {
    const { player, addCop, drive } = setup(walls);
    addCop(0, 20, true); // sees the player
    const lost = addCop(300, -100, true);
    let last = { ...lost.body.position };
    let jumps = 0;
    // Fast enough for heat 2, which wants more cars than the one that is there.
    drive(CATCH_UP.afterSec + 1, POLICE_TUNING.heat.fastMs + 1, () => {
      const { x, z } = lost.body.position;
      if (Math.hypot(x - last.x, z - last.z) > 6) {
        jumps++;
        expect(Math.abs(x)).toBeGreaterThan(90); // not on the player's own street
        expect(distTo(player, lost.body)).toBeGreaterThan(CATCH_UP.minM - 10);
        expect(distTo(player, lost.body)).toBeLessThan(CATCH_UP.maxM + 10);
      }
      last = { ...lost.body.position };
    });
    expect(jumps).toBe(1);
  });

  test('with enough cops on the player, one left behind gives up instead', () => {
    const { addCop, drive } = setup(walls);
    const [near, far] = [addCop(0, 20, true), addCop(300, 0, true)];
    drive(CATCH_UP.afterSec + 1, 10);
    expect(near.brain.chasing).toBe(true);
    expect(far.brain.chasing).toBe(false);
  });

  test('in plain sight nobody is moved', () => {
    const { addCop, drive } = setup();
    addCop(0, 20, true);
    const lost = addCop(200, 0, true);
    let last = { ...lost.body.position };
    drive(CATCH_UP.afterSec + 1, POLICE_TUNING.heat.fastMs + 1, () => {
      const { x, z } = lost.body.position;
      expect(Math.hypot(x - last.x, z - last.z)).toBeLessThan(3);
      last = { ...lost.body.position };
    });
  });

  test('a hot chase short of cars calls in a hidden patrol car, a new one does not', () => {
    for (const hot of [false, true]) {
      const { police, addCop, drive } = setup(walls);
      const near = [addCop(0, 20, true)];
      if (hot) near.push(addCop(0, 30, true));
      const patrol = addCop(400, 0, false);
      // Two cops and a fast player are heat 2.
      drive(2, hot ? POLICE_TUNING.heat.fastMs + 1 : 15);
      expect(police.heatLevel).toBe(hot ? 2 : 1);
      expect(patrol.brain.chasing).toBe(hot);
    }
  });

  test('a wrecked cop drops out, stays put while seen, and is back repaired once hidden', () => {
    const { player, addCop, drive } = setup(walls);
    const car = new RaycastVehicle(0, 0.7, 60, 0);
    car.applyArchetype(getVehicleArchetype('interceptor_gt'));
    const cop = addCop(0, 60, true, car);
    addCop(0, 20, true);
    car.applyDamageImpulse(500);
    expect(car.health).toBe(0);
    drive(WRECK.staySec + 4, 0.1);
    expect(cop.brain.wrecked).toBe(true);
    expect(cop.brain.chasing).toBe(false);
    expect(Math.hypot(cop.body.position.x, cop.body.position.z - 60)).toBeLessThan(3);

    // Round the corner, out of its sight.
    vec3.set(player.position, 300, 0.7, 0);
    drive(1.5, 0.1);
    expect(cop.brain.wrecked).toBe(false);
    expect(car.health).toBe(100);
    expect(distTo(player, cop.body)).toBeGreaterThan(WRECK.minM - 10);
  });

  test('the spot is behind the player or to the side, on a street that is free', () => {
    for (let seed = 0; seed < 40; seed++) {
      const spot = pickCatchUpSpot(nodes, { x: 0, z: 0 }, { x: 0, z: -30 }, 145, 220, seed, (x) => x !== 200);
      expect(spot).not.toBeNull();
      expect(spot!.z).toBeGreaterThan(-60);
      expect(spot!.x).not.toBe(200);
      // Facing a road that brings it nearer.
      expect(-Math.sin(spot!.headingRad) * -spot!.x + -Math.cos(spot!.headingRad) * -spot!.z).toBeGreaterThan(0);
    }
    expect(pickCatchUpSpot(nodes, { x: 0, z: 0 }, { x: 0, z: 0 }, 145, 220, 0, () => false)).toBeNull();
  });
});
