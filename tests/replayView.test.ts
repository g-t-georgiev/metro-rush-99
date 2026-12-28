import { describe, expect, test } from 'bun:test';
import { quat, vec3 } from '@metro/sim/engine/math';
import { getLevel } from '@metro/sim/game/content/levels';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { ReplayCameraDirector, REPLAY_CAMERA_MODES } from '@metro/sim/sim/replayDirector';
import { Simulation } from '@metro/sim/sim/Simulation';
import { clearShare } from '../src/game/replayView';
import { replayClock, stepThrough } from '../src/ui/hud/ReplayOverlay';

describe('the replay', () => {
  test('no camera stands in a building or behind one, along whole streets', () => {
    const { city } = new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    const { nodes, edges } = city.roadGraph;
    const streets = edges!.filter((e) => Math.hypot(nodes[e.a].x - nodes[e.b].x, nodes[e.a].z - nodes[e.b].z) > 60).filter((_, i) => i % 40 === 0);
    expect(streets.length).toBeGreaterThan(5);
    let walled = 0;
    for (const mode of REPLAY_CAMERA_MODES) {
      if (mode === 'bumper') continue;
      for (const { a, b } of streets) {
        const [from, to] = [nodes[a], nodes[b]];
        const len = Math.hypot(to.x - from.x, to.z - from.z);
        const [dx, dz] = [(to.x - from.x) / len, (to.z - from.z) / len];
        const director = new ReplayCameraDirector();
        director.setMode(mode);
        let hidden = 0;
        for (let t = 0; t * 20 < len; t += 0.05) {
          const x = from.x + dx * 20 * t;
          const z = from.z + dz * 20 * t;
          const position = vec3.create(x, city.groundHeightAt(x, z, 1) + 0.6, z);
          const { position: eye } = director.update({
            timeSec: t,
            dt: 0.05,
            focusPose: {
              active: true, slot: 0, position, rotation: quat.fromEulerYXZ(quat.identity(), Math.atan2(-dx, -dz), 0, 0),
              velocity: vec3.create(dx * 20, 0, dz * 20), angularVelocity: vec3.create(), steerRad: 0, wheelSpinRad: 0,
              suspension: [0.35, 0.35, 0.35, 0.35], deformLevels: [0, 0, 0, 0], braking: false, drifting: false, airborne: false,
              detachedFrontBumper: false, detachedRearBumper: false, detachedSpoiler: false, detachedHood: false, headlightsOn: false,
            },
            groundHeightAt: (px, pz, y) => city.groundHeightAt(px, pz, y),
            clearShare: (p, q) => clearShare(city, p, q),
          });
          expect([eye.x, eye.y, eye.z].every(Number.isFinite)).toBe(true);
          if (clearShare(city, vec3.create(position.x, position.y + 1.2, position.z), eye) < 0.85) hidden += 0.05;
          else hidden = 0;
          // A fixed camera may lose the car for a moment before the cut.
          if (hidden > 1) walled++;
        }
      }
    }
    expect(walled).toBe(0);
  });

  test('its clock and its choices', () => {
    expect([replayClock(0), replayClock(5.34), replayClock(125.3), replayClock(-1)]).toEqual(['0:00.0', '0:05.3', '2:05.3', '0:00.0']);
    const list = ['a', 'b', 'c'];
    expect(stepThrough(list, (x) => x === 'c', 1)).toBe('a');
    expect(stepThrough(list, (x) => x === 'a', -1)).toBe('c');
    expect(stepThrough(list, () => false, 1)).toBe('a');
  });
});
