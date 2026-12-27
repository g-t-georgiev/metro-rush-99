/*
 * Finds the steps left in the lanes where raised roads meet, and takes out as
 * many as it can by levelling the ramps near them (levelForks, with a little
 * more bend and grade allowed there). A go that leaves as many steps is thrown
 * away; steps near which one makes a ramp too steep, a road lie over another or
 * a passage too low are left as they are. Bump the level's `revision` after it.
 *
 *   bun scripts/levels/laneSteps.ts <level id>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { type Level, parseContent } from '@metro/content';
import { getRampSurfaceAt, StaticRampCollider } from '@metro/sim/engine/physics';
import { bakeLevel, CityBake } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { nodeY } from '@metro/sim/game/roadNetwork';
import type { CityRoadEdge } from '@metro/sim/game/roadNetwork';
import { formatContentJson } from '../../packages/content/src/index';
import { auditLevelGeometry } from '../../src/editor/levelWarnings';
import { levelForks } from './levelForks';
import { clearJoins } from './repairRoads';
import { roadOverlaps } from './roadFaults';

/** A sudden step this high is felt as a knock. */
const LEDGE_M = 0.1;
/** Wheels climb a step up to this high; a road further up beside the lane is another level. */
const CLIMB_M = 0.6;
const CELL_M = 32;
/** Near a step a ramp may be this steep, under the 12 % that no road goes over, and bend this much at one point. */
const LIMITS = { grade: 0.118, bend: 0.11 };
/** A fault this near to a step comes from levelling it. */
const FAULT_NEAR_M = 60;
/** Ramps that stay as high as they are: any lower, and traffic on them would wait for a car that stands below. */
const KEEP: Record<string, Spot[]> = { chicago: [{ x: -416, z: 945 }] };
/** It stops after this many goes, or this many in a row that helped nothing. */
const GOES = 14;
const IN_VAIN = 3;

export interface LaneStep {
  x: number;
  z: number;
  step: number;
}

/** The steps in the lanes that lead straight on through a raised junction, and how many such ways there are. */
export function laneSteps(bake: CityBake): { ledges: LaneStep[]; ways: number } {
  const { nodes, edges = [] } = bake.roadGraph;
  const slabs = new Map<string, StaticRampCollider[]>();
  for (const c of bake.baseColliders) {
    if (c.kind !== 'ramp') continue;
    const reach = Math.hypot(c.width, c.length) / 2;
    for (let i = Math.floor((c.center.x - reach) / CELL_M); i <= (c.center.x + reach) / CELL_M; i++)
      for (let j = Math.floor((c.center.z - reach) / CELL_M); j <= (c.center.z + reach) / CELL_M; j++) {
        const key = `${i},${j}`;
        const cell = slabs.get(key);
        if (cell) cell.push(c);
        else slabs.set(key, [c]);
      }
  }
  /** What wheels that were at height `y` roll on at (x, z). */
  const ground = (x: number, z: number, y: number) =>
    (slabs.get(`${Math.floor(x / CELL_M)},${Math.floor(z / CELL_M)}`) ?? []).reduce((top, c) => {
      const at = getRampSurfaceAt(c, x, z);
      return at && at.y <= y + CLIMB_M ? Math.max(top, at.y) : top;
    }, 0);
  const roadsAt = new Map<number, CityRoadEdge[]>();
  for (const e of edges) for (const n of [e.a, e.b]) roadsAt.set(n, [...(roadsAt.get(n) ?? []), e]);

  const ledges: LaneStep[] = [];
  let ways = 0;
  for (const n of nodes) {
    if (nodeY(n) < 0.7) continue;
    const roads = (roadsAt.get(n.id) ?? []).map((e) => {
      const other = nodes[e.a === n.id ? e.b : e.a];
      const length = Math.hypot(other.x - n.x, other.z - n.z) || 1;
      return { e, other, length, ux: (other.x - n.x) / length, uz: (other.z - n.z) / length };
    });
    for (const from of roads) {
      for (const to of roads) {
        // Straight on, or nearly: turns are taken across the slab, at any line.
        if (from === to || -(from.ux * to.ux + from.uz * to.uz) < 0.6 || (from.e.oneWay && from.e.b !== n.id) || (to.e.oneWay && to.e.a !== n.id)) continue;
        ways++;
        // In to the junction along the lane, then out, joined by a straight line across it.
        const [inM, outM] = [Math.min(from.length, 25), Math.min(to.length, 25)];
        const cut = Math.min(6, inM * 0.6, outM * 0.6);
        const lane = (r: typeof from, along: number, side: number) => ({ x: n.x + r.ux * along - r.uz * side, z: n.z + r.uz * along + r.ux * side });
        const points = [lane(from, inM, -(from.e.laneOffsetM ?? 0)), lane(from, cut, -(from.e.laneOffsetM ?? 0)), lane(to, cut, to.e.laneOffsetM ?? 0), lane(to, outM, to.e.laneOffsetM ?? 0)];
        let y = nodeY(n) + ((nodeY(from.other) - nodeY(n)) * inM) / from.length;
        y = ground(points[0].x, points[0].z, y);
        for (let k = 1; k < points.length; k++) {
          const [p, q] = [points[k - 1], points[k]];
          const steps = Math.max(1, Math.round(Math.hypot(q.x - p.x, q.z - p.z) / 0.1));
          for (let i = 1; i <= steps; i++) {
            const [x, z] = [p.x + ((q.x - p.x) * i) / steps, p.z + ((q.z - p.z) * i) / steps];
            const next = ground(x, z, y);
            if (Math.abs(next - y) > LEDGE_M && !ledges.some((l) => Math.hypot(l.x - x, l.z - z) < 10)) ledges.push({ x, z, step: next - y });
            y = next;
          }
        }
      }
    }
  }
  return { ledges, ways };
}

