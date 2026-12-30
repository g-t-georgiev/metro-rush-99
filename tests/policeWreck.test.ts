import { describe, expect, test } from 'bun:test';
import { createRng } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { AgentImpactEvent } from '@metro/sim/ecs/events';
import { vec3 } from '@metro/sim/engine/math';
import { AgentPhysicsBody, RaycastVehicle } from '@metro/sim/engine/physics';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { lineOfSightClear } from '@metro/sim/game/roadRoute';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { Simulation } from '@metro/sim/sim/Simulation';
import { PoliceLightsSystem } from '../src/ecs/agentVisualSystems';
import { EngineSoundComponent, RenderableComponent } from '../src/ecs/presentationComponents';
import type { RenderItem } from '../src/engine/renderer';
import { policeSmoke } from '../src/game/damageSmoke';
import { collectMinimapMarkers } from '../src/game/telemetry';
import { collectWorldSounds } from '../src/game/worldSounds';
import { CHASING, ON_PATROL, WAITING } from './policeJobs';

/* Play-test: a police car beside the player took no part in a running chase, even after being hit. */

const DT = 1 / 60;

function copWorld() {
  const world = new ECSWorld();
  const vehicle = new RaycastVehicle(0, 0.7, 0, 0);
  vehicle.applyArchetype(getVehicleArchetype('interceptor_gt'));
  const body: AgentPhysicsBody = { position: vec3.create(0, 0.7, 0), velocity: vec3.create(), mass: 1400, radius: 1.7, stunTimer: 0, headingRad: 0 };
  const id = world.createEntity();
  const brain = new PoliceBrainComponent();
  const item = { tint: [1, 1, 1, 1], braking: 0.85 } as unknown as RenderItem;
  world
    .addComponent(id, KinematicBodyComponent, new KinematicBodyComponent(body, vehicle))
    .addComponent(id, ActiveComponent, new ActiveComponent(true))
    .addComponent(id, EngineSoundComponent, new EngineSoundComponent('engine-v8'))
    .addComponent(id, PoliceBrainComponent, brain)
    .addComponent(id, RenderableComponent, new RenderableComponent([item]));
  world.addRenderSystem(new PoliceLightsSystem());
  const puffs = (sec: number) => {
    const random = createRng(3);
    let n = 0;
    for (let i = 0; i < sec / DT; i++) policeSmoke(world, { x: 10, z: 0 }, () => n++, random);
    return n;
  };
  return { world, vehicle, brain, item, puffs };
}

describe('a wrecked police car looks like one', () => {
  test('it smokes more the worse it is, and an unhurt one not at all', () => {
    const { vehicle, brain, puffs } = copWorld();
    expect(puffs(10)).toBe(0);
    vehicle.health = 60;
    const hurt = puffs(10);
    vehicle.health = 10;
    const worn = puffs(10);
    brain.wrecked = true;
    const wreck = puffs(10);
    expect(hurt).toBeGreaterThan(0);
    expect(worn).toBeGreaterThan(hurt * 1.5);
    expect(wreck).toBeGreaterThan(worn * 1.5);
  });

  test('its paint is dark, its nose pushed in and its lights stay off; repaired it is as new', () => {
    const { world, vehicle, brain, item } = copWorld();
    Object.assign(brain, CHASING);
    world.stepRender(0, DT, 0);
    expect(item.tint[0]).toBeGreaterThan(0.8);
    brain.wrecked = true;
    world.stepRender(0, DT, 1);
    expect(item.tint[0]).toBeLessThan(0.5);
    expect(item.deform?.[0]).toBeGreaterThan(0.5);
    expect(item.braking).toBe(0);
    Object.assign(brain, { ...ON_PATROL, wrecked: false });
    vehicle.repairAll();
    world.stepRender(0, DT, 2);
    expect(item.tint).toEqual([1, 1, 1, 1]);
    expect(item.deform).toEqual([0, 0, 0, 0]);
  });

  test('it is off the map, and its engine is silent', () => {
    const { world, brain } = copWorld();
    const seen = () => collectMinimapMarkers(world, { x: 0, z: 0 }).aiMarkers.filter((m) => m.kind === 'police').length;
    expect(seen()).toBe(1);
    expect(collectWorldSounds(world, 0, 0, 0, 0).length).toBe(1);
    brain.wrecked = true;
    expect(seen()).toBe(0);
    expect(collectWorldSounds(world, 0, 0, 0, 0).length).toBe(0);
  });
});

