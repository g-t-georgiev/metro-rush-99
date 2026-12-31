import { expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { lateralAt } from '@metro/sim/sim/lineFollow';
import type { TrackRibbon } from '@metro/sim/sim/racingLine';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
const START_SEC = 5;
/** So long the rivals have to get past, s. */
const PATIENT_SEC = 60;
/** This far on they are past, and this far from it they went another way, m. */
const PAST_M = 12;
const GONE_M = 60;
/** Near enough to touch the car, middle to middle, m. */
const BESIDE_M = 8;
const isBeside = (a: Readonly<{ x: number; z: number }>, b: Readonly<{ x: number; z: number }>): boolean => Math.hypot(a.x - b.x, a.z - b.z) < BESIDE_M;
/** How the player's car stands: so far to the right of the rivals' line, m, and turned by so much. */
const POSES = [[0, 0], [1.5, Math.PI / 2], [-1.5, 0.8], [0, Math.PI]] as const;

const RACES = [['midtown', 'class-sport-circuit'], ['midtown', 'checkpoint-midtown-loop'], ['chicago', 'chicago-loop-circuit']] as const;

for (const [city, race] of RACES) {
  test(`${race}: rivals find a way round the player who stands on their line, and hardly touch the car`, () => {
    const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.traffic.density = 0;
    sim.police.enabled = false;
    sim.startMission(race);
    sim.setPlayerInput({ throttle: 0.3, brake: 0, steer: 0, handbrake: false });
    for (let i = 0; i < 20; i++) sim.step(DT);
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    for (let i = 0; i < START_SEC / DT; i++) sim.step(DT);
    const { cachedRibbon: ribbon } = sim.rivals as unknown as { cachedRibbon: TrackRibbon };
    const rivals = sim.ecs.query(RivalBrainComponent, KinematicBodyComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active);
    const brainOf = (id: number): RivalBrainComponent => sim.ecs.requireComponent(id, RivalBrainComponent);
    const { position } = sim.vehicle;
    const stuck: string[] = [];
    let [pushedM, meetings] = [0, 0];
    POSES.forEach(([sideM, turned], turn) => {
      const doneM = rivals.map((id) => ribbon.samples[brainOf(id).ribbonSampleHint].s);
      // On a circuit those who just began a lap are the furthest.
      const newLap = ribbon.closed && Math.max(...doneM) - Math.min(...doneM) > ribbon.totalLengthM / 2;
      const aheadM = Math.max(...doneM.filter((m) => !newLap || m < ribbon.totalLengthM / 2)) + 170;
      const at = ribbon.samples.find((s) => s.s >= (ribbon.closed ? aheadM % ribbon.totalLengthM : aheadM));
      if (!at) return;
      const offM = lateralAt(at, 0, true) + sideM;
      sim.settleAtPose(at.cx + at.nx * offM, at.cz + at.nz * offM, Math.atan2(-at.tx, -at.tz) + turned, undefined, false);
      const left = new Set(rivals.filter((id) => !brainOf(id).finished));
      meetings += left.size;
      for (let sec = 0; sec < PATIENT_SEC && left.size > 0; sec += DT) {
        const before = { x: position.x, z: position.z };
        sim.step(DT);
        // On a slope the car creeps by itself.
        if (sec > 0.5 && rivals.some((id) => isBeside(sim.ecs.requireComponent(id, KinematicBodyComponent).body.position, position))) pushedM += Math.hypot(position.x - before.x, position.z - before.z);
        for (const id of left) {
          const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
          const [dx, dz] = [x - at.cx, z - at.cz];
          const farM = Math.hypot(dx, dz);
          if (dx * at.tx + dz * at.tz > PAST_M && farM < GONE_M) left.delete(id);
        }
      }
      for (const id of left) {
        const { x, z } = sim.ecs.requireComponent(id, KinematicBodyComponent).body.position;
        if (Math.hypot(x - at.cx, z - at.cz) < GONE_M) stuck.push(`#${id} in meeting ${turn}`);
      }
    });
    expect(meetings).toBeGreaterThan(5);
    expect(stuck).toEqual([]);
    expect(pushedM).toBeLessThan(4);
  }, 120_000);
}
