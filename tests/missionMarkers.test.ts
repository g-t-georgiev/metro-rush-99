import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, TailTargetComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { goalOf } from '@metro/sim/game/mission/blocks';
import type { MissionDefinition } from '@metro/sim/game/missions';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
/** From the marker on the street the things to smash are in plain sight, m. */
const IN_SIGHT_M = 50;
const CITIES = ['midtown', 'chicago'];

/** Every mission of a city, those of several steps as their steps. */
const allSteps = (sim: Simulation): MissionDefinition[] => sim.missions.list().flatMap((m) => m.stages ?? [m]);

const city = (id: string) => new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });

describe('the markers of the missions', () => {
  for (const id of CITIES) {
    test(`a car to follow drives away from the player, not past them, in ${id}`, () => {
      const follows = allSteps(city(id)).filter((m) => goalOf(m, 'follow'));
      expect(follows.length).toBeGreaterThan(0);
      for (const m of follows) {
        const sim = city(id);
        if (m.stage) sim.missions.resumeAt = () => m.stage!.id;
        sim.startMission(m.id);
        const target = sim.ecs
          .query(TailTargetComponent, KinematicBodyComponent)
          .find((e) => sim.ecs.requireComponent(e, TailTargetComponent).runKey.startsWith(m.id))!;
        const { position } = sim.ecs.requireComponent(target, KinematicBodyComponent).body;
        const away = () => Math.hypot(position.x - sim.vehicle.position.x, position.z - sim.vehicle.position.z);
        const atStart = away();
        let nearest = Infinity;
        for (let i = 0; i < 6 / DT; i++) {
          // A touch of the gas starts the mission; then the player waits.
          sim.setPlayerInput({ throttle: i < 6 ? 0.3 : 0, brake: 0, steer: 0, handbrake: i >= 6 });
          sim.step(DT);
          nearest = Math.min(nearest, away());
        }
        expect(sim.ecs.requireComponent(target, ActiveComponent).active).toBe(true);
        expect(nearest).toBeGreaterThan(atStart - 3);
        expect(away()).toBeGreaterThan(atStart + 20);
      }
    }, 30_000);

    test(`there is enough to smash where a smash mission leads, in ${id}`, () => {
      const sim = city(id);
      const smashes = allSteps(sim).filter((m) => goalOf(m, 'smash'));
      expect(smashes.length).toBeGreaterThan(0);
      for (const m of smashes) {
        const { count } = goalOf(m, 'smash')!;
        const [at] = m.checkpoints;
        const near = sim.city.props.filter((p) => !p.stored && Math.hypot(p.position.x - at.x, p.position.z - at.z) < IN_SIGHT_M);
        expect(near.length).toBeGreaterThanOrEqual(count);
      }
    });
  }
});
