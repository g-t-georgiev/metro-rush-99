import { describe, expect, test } from 'bun:test';
import { ActiveComponent, KinematicBodyComponent, RoamerBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

/** Two minutes of parking in street racers' way, `share` of the way to where each is going: how many got past, how many hit the car. */
function parkInTheirWay(id: string, share: number, before: number): { passed: number; hit: number } {
  const met = { passed: 0, hit: 0 };
  const sim = new Simulation({ level: getLevel(id), catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  sim.startMission(getLevel(id).missions.find((m) => m.kind === 'cruise')!.id);
  sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
  let meeting: { racer: number; x: number; z: number; ux: number; uz: number; sec: number } | null = null;
  for (let i = 0; i < 120 / DT; i++) {
    const racers = sim.ecs.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent).filter((r) => sim.ecs.requireComponent(r, ActiveComponent).active);
    if (!meeting && i > 60 && i % 30 === 0) {
      for (const racer of racers) {
        const { body } = sim.ecs.requireComponent(racer, KinematicBodyComponent);
        const { route, routeIndex } = sim.ecs.requireComponent(racer, RoamerBrainComponent);
        const to = route[routeIndex];
        const far = to ? Math.hypot(to.x - body.position.x, to.z - body.position.z) : 0;
        if (far < 80 || far > 160 || body.position.y > 1 || Math.hypot(body.velocity.x, body.velocity.z) < 12) continue;
        const [ux, uz] = [(to.x - body.position.x) / far, (to.z - body.position.z) / far];
        const [x, z] = [body.position.x + ux * far * share, body.position.z + uz * far * share];
        sim.settleAtPose(x, z, before + met.passed, undefined, false);
        meeting = { racer, x, z, ux, uz, sec: 0 };
        break;
      }
    }
    sim.step(DT);
    if (!meeting) continue;
    meeting.sec += DT;
    const { position } = sim.ecs.requireComponent(meeting.racer, KinematicBodyComponent).body;
    const near = Math.hypot(position.x - meeting.x, position.z - meeting.z);
    const beyond = (position.x - meeting.x) * meeting.ux + (position.z - meeting.z) * meeting.uz > 9;
    const shoved = Math.hypot(sim.vehicle.velocity.x, sim.vehicle.velocity.z) > 0.8;
    // Shoved by another car, or it went elsewhere: that says nothing.
    if (shoved && near < 7) met.hit++;
    else if (beyond) met.passed++;
    if (shoved || beyond || meeting.sec > 14) meeting = null;
  }
  return met;
}

/** One city's drives, each a test of its own, so that all three together need not fit into one test's time. */
export function testParkedInTheirWay(id: string): void {
  // Nine in ten used to drive straight into it, most of them at over 80 km/h.
  describe(`street racers in ${id} get past a car parked in their way`, () => {
    // One in twenty or so is hit: three goes, so that chance does not decide.
    const shares = [0.72, 0.65, 0.6];
    const drives: Array<{ passed: number; hit: number }> = [];
    const sum = (what: 'passed' | 'hit') => drives.reduce((n, d) => n + d[what], 0);

    for (const share of shares) {
      test(`${share} of the way along`, () => {
        drives.push(parkInTheirWay(id, share, sum('passed')));
      }, 45_000);
    }

    test('all three drives together', () => {
      expect(drives).toHaveLength(shares.length);
      expect(sum('passed')).toBeGreaterThan(30);
      expect(sum('hit')).toBeLessThanOrEqual(3);
    });
  });
}
