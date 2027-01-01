import { clamp } from '@metro/sim/engine/math';
import { angleDiff, vehicleHeading } from '@metro/sim/sim/aiDriver';
import type { Simulation } from '@metro/sim/sim/Simulation';

const DT = 1 / 60;

export interface SlalomDrive {
  state: string;
  timeSec: number;
  missed: number;
  conesHit: number;
}

/**
 * Drives the slalom the sim has just started, as a player with some practice
 * would: at `paceMs` between the cones, round at the far end and back. `skip`
 * gates it misses on purpose, over the cone. `each` is called after every step; it stops for `until`.
 */
export function driveSlalom(sim: Simulation, paceMs: number, { skip = new Set<number>(), each = () => {}, until = () => false, maxSec = 150 }: { skip?: ReadonlySet<number>; each?: () => void; until?: () => boolean; maxSec?: number } = {}): SlalomDrive {
  const { missions, vehicle: v } = sim;
  const { slalom = [] } = missions.getCurrentMission();
  for (let i = 0; i < maxSec / DT && (missions.state === 'idle' || missions.state === 'active') && !until(); i++) {
    const { slalomNext = 0 } = missions.snapshot();
    const stop = missions.target!;
    const { x, z } = v.position;
    // The gate ahead, unless the checkpoint (the turn) comes before it.
    const gate = slalom[slalomNext];
    const toGate = gate && (gate.x - x) * gate.nx + (gate.z - z) * gate.nz;
    const facingIt = gate && Math.cos(angleDiff(vehicleHeading(v), Math.atan2(-gate.nx, -gate.nz))) > 0;
    const before = gate && slalomNext * 2 >= slalom.length && missions.gateProgress.checkpointIndex === 0;
    let [tx, tz] = [stop.x, stop.z];
    if (gate && !before) {
      const wide = skip.has(slalomNext) ? 3.4 : 0;
      const right = slalomNext % 2 === 0 ? wide : -wide;
      const after = slalom[slalomNext + 1];
      const near = toGate < 5 && after && facingIt && after.nx * gate.nx + after.nz * gate.nz > 0 && !skip.has(slalomNext);
      [tx, tz] = near ? [(gate.x + after.x) / 2, (gate.z + after.z) / 2] : [gate.x - gate.nz * right, gate.z + gate.nx * right];
    }
    const off = angleDiff(vehicleHeading(v), Math.atan2(x - tx, z - tz));
    const turning = Math.abs(off) > 0.9;
    const pace = turning ? 6 : gate && !before ? paceMs : paceMs * 1.1;
    sim.setPlayerInput({
      throttle: v.forwardSpeedMs < pace ? 0.8 : 0,
      brake: v.forwardSpeedMs > pace + 2 ? 0.7 : 0,
      steer: clamp(off * 2.2, -1, 1),
      handbrake: false,
    });
    sim.step(DT);
    each();
  }
  return { state: missions.state, timeSec: missions.elapsed, missed: missions.snapshot().slalomMissed ?? 0, conesHit: sim.city.cones.props.filter((p) => p.hitOnce).length };
}
