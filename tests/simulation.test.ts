import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { KinematicBodyComponent, TrafficBrainComponent } from '../src/ecs/components';
import { RenderableComponent } from '../src/ecs/presentationComponents';
import { GAME_CONTENT } from '../src/game/content/catalog';
import { Simulation } from '../src/sim/Simulation';
import { MIDTOWN_LEVEL } from './midtown';

const DT = 1 / 60;
const IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const FULL_THROTTLE = { throttle: 1, brake: 0, steer: 0, handbrake: false };

function midtownSim(): Simulation {
  return new Simulation({ level: MIDTOWN_LEVEL, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
}

function run(sim: Simulation, seconds: number): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) sim.step(DT);
}

describe('Simulation (headless)', () => {
  test('builds Midtown with its population and no GPU', () => {
    const sim = midtownSim();
    expect(sim.ecs.query(TrafficBrainComponent).length).toBeGreaterThan(0);
    // Without assets the AI entities have nothing to draw.
    expect(sim.ecs.query(RenderableComponent).length).toBe(0);
    expect(sim.city.props.length).toBeGreaterThan(0);
  });

  test('the player car drives forward on throttle and stays put when idle', () => {
    const idle = midtownSim();
    idle.setPlayerInput(IDLE);
    run(idle, 1);
    const start = { ...idle.vehicle.position };
    run(idle, 2);
    expect(Math.hypot(idle.vehicle.position.x - start.x, idle.vehicle.position.z - start.z)).toBeLessThan(0.5);

    const sim = midtownSim();
    const spawn = { ...sim.vehicle.position };
    sim.setPlayerInput(FULL_THROTTLE);
    run(sim, 3);
    expect(Math.hypot(sim.vehicle.position.x - spawn.x, sim.vehicle.position.z - spawn.z)).toBeGreaterThan(10);
    expect(sim.topSpeedKmh).toBeGreaterThan(30);
    expect(sim.elapsedTime).toBeCloseTo(3, 5);
  });

  test('AI traffic drives on its own', () => {
    const sim = midtownSim();
    const cars = sim.ecs.query(TrafficBrainComponent, KinematicBodyComponent);
    const before = cars.map((id) => ({ ...sim.ecs.requireComponent(id, KinematicBodyComponent).body.position }));
    run(sim, 4);
    const moved = cars.filter((id, i) => {
      const p = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
      return Math.hypot(p.x - before[i].x, p.z - before[i].z) > 5;
    });
    expect(moved.length).toBeGreaterThan(cars.length / 2);
  });

  test('starting a mission puts the car on its spawn; reset brings it back', () => {
    const sim = midtownSim();
    const missions = sim.missions.list();
    expect(missions.length).toBeGreaterThan(1);
    const second = missions[1];
    const started = sim.startMission(second.id);
    expect(started.id).toBe(second.id);
    expect(sim.missions.getCurrentMission().id).toBe(second.id);
    expect(sim.vehicle.position.x).toBeCloseTo(second.spawn.x, 3);
    expect(sim.vehicle.position.z).toBeCloseTo(second.spawn.z, 3);
    expect(sim.city.circuitActive).toBe(second.kind === 'circuit');

    sim.setPlayerInput(FULL_THROTTLE);
    run(sim, 2);
    expect(Math.hypot(sim.vehicle.position.x - second.spawn.x, sim.vehicle.position.z - second.spawn.z)).toBeGreaterThan(5);
    sim.resetVehicle();
    expect(sim.vehicle.position.x).toBeCloseTo(second.spawn.x, 3);
    expect(sim.vehicle.position.z).toBeCloseTo(second.spawn.z, 3);
  });

  test('two sims fed the same inputs stay in step', () => {
    const a = midtownSim();
    const b = midtownSim();
    a.setPlayerInput(FULL_THROTTLE);
    b.setPlayerInput(FULL_THROTTLE);
    run(a, 2);
    run(b, 2);
    expect(a.vehicle.position.x).toBe(b.vehicle.position.x);
    expect(a.vehicle.position.z).toBe(b.vehicle.position.z);
  });
});

/**
 * The sim must run where there is no browser (game server, Bun). Walks every
 * import reachable from the sim's entry points, type-only ones included, so
 * the sim code doesn't even name a renderer, mesh, camera or audio type and
 * could live in a package of its own.
 */
describe('Simulation import boundary', () => {
  const root = resolve(import.meta.dir, '..');
  const FORBIDDEN = [
    'src/engine/renderer',
    'src/engine/textures',
    'src/engine/particles',
    'src/engine/audio',
    'src/engine/time',
    'src/engine/input/GameInputController',
    'src/engine/input/KeyboardInputAdapter',
    'src/engine/input/GamepadInputAdapter',
    'src/engine/input/TouchInputAdapter',
    'src/engine/input/index',
    'src/network',
    'src/ui',
    'src/ecs/systems.ts',
    'src/game/gameWorld.ts',
    'src/game/cityBuilder.ts',
    'src/game/chaseCamera.ts',
    'src/game/agentVisuals.ts',
    'src/game/content/themeLooks.ts',
    'src/ecs/presentationComponents.ts',
    'src/ecs/agentVisualSystems.ts',
    'src/engine/mesh',
    'src/engine/vehicleMesh',
    'src/engine/postProcess',
    'src/engine/snapshotBuffer',
    'src/engine/environment',
    'src/engine/sky',
    'src/engine/lights',
    'src/engine/shadowMap',
  ];

  /** What the game server, bots and scripts import from the sim. */
  const ENTRIES = [
    'src/sim/Simulation.ts',
    'src/sim/aiDriver.ts',
    'src/sim/ghostReplay.ts',
    'src/sim/netCar.ts',
    'src/sim/playerCar.ts',
    'src/sim/predictedCar.ts',
    'src/ecs/aiSystems.ts',
    'src/game/cityBake.ts',
    'src/game/citySim.ts',
    'src/game/content/levels.ts',
    'src/game/missions.ts',
  ];

  function resolveImport(from: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null;
    const base = resolve(dirname(from), spec);
    for (const c of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base]) {
      if (existsSync(c) && statSync(c).isFile()) return c;
    }
    return null;
  }

  function reachable(entries: string[]): string[] {
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      if (!/\.tsx?$/.test(file)) return;
      const src = readFileSync(file, 'utf8');
      const re = /^(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gms;
      for (const m of src.matchAll(re)) {
        const next = resolveImport(file, m[1]);
        if (next) visit(next);
      }
    };
    for (const e of entries) visit(e);
    return [...seen].map((f) => relative(root, f).replaceAll('\\', '/'));
  }

  test('reaches no renderer, mesh, input device, particles, audio or network code', () => {
    const files = reachable(ENTRIES.map((e) => resolve(root, e)));
    expect(files).toContain('src/ecs/simSystems.ts');
    expect(files).toContain('src/game/citySim.ts');
    const offenders = files.filter((f) => FORBIDDEN.some((bad) => f.startsWith(bad)));
    expect(offenders).toEqual([]);
  });
});
