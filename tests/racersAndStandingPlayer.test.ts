import { expect, test } from 'bun:test';
import type { AgentPhysicsBody } from '@metro/sim/engine/physics';
import { ActiveComponent, KinematicBodyComponent, RoamerBrainComponent } from '@metro/sim/ecs/components';
import { carsTouch } from '@metro/sim/ecs/traffic/wayPast';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { CarFootprint } from '@metro/sim/game/trafficRules';
import { vehicleHeading } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;
/** How the player's car stands: so far to the right of the racer's way, m, and turned by so much. */
const POSES = [[0, 0], [1.2, 0.3], [-1.2, 1.57], [0, 0.6], [2, 0], [-2, 0.3], [0, 1.57], [0, 3.14]] as const;
const MEETINGS = 40;
const PATIENT_SEC = 25;
/** Up to this far it is a touch, not a push, m. */
const TOUCH_M = 0.05;

const boxOf = ({ position, headingRad, halfWidth = 1, halfLength = 2.2 }: AgentPhysicsBody): CarFootprint => ({ x: position.x, y: position.y, z: position.z, headingRad, halfWidth, halfLength });

/** The racer whose turn it is, going straight and fast enough, with room to stop before the player's car, and the place for that. */
function racerToMeet(sim: Simulation, turn: number): { id: number; ux: number; uz: number; aheadM: number } | null {
  const racers = sim.ecs.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent).filter((id) => sim.ecs.requireComponent(id, ActiveComponent).active && !sim.ecs.requireComponent(id, RoamerBrainComponent).race);
  const id = racers[turn % racers.length];
  if (id === undefined) return null;
  const { position, velocity } = sim.ecs.requireComponent(id, KinematicBodyComponent).body;
  const { route, routeIndex } = sim.ecs.requireComponent(id, RoamerBrainComponent);
  const to = route[routeIndex];
  const speedMs = Math.hypot(velocity.x, velocity.z);
  if (!to || speedMs < 9 || position.y > 1.2) return null;
  const farM = Math.hypot(to.x - position.x, to.z - position.z);
  const [ux, uz] = [(to.x - position.x) / farM, (to.z - position.z) / farM];
  const aheadM = Math.max(30, speedMs ** 2 / 14 + 12);
  if (farM < aheadM + 8 || aheadM > 85 || velocity.x * ux + velocity.z * uz < speedMs * 0.97) return null;
  return { id, ux, uz, aheadM };
}

for (const city of ['midtown', 'chicago']) {
  // One in eighteen used to push it, up to 4 m.
  test(`${city}: street racers go round the player's standing car or stop, and do not push it`, () => {
    const sim = new Simulation({ level: getLevel(city), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.leaveEvent();
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    for (let i = 0; i < 8 / DT; i++) sim.step(DT);
    const player = sim.vehicle;
    const mine = (): CarFootprint => ({ x: player.position.x, y: player.position.y, z: player.position.z, headingRad: vehicleHeading(player), halfWidth: player.config.halfWidth, halfLength: player.config.halfLength });
    const pushed: string[] = [];
    let [met, past] = [0, 0];
    for (let turn = 0; turn < MEETINGS; turn++) {
      let racer: ReturnType<typeof racerToMeet> = null;
      for (let step = 0; step < 1800 && !racer; step++) {
        sim.step(DT);
        if (step >= 120 && step % 10 === 0) racer = racerToMeet(sim, turn);
      }
      if (!racer) continue;
      const { id, ux, uz, aheadM } = racer;
      const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
      const [sideM, turned] = POSES[turn % POSES.length];
      sim.settleAtPose(body.position.x + ux * aheadM - uz * sideM, body.position.z + uz * aheadM + ux * sideM, Math.atan2(-ux, -uz) + turned, undefined, false);
      met++;
      let pushedM = 0;
      for (let sec = 0; sec < PATIENT_SEC; sec += DT) {
        const before = { x: player.position.x, z: player.position.z };
        sim.step(DT);
        const movedM = Math.hypot(player.position.x - before.x, player.position.z - before.z);
        if (sec > 0.5 && movedM > 0.004 && carsTouch(boxOf(body), mine(), 0.25)) pushedM += movedM;
        const [dx, dz] = [body.position.x - player.position.x, body.position.z - player.position.z];
        if (dx * ux + dz * uz > 6) {
          past++;
          break;
        }
        if (Math.hypot(dx, dz) > 100) break;
      }
      if (pushedM > TOUCH_M) pushed.push(`#${id} by ${pushedM.toFixed(2)} m at ${player.position.x.toFixed(0)},${player.position.z.toFixed(0)}`);
    }
    expect(met).toBeGreaterThan(30);
    expect(past).toBeGreaterThan(met * 0.75);
    // A car put down in front of one at full speed is sometimes hit all the same.
    expect(pushed.length, pushed.join(', ')).toBeLessThanOrEqual(1);
  }, 240_000);
}