type LevelFile = Parameters<typeof clearJoins>[0];

interface Spot {
  x: number;
  z: number;
}

/** The steps in a level, and where something is wrong with its raised roads. */
function look(level: LevelFile): { steps: LaneStep[]; faults: Spot[] } {
  const parsed = parseContent(JSON.parse(JSON.stringify(level)), 'level');
  if (!parsed.ok) throw new Error(parsed.errors.slice(0, 5).join('\n'));
  const { bounds } = parsed.value as Level;
  const bake = bakeLevel(parsed.value as Level, GAME_CONTENT);
  const audit = auditLevelGeometry(bake, bounds.halfExtent);
  const steep = audit.steepEdges.map((s) => ({ x: (s.ax + s.bx) / 2, z: (s.az + s.bz) / 2 }));
  return { steps: laneSteps(bake).ledges, faults: [...steep, ...audit.clearanceConflicts, ...audit.overlappingDecks, ...roadOverlaps(bake)] };
}

/** The level with as few steps as it gets, and no new fault. */
function takeOutSteps(level: LevelFile, log: (line: string) => void): LevelFile {
  let best = level;
  let now = look(level);
  const left: Spot[] = [...(KEEP[level.id] ?? [])];
  log(`${now.steps.length} steps, ${now.faults.length} faults`);
  let vain = 0;
  for (let go = 0; go < GOES && vain < IN_VAIN; go++) {
    const trial = structuredClone(best);
    const open = now.steps.filter((s) => !left.some((f) => Math.hypot(f.x - s.x, f.z - s.z) < FAULT_NEAR_M));
    // Every step, or every other one: neighbours can stand in each other's way.
    const spots = go % 3 === 2 ? open.filter((_, i) => i % 2 === go % 2) : open;
    if (!spots.length) break;
    levelForks(trial.roads.paths, spots, go % 2 === 1, LIMITS);
    let then = look(trial);
    if (then.faults.length > now.faults.length) {
      clearJoins(trial, () => {});
      then = look(trial);
    }
    const sound = then.faults.length <= now.faults.length;
    const better = sound && then.steps.length < now.steps.length;
    log(`${then.steps.length} steps, ${then.faults.length} faults${better ? '' : ', not kept'}`);
    if (better) [best, now] = [trial, then];
    // With the troublesome places left out, the next go is a new one.
    if (!sound) left.push(...then.faults);
    vain = better || !sound ? 0 : vain + 1;
  }
  return best;
}

if (import.meta.main) {
  const file = `content/levels/${process.argv[2]}/level.json`;
  const level = takeOutSteps(JSON.parse(readFileSync(file, 'utf8')), (line) => console.log(process.argv[2], line));
  writeFileSync(file, formatContentJson(level));
}
