import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { KinematicBodyComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { RenderableComponent } from '../src/ecs/presentationComponents';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { Simulation } from '@metro/sim/sim/Simulation';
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
 * The sim must run where there is no browser (game server, Bun), so
 * packages/sim imports only itself, the shared and content packages and the
 * content JSON: never the client in src/ (renderer, meshes, input devices,
 * particles, audio, network, UI), not even for a type.
 */
describe('Simulation import boundary', () => {
  const root = resolve(import.meta.dir, '..');
  const simRoot = resolve(root, 'packages/sim/src');
  const ALLOWED_PACKAGES = ['@metro/shared', '@metro/content', '@metro/sim/'];

  function simFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = resolve(dir, e.name);
      if (e.isDirectory()) return simFiles(full);
      return /\.tsx?$/.test(e.name) ? [full] : [];
    });
  }

  test('packages/sim imports nothing from the client', () => {
    const offenders: string[] = [];
    const re = /^(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gms;
    const files = simFiles(simRoot);
    expect(files.length).toBeGreaterThan(30);
    for (const file of files) {
      for (const m of readFileSync(file, 'utf8').matchAll(re)) {
        const spec = m[1];
        const where = relative(root, file).replaceAll('\\', '/');
        if (spec.startsWith('.')) {
          const target = relative(root, resolve(dirname(file), spec)).replaceAll('\\', '/');
          const ok = target.startsWith('packages/sim/src/') || (target.startsWith('content/') && target.endsWith('.json'));
          if (!ok) offenders.push(`${where} -> ${target}`);
        } else if (!ALLOWED_PACKAGES.some((p) => spec === p || (p.endsWith('/') && spec.startsWith(p)))) {
          offenders.push(`${where} -> ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('the client reaches the sim only through @metro/sim', () => {
    // A relative path into packages/sim from outside would bypass the package.
    const offenders: string[] = [];
    const re = /(?:from\s+|import\(\s*)['"]((?:\.\.?\/)+(?:\.\.\/)*packages\/sim\/[^'"]*)['"]/g;
    for (const dir of ['src', 'apps', 'scripts', 'tests']) {
      for (const file of simFiles(resolve(root, dir)).filter((f) => !f.includes('node_modules'))) {
        for (const m of readFileSync(file, 'utf8').matchAll(re)) offenders.push(`${relative(root, file)} -> ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