/** Puts a cop who minds its own business near a running chase, `times` over, and gives back who was still out of it after a second. */
function whoStaysOut(cityId: string, times: number, hit: boolean): string[] {
  const sim = new Simulation({ level: getLevel(cityId), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.police.density = 1;
  const { nodes, edges } = sim.city.roadGraph;
  const random = createRng(5);
  const long = edges!.filter((e) => Math.hypot(nodes[e.a].x - nodes[e.b].x, nodes[e.a].z - nodes[e.b].z) > 60);
  const cops = [...sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent)];
  expect(cops.length).toBeGreaterThan(3);
  const out: string[] = [];
  for (let k = 0; k < times; k++) {
    const edge = long[Math.floor(random() * long.length)];
    const a = nodes[edge.a];
    const b = nodes[edge.b];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const ux = (b.x - a.x) / length;
    const uz = (b.z - a.z) / length;
    const on = (along: number, aside = 0) => ({ x: a.x + ux * along - uz * aside, y: (a.y ?? 0) + (((b.y ?? 0) - (a.y ?? 0)) * along) / length, z: a.z + uz * along + ux * aside });
    const place = on(10);
    // Three are after the player; the first is on its round, waiting at the kerb or on its way back from a search.
    cops.forEach((id, i) => {
      const brain = sim.ecs.requireComponent(id, PoliceBrainComponent);
      const kin = sim.ecs.requireComponent(id, KinematicBodyComponent);
      const chasing = i > 0 && i < 4;
      kin.vehicle?.repairAll();
      Object.assign(brain, { wrecked: false, ...(chasing ? CHASING : i === 0 && k % 3 === 0 ? WAITING : ON_PATROL), heatTimer: chasing ? 10 : 0, seesPlayer: false, lookSec: 0, standby: i === 0 && k % 3 === 0, searchTimer: i === 0 && k % 3 === 1 ? 4 : 0 });
      brain.route.length = 0;
      if (i > 3) return;
      const at = i === 0 ? on(15 + random() * 25, (random() - 0.5) * 30) : on(10 - 6 * i);
      vec3.set(kin.body.position, at.x, at.y + (kin.body.rideHeight ?? 0.65), at.z);
      vec3.set(kin.body.velocity, 0, 0, 0);
      kin.body.headingRad = random() * Math.PI * 2;
      kin.body.stunTimer = 0;
      kin.capturePrev();
    });
    sim.police.roadblock = null;
    const brain = sim.ecs.requireComponent(cops[0], PoliceBrainComponent);
    const { position } = sim.ecs.requireComponent(cops[0], KinematicBodyComponent).body;
    let joined = false;
    for (let i = 0; i < 1 / DT && !joined; i++) {
      sim.holdAt({ x: place.x, y: place.y + 0.6, z: place.z, yawRad: Math.atan2(-ux, -uz) });
      if (hit) {
        // It has not looked round yet: only the hit tells it.
        brain.lookSec = 1;
        brain.seesPlayer = false;
        if (i === 2) sim.ecs.events.send(AgentImpactEvent, new AgentImpactEvent(cops[0], 3));
      }
      sim.step(DT);
      joined = brain.chasing;
    }
    if (joined) continue;
    const dist = Math.hypot(position.x - place.x, position.z - place.z);
    const near = sim.city.spatialGrid.queryRadius((position.x + place.x) / 2, (position.z + place.z) / 2, dist / 2 + 2, []);
    // Round a corner or behind a wall it can't know.
    if (hit || (dist < POLICE_TUNING.notice.rangeM && lineOfSightClear(near, position.x, position.z, place.x, place.z, place.y))) out.push(`${k}: ${dist.toFixed(0)} m from (${place.x.toFixed(0)}, ${place.z.toFixed(0)})`);
  }
  return out;
}

describe('a cop near a running chase joins it within a second', () => {
  for (const cityId of ['midtown', 'chicago']) {
    test(`with the player in plain sight, in ${cityId}`, () => expect(whoStaysOut(cityId, 200, false)).toEqual([]), 30_000);
    test(`hit by the player, even one who has stopped, in ${cityId}`, () => expect(whoStaysOut(cityId, 200, true)).toEqual([]), 30_000);
  }
});
