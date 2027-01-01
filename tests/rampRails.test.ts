import { looksOf } from '@metro/sim/game/cityBake';
import { describe, expect, test } from 'bun:test';
import { boxLocalPoint, createBoxCollider, createRampCollider, getRampSurfaceAt, RaycastVehicle, StaticBoxCollider, StaticRampCollider, vehicleConfigFromSpec } from '@metro/sim/engine/physics';
import { slabHeightAt } from '@metro/sim/engine/slabSurface';
import { BoxGrid } from '@metro/sim/game/boxGrid';
import { insideRibbon, ribbonJoinedAt, ribbonPoint } from '@metro/sim/game/deckRibbon';
import { bakeLevel, CityRoadNode } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { bakeRoadDecks, createRailCollider } from '@metro/sim/game/roadDecks';
import { CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear, nodeY } from '@metro/sim/game/roadNetwork';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { PlayerCar } from '@metro/sim/sim/playerCar';

const DT = 1 / 60;
/** Each city is baked once for the whole file; nothing here changes a bake. */
const BAKES = { midtown: bakeLevel(getLevel('midtown'), GAME_CONTENT), chicago: bakeLevel(getLevel('chicago'), GAME_CONTENT) };
const kestrel = () => new RaycastVehicle(0, 0.65, 0, 0, vehicleConfigFromSpec(getVehicleArchetype('kestrel_gt')));

/** Metres of raised road edge that may lack a rail. */
const BARE_EDGE_M: Record<string, number> = { midtown: 0, chicago: 0 };
/** A rail that reaches further in from the edge of a road than this, across it, is no longer beside it. */
const BESIDE_M = 1.4;
/** Half a bus, and a little room beside it. */
const BUS_SIDE_M = 1.55;
/** Rails across the outermost strip of a road, where no lane is (23 and 29 before wide roads came in for narrow ones): they may only get fewer. */
const ACROSS_THE_EDGE: Record<string, number> = { midtown: 3, chicago: 0 };

for (const id of ['midtown', 'chicago'] as const) {
  describe(`the rails of ${id}'s raised roads`, () => {
    const bake = BAKES[id];
    const { nodes, edges = [] } = bake.roadGraph;

    test('neither they nor a signal post stand in the way from one road through a junction onto the next', () => {
      const boxes = new BoxGrid(bake.walls.list().filter((c): c is StaticBoxCollider => c.kind === 'box'), 1);
      const at = { x: 0, z: 0 };
      const blocked = new Set<string>();
      const look = (x: number, z: number, y: number, way: string) => {
        for (const c of boxes.near(x, z)) {
          if (c.max.y < y + 0.35 || c.min.y > y + 1.3) continue;
          if (c.turn) boxLocalPoint(c.turn, x, z, at);
          else [at.x, at.z] = [x, z];
          if (at.x > c.min.x - 0.15 && at.x < c.max.x + 0.15 && at.z > c.min.z - 0.15 && at.z < c.max.z + 0.15) blocked.add(way);
        }
      };
      let ways = 0;
      for (const n of nodes) {
        const here = edgesNear(nodes, edges, n.x, n.z).filter((e) => e.a === n.id || e.b === n.id);
        for (const e of here) {
          for (const f of here) {
            if (e === f || (e.oneWay && e.a === n.id) || (f.oneWay && f.b === n.id)) continue;
            const [from, to] = [nodes[e.a === n.id ? e.b : e.a], nodes[f.a === n.id ? f.b : f.a]];
            const [l1, l2] = [Math.hypot(n.x - from.x, n.z - from.z), Math.hypot(to.x - n.x, to.z - n.z)];
            if (l1 < 0.5 || l2 < 0.5) continue;
            const u = [(n.x - from.x) / l1, (n.z - from.z) / l1];
            const v = [(to.x - n.x) / l2, (to.z - n.z) / l2];
            const turn = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
            if (Math.abs(turn) > 2.2) continue;
            ways++;
            const way = `${from.id}>${n.id}>${to.id}`;
            const reach = Math.min(e.halfWidth, f.halfWidth) - 2.05;
            for (const o of [-reach, 0, reach]) {
              for (let d = Math.min(l1 / 2, 30); d >= 0; d -= 0.6) look(n.x - u[0] * d - u[1] * o, n.z - u[1] * d + u[0] * o, nodeY(n) + ((nodeY(from) - nodeY(n)) * d) / l1, way);
              for (let t = 0; t <= 1; t += 0.1) {
                const [dx, dz] = [u[0] * Math.cos(turn * t) - u[1] * Math.sin(turn * t), u[0] * Math.sin(turn * t) + u[1] * Math.cos(turn * t)];
                look(n.x - dz * o, n.z + dx * o, nodeY(n), way);
              }
              for (let d = 0; d <= Math.min(l2 / 2, 30); d += 0.6) look(n.x + v[0] * d - v[1] * o, n.z + v[1] * d + v[0] * o, nodeY(n) + ((nodeY(to) - nodeY(n)) * d) / l2, way);
            }
          }
        }
      }
      expect(ways).toBeGreaterThan(5000);
      expect([...blocked]).toEqual([]);
    }, 15_000);

    test('no rail of a junction stands across a lane, and hardly any across the edge of a road', () => {
      const across: string[] = [];
      const inLane: string[] = [];
      for (const w of looksOf(bake).deckPadRails) {
        const [alongX, alongZ] = [Math.cos(w.yaw), -Math.sin(w.yaw)];
        let [edge, lane] = [false, false];
        for (const [e, r] of looksOf(bake).deckRibbons) {
          if (Math.hypot(r.x - w.x, r.z - w.z) > r.length + 20 || Math.abs(alongX * r.ux + alongZ * r.uz) > Math.cos(Math.PI / 6)) continue;
          for (let k = -1; k <= 1; k += 0.1) {
            const [x, z] = [w.x + (alongX * w.width * k) / 2, w.z + (alongZ * w.width * k) / 2];
            const along = (x - r.x) * r.ux + (z - r.z) * r.uz;
            if (along < -0.5 || along > r.length + 0.5 || Math.abs(edgeHeightAt(nodes, e, x, z) - w.y) > 1) continue;
            const off = (x - r.x) * r.rx + (z - r.z) * r.rz;
            const side = off < 0 ? -1 : 1;
            const t = Math.max(0, Math.min(1, along / r.length));
            const rim = ribbonPoint(r, side, t);
            const half = Math.abs((rim.x - r.x) * r.rx + (rim.z - r.z) * r.rz);
            if (Math.abs(off) < half - BESIDE_M) edge = true;
            if (Math.abs(off) < Math.min(half - BESIDE_M, (e.laneOffsetM ?? 0) + BUS_SIDE_M)) lane = true;
          }
        }
        if (edge) across.push(`${Math.round(w.x)}, ${Math.round(w.z)}`);
        if (lane) inLane.push(`${Math.round(w.x)}, ${Math.round(w.z)}`);
      }
      expect(inLane).toEqual([]);
      expect(across.length, across.join(' | ')).toBeLessThanOrEqual(ACROSS_THE_EDGE[id]);
    });

    test('a car driven at them at 80 km/h stays up on the road', () => {
      const city = createCitySim(bake);
      const onRoad = (x: number, z: number, y: number) =>
        edgesNear(nodes, edges, x, z).some((e) => distanceToEdge(nodes, e, x, z) <= e.halfWidth + 0.3 && Math.abs(edgeHeightAt(nodes, e, x, z) - y) < 1.6);
      const lost: string[] = [];
      // Junctions, bends and dead ends well off the ground: where the roads' own rails stop.
      const spots = nodes.filter((n) => nodeY(n) > 3 && n.neighbors.length > 0).filter((_, i) => i % 4 === 0);
      expect(spots.length).toBeGreaterThan(30);
      for (const n of spots) {
        for (const nbId of n.neighbors) {
          const nb = nodes[nbId];
          const len = Math.hypot(nb.x - n.x, nb.z - n.z);
          if (len < 8 || nodeY(nb) < 1) continue;
          const back = Math.min(len * 0.8, 18) / len;
          for (const aim of [-0.42, 0.42]) {
            const [x, z] = [n.x + (nb.x - n.x) * back, n.z + (nb.z - n.z) * back];
            const yaw = Math.atan2(nb.x - n.x, nb.z - n.z) + aim;
            const vehicle = kestrel();
            const car = new PlayerCar(vehicle, city);
            vehicle.reset(x, nodeY(n) + (nodeY(nb) - nodeY(n)) * back + 0.62, z, yaw);
            vehicle.velocity.x = -Math.sin(yaw) * 22;
            vehicle.velocity.z = -Math.cos(yaw) * 22;
            let up = vehicle.position.y;
            for (let i = 0; i < 70; i++) {
              car.step({ throttle: 0.8, brake: 0, steer: 0, handbrake: false }, DT);
              const p = vehicle.position;
              if (onRoad(p.x, p.z, p.y - 0.6)) up = p.y;
              else if (p.y < up - 1.2) {
                lost.push(`node ${n.id} from ${nbId}`);
                break;
              }
            }
          }
        }
      }
      expect(lost).toEqual([]);
    }, 60_000);

    test('neither a small car nor a bus gets off the side of a raised road, wherever along it', () => {
      const city = createCitySim(bake);
      const onRoad = (x: number, z: number, y: number) =>
        edgesNear(nodes, edges, x, z).some((e) => distanceToEdge(nodes, e, x, z) <= e.halfWidth + 1 && Math.abs(edgeHeightAt(nodes, e, x, z) - y) < 1.7);
      const raised = edges.flatMap((e, i) => {
        const [a, b] = [nodes[e.a], nodes[e.b]];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        return len > 6 && Math.min(nodeY(a), nodeY(b)) > 2 ? [{ e, a, b, len, at: ((i * 0.37) % 0.9) + 0.05 }] : [];
      });
      const lost: string[] = [];
      let pushes = 0;
      raised.forEach(({ e, a, b, len, at }, i) => {
        if (i % 3 !== 0) return;
        const [ux, uz] = [(b.x - a.x) / len, (b.z - a.z) / len];
        for (const side of [-1, 1]) {
          const spec = vehicleConfigFromSpec(getVehicleArchetype(pushes % 2 === 0 ? 'metro_bus' : 'pip_600'));
          const [speed, angle] = [[22, 0.3], [32, 0.6], [22, 1.1], [3, 0.8]][pushes % 4];
          const across = spec.halfLength * Math.sin(angle) + spec.halfWidth * Math.cos(angle);
          pushes++;
          if (across > e.halfWidth - 0.5) continue;
          const off = Math.max(0, e.halfWidth - across - 0.6) * side;
          const [x, z] = [a.x + ux * len * at + uz * off, a.z + uz * len * at - ux * off];
          const [hx, hz] = [ux * Math.cos(angle) + uz * side * Math.sin(angle), uz * Math.cos(angle) - ux * side * Math.sin(angle)];
          const vehicle = new RaycastVehicle(0, 0.65, 0, 0, spec);
          const car = new PlayerCar(vehicle, city);
          const level = nodeY(a) + (nodeY(b) - nodeY(a)) * at;
          vehicle.reset(x, level + 0.7, z, Math.atan2(-hx, -hz));
          vehicle.velocity.x = hx * speed;
          vehicle.velocity.z = hz * speed;
          let up = level;
          for (let k = 0; k < (speed < 5 ? 75 : 50); k++) {
            car.step({ throttle: 0.7, brake: 0, steer: 0, handbrake: false }, DT);
            const wheels = vehicle.position.y - spec.halfHeight - 0.15;
            if (onRoad(vehicle.position.x, vehicle.position.z, wheels)) up = wheels;
            else if (wheels < up - 1.2) {
              lost.push(`${e.a}-${e.b} at ${Math.round(x)}, ${Math.round(z)}`);
              break;
            }
          }
        }
      });
      expect(pushes).toBeGreaterThan(300);
      expect(lost).toEqual([]);
    }, 60_000);

    test('a rail stands nearly everywhere a car is held at the edge, so that it shows why', () => {
      const boxes = new BoxGrid(bake.walls.list().filter((c): c is StaticBoxCollider => c.kind === 'box'), 1);
      const at = { x: 0, z: 0 };
      const rail = (x: number, z: number, y: number) =>
        boxes.near(x, z).some((c) => {
          if (c.max.y < y + 0.5 || c.min.y > y + 1) return false;
          if (c.turn) boxLocalPoint(c.turn, x, z, at);
          else [at.x, at.z] = [x, z];
          return Math.hypot(Math.max(c.min.x - at.x, 0, at.x - c.max.x), Math.max(c.min.z - at.z, 0, at.z - c.max.z)) < 0.6;
        });
      /** Whether some road or junction a car can get onto is at (x, z). */
      const goesOn = (x: number, z: number, y: number) =>
        edgesNear(nodes, edges, x, z).some((e) => {
          const ribbon = looksOf(bake).deckRibbons.get(e);
          if (Math.abs(edgeHeightAt(nodes, e, x, z) - y) < 1.75 && (ribbon ? insideRibbon(ribbon, x, z) : distanceToEdge(nodes, e, x, z) < e.halfWidth)) return true;
          return [e.a, e.b].some((id) => {
            const pad = bake.deckPads.get(id);
            return pad !== undefined && Math.abs(slabHeightAt(bake.deckSlabs.get(id)!, x, z) - y) < 1.75 && distanceToOutline(pad, x - nodes[id].x, z - nodes[id].z) === 0;
          });
        });
      const openEnds = bake.elevatedEdgeExits.map((x) => nodes[x.node]);
      let edgeM = 0;
      const bare: string[] = [];
      /** Along an edge from one point to another, looking for a rail before it from the middle of the road, or from the junction `n`. */
      const walk = (x0: number, z0: number, y0: number, x1: number, z1: number, y1: number, outX: number, outZ: number, inM: number, n?: CityRoadNode) => {
        const len = Math.hypot(x1 - x0, z1 - z0);
        for (let d = 0.25; d < len; d += 0.5) {
          const [x, z, y] = [x0 + ((x1 - x0) * d) / len, z0 + ((z1 - z0) * d) / len, y0 + ((y1 - y0) * d) / len];
          if (y < 0.75 || Math.max(Math.abs(x), Math.abs(z)) > bake.halfExtent - 2 || goesOn(x + outX * 0.3, z + outZ * 0.3, y)) continue;
          if (openEnds.some((o) => Math.hypot(o.x - x, o.z - z) < 12)) continue;
          edgeM += 0.5;
          const [inX, inZ] = n ? [n.x - x, n.z - z] : [-outX * inM, -outZ * inM];
          const reach = Math.hypot(inX, inZ);
          let guarded = rail(x - outX * 0.2, z - outZ * 0.2, y);
          for (let k = 0.6; k < reach && !guarded; k += 0.4) guarded = rail(x + (inX * k) / reach, z + (inZ * k) / reach, y);
          if (!guarded) bare.push(`${Math.round(x)}, ${Math.round(z)}`);
        }
      };
      for (const [e, ribbon] of looksOf(bake).deckRibbons) {
        if (Math.max(nodeY(nodes[e.a]), nodeY(nodes[e.b])) < 0.75) continue;
        for (const side of [-1, 1] as const) {
          ribbon.sections.slice(1).forEach((s, i) => {
            const [p, q] = [ribbonPoint(ribbon, side, ribbon.sections[i].t), ribbonPoint(ribbon, side, s.t)];
            const len = Math.hypot(q.x - p.x, q.z - p.z);
            walk(p.x, p.z, p.y, q.x, q.z, q.y, ((q.z - p.z) / len) * side, ((p.x - q.x) / len) * side, e.halfWidth);
          });
        }
      }
      for (const [id, pad] of bake.deckPads) {
        const n = nodes[id];
        const joined = [...looksOf(bake).deckRibbons.values()].filter((r) => (r.edge.a === id || r.edge.b === id) && ribbonJoinedAt(r, id));
        if (joined.length > 0) {
          // No edge of its own: it lies inside the two roads it is between.
          for (const p of pad) expect(joined.some((r) => distanceToOutline(r.outline, n.x + p.x - r.x, n.z + p.z - r.z) < 0.1)).toBe(true);
          continue;
        }
        pad.forEach((p, i) => {
          const q = pad[(i + 1) % pad.length];
          const len = Math.hypot(q.x - p.x, q.z - p.z) || 1;
          const [outX, outZ] = [(q.z - p.z) / len, (p.x - q.x) / len];
          const top = (c: { x: number; z: number }) => slabHeightAt(bake.deckSlabs.get(id)!, n.x + c.x, n.z + c.z);
          walk(n.x + p.x, n.z + p.z, top(p), n.x + q.x, n.z + q.z, top(q), outX, outZ, 0, n);
        });
      }
      expect(edgeM).toBeGreaterThan(50_000);
      // Left bare on purpose: a lane swings over the cut corner of a junction there, and would meet the rail.
      expect(bare.length * 0.5, bare.join(' | ')).toBeLessThanOrEqual(BARE_EDGE_M[id]);
    }, 20_000);

    test('is solid only where a road or a junction is drawn, and every rail stands on its edge', () => {
      /** How far (x, z) is from the nearest raised or ground road drawn near that height. */
      const offDrawn = (x: number, z: number, y: number, step: number) => {
        let off = Infinity;
        for (const e of edgesNear(nodes, edges, x, z)) {
          const [a, b] = [nodes[e.a], nodes[e.b]];
          const len = Math.hypot(b.x - a.x, b.z - a.z);
          if (len < 0.1) continue;
          const [ux, uz] = [(b.x - a.x) / len, (b.z - a.z) / len];
          const along = (x - a.x) * ux + (z - a.z) * uz;
          const across = Math.abs((x - a.x) * uz - (z - a.z) * ux);
          const ribbon = looksOf(bake).deckRibbons.get(e);
          const away = () => (ribbon ? distanceToOutline(ribbon.outline, x - ribbon.x, z - ribbon.z) : Math.hypot(Math.max(0, -along, along - len), Math.max(0, across - e.halfWidth)));
          if (Math.abs(edgeHeightAt(nodes, e, x, z) - y) < step) off = Math.min(off, away());
          for (const n of [a, b]) {
            const pad = bake.deckPads.get(n.id);
            if (pad && Math.abs(slabHeightAt(bake.deckSlabs.get(n.id)!, x, z) - y) < step) off = Math.min(off, distanceToOutline(pad, x - n.x, z - n.z));
          }
        }
        return off;
      };
      // A stunt ramp the level places on its own is no part of a road.
      const stunts = getLevel(id).entities.flatMap((e) => (e.kind === 'ramp' ? [e.at] : []));
      const slabs = bake.walls.list().filter((c): c is StaticRampCollider => c.kind === 'ramp' && !stunts.some((at) => at[0] === c.center.x && at[2] === c.center.z));
      const wedges = new Set(bake.deckWedges.map((w) => w.collider));
      const openEnds = bake.elevatedEdgeExits.map((x) => nodes[x.node]);
      const inTheAir: string[] = [];
      let points = 0;
      for (const n of nodes) {
        if (nodeY(n) < 2 || openEnds.some((o) => Math.hypot(o.x - n.x, o.z - n.z) < 45)) continue;
        const near = slabs.filter((c) => Math.hypot(c.center.x - n.x, c.center.z - n.z) < Math.hypot(c.width, c.length) / 2 + 20);
        for (let x = n.x - 16.5; x < n.x + 17; x += 2.2) {
          for (let z = n.z - 16.5; z < n.z + 17; z += 2.2) {
            for (const slab of near) {
              const at = getRampSurfaceAt(slab, x, z);
              if (!at || at.y < 1.5) continue;
              points++;
              // A wedge lies between two roads, so it may be a whole step over the lower one.
              if (offDrawn(x, z, at.y, wedges.has(slab) ? 1.8 : 1.2) > 0.7) inTheAir.push(`node ${n.id} at ${Math.round(x)}, ${Math.round(z)}`);
            }
          }
        }
      }
      expect(points).toBeGreaterThan(50_000);
      expect(inTheAir).toEqual([]);

      const loose = looksOf(bake).deckPadRails.filter((r) => {
        const [outX, outZ] = [Math.sin(r.yaw), Math.cos(r.yaw)];
        return [-0.4, 0, 0.4].some((t) => {
          const [x, z] = [r.x + outZ * r.width * t - outX * 0.35, r.z - outX * r.width * t - outZ * 0.35];
          return offDrawn(x, z, r.y, 2) > 0.5;
        });
      });
      expect(loose.map((r) => `${Math.round(r.x)}, ${Math.round(r.z)}`)).toEqual([]);
    }, 20_000);

    test('a car on the street below a raised road drives on as if it were not there', () => {
      const city = createCitySim(bake);
      const decks = edges.filter((e) => Math.min(nodeY(nodes[e.a]), nodeY(nodes[e.b])) > 5);
      const ramps = edges.filter((e) => !decks.includes(e) && Math.max(nodeY(nodes[e.a]), nodeY(nodes[e.b])) > 0.3);
      const streets = edges.filter((e) => nodeY(nodes[e.a]) < 0.1 && nodeY(nodes[e.b]) < 0.1);
      const held: string[] = [];
      let under = 0;
      for (const e of streets) {
        const [a, b] = [nodes[e.a], nodes[e.b]];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
        if (len < 40 || !edgesNear(nodes, decks, mid.x, mid.z).some((d) => distanceToEdge(nodes, d, mid.x, mid.z) < d.halfWidth + 1)) continue;
        const [ux, uz] = [(b.x - a.x) / len, (b.z - a.z) / len];
        // Not where the foot of a ramp comes down on the street itself.
        if ([-16, -8, 0, 8, 16].some((d) => edgesNear(nodes, ramps, mid.x + ux * d, mid.z + uz * d).some((r) => distanceToEdge(nodes, r, mid.x + ux * d, mid.z + uz * d) < r.halfWidth + 2))) continue;
        under++;
        const vehicle = kestrel();
        const car = new PlayerCar(vehicle, city);
        vehicle.reset(mid.x - ux * 16, 0.65, mid.z - uz * 16, Math.atan2(-ux, -uz));
        vehicle.velocity.x = ux * 20;
        vehicle.velocity.z = uz * 20;
        let highest = 0;
        for (let k = 0; k < 90; k++) {
          car.step({ throttle: 0.5, brake: 0, steer: 0, handbrake: false }, DT);
          highest = Math.max(highest, vehicle.position.y);
        }
        const gone = (vehicle.position.x - mid.x) * ux + (vehicle.position.z - mid.z) * uz;
        if (highest > 1.2 || gone < 5) held.push(`${e.a}-${e.b}`);
      }
      expect(under).toBeGreaterThan(5);
      expect(held).toEqual([]);
    }, 20_000);
  });
}

function distanceToOutline(outline: ReadonlyArray<{ x: number; z: number }>, x: number, z: number): number {
  let inside = true;
  let nearest = Infinity;
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length];
    const [ex, ez] = [q.x - p.x, q.z - p.z];
    if (ex * (z - p.z) - ez * (x - p.x) < 0) inside = false;
    const t = Math.max(0, Math.min(1, ((x - p.x) * ex + (z - p.z) * ez) / (ex * ex + ez * ez || 1)));
    nearest = Math.min(nearest, Math.hypot(p.x + ex * t - x, p.z + ez * t - z));
  });
  return inside ? 0 : nearest;
}

test('the barriers of the bridges over water in Chicago keep cars out of it', () => {
  const bake = BAKES.chicago;
  const city = createCitySim(bake);
  expect(bake.waterBridges.length).toBeGreaterThan(0);
  for (const b of bake.waterBridges) {
    const [ux, uz] = [Math.sin(b.yawRad), Math.cos(b.yawRad)];
    for (const side of [-1, 1]) {
      for (const angle of [0.3, 0.9]) {
        const [hx, hz] = [ux * Math.cos(angle) + uz * side * Math.sin(angle), uz * Math.cos(angle) - ux * side * Math.sin(angle)];
        const vehicle = kestrel();
        const car = new PlayerCar(vehicle, city);
        vehicle.reset(b.x - ux * 3, 0.65, b.z - uz * 3, Math.atan2(-hx, -hz));
        vehicle.velocity.x = hx * 25;
        vehicle.velocity.z = hz * 25;
        for (let k = 0; k < 40; k++) {
          car.step({ throttle: 0.5, brake: 0, steer: 0, handbrake: false }, DT);
          const [dx, dz] = [vehicle.position.x - b.x, vehicle.position.z - b.z];
          if (Math.abs(dx * ux + dz * uz) > b.lengthM / 2 - 1) break;
          expect(Math.abs(dx * uz - dz * ux)).toBeLessThan(b.widthM / 2);
        }
      }
    }
  }
});

test('a junction slab holds a car up as far as it is drawn, not out past it on the corners of its box', () => {
  const slab = { ...createRampCollider(0, 5, 0, 20, 0, 20, 0), padOutline: [{ x: -9, z: -9 }, { x: 9, z: -9 }, { x: 9, z: 0 }, { x: -9, z: 9 }] };
  expect(getRampSurfaceAt(slab, 8, -3)?.y).toBe(5);
  expect(getRampSurfaceAt(slab, 6, 6)).toBeNull();
});

describe('a crash barrier', () => {
  test('that ends in the way leads a car round it on the side of its road', () => {
    for (const [side, x] of [[1, 0], [1, -0.4], [-1, 0], [-1, 0.4]]) {
      const v = kestrel();
      v.reset(x, 0.62, 0, 0);
      v.velocity.z = -22;
      // A rail along the way the car goes, its end 6 m ahead; its road lies to `side`.
      const rail = createRailCollider(side, 0, 0, 0, -16, 0.62, 1.6, 20);
      const ground = createRampCollider(0, 0, 0, 80, 0, 80, 0);
      let slowest = Infinity;
      for (let i = 0; i < 60; i++) {
        v.step({ throttle: 0.5, brake: 0, steer: 0, handbrake: false }, [ground, rail], [], 500, DT);
        slowest = Math.min(slowest, Math.hypot(v.velocity.x, v.velocity.z));
      }
      expect(slowest).toBeGreaterThan(10);
      expect(v.position.z).toBeLessThan(-14);
      expect(v.position.x * side).toBeGreaterThan(0.5);
    }
  });

  test('ending in the ramp near (-831, -675) in Chicago does not stop a car', () => {
    const bake = BAKES.chicago;
    const v = kestrel();
    const car = new PlayerCar(v, createCitySim(bake));
    // Coming down past the junction, slanting towards the edge.
    v.reset(-810.5, 7.62, -672.3, Math.atan2(22, 3.0));
    v.velocity.x = -21.8;
    v.velocity.z = -3;
    let slowest = Infinity;
    for (let i = 0; i < 80; i++) {
      car.step({ throttle: 0.8, brake: 0, steer: 0, handbrake: false }, DT);
      if (v.position.x < -826) slowest = Math.min(slowest, Math.hypot(v.velocity.x, v.velocity.z));
    }
    expect(v.position.x).toBeLessThan(-834);
    expect(slowest).toBeGreaterThan(5);
  });

  const drive = (wall: ReturnType<typeof createRailCollider>) => {
    const v = kestrel();
    // Off the ground a little, as after a crest, level with the top of the rail.
    v.reset(0, 1.75, 0, 0);
    v.velocity.z = -20;
    for (let i = 0; i < 20; i++) v.step({ throttle: 0, brake: 0, steer: 0, handbrake: false }, [createRampCollider(0, 0, 0, 40, 0, 40, 0), wall], [], 500, DT);
    return v.position.z;
  };

  test('stops a car in a hop, where a kerb of the same height would lift it over', () => {
    expect(drive(createBoxCollider(0, 0, -5, 20, 1.6, 0.62))).toBeLessThan(-5);
    expect(drive(createRailCollider(0, 1, 0, 0, -5, 20, 1.6, 0.62))).toBeGreaterThan(-5);
  });

  test('leads a car round the tip where two raised roads part, to the side it is on', () => {
    const ground = createRampCollider(0, 0, 0, 80, 0, 80, 0);
    const rail = createRailCollider(0, 1, 0, 0, -8, 1.3, 1.6, 0.62);
    const run = (tip: typeof rail, x: number) => {
      const v = kestrel();
      v.reset(x, 0.62, 0, 0);
      v.velocity.z = -14;
      for (let i = 0; i < 90; i++) v.step({ throttle: 0.5, brake: 0, steer: 0, handbrake: false }, [ground, tip], [], 500, DT);
      return v.position;
    };
    const tip = { ...rail, barrier: { x: 0, z: 1, nose: true as const } };
    for (const x of [-0.8, 0.8]) {
      const end = run(tip, x);
      expect(end.z).toBeLessThan(-14);
      expect(Math.sign(end.x)).toBe(Math.sign(x));
    }
    // Met dead centre, or without being a tip, it still holds the car.
    expect(run(tip, 0).z).toBeGreaterThan(-8);
    expect(run(rail, 0.8).z).toBeGreaterThan(-8);
  });

  test('beside another raised road does not lead a car down onto it (near (-261, 1731) in Chicago)', () => {
    const v = kestrel();
    const bake = BAKES.chicago;
    const { nodes, edges = [] } = bake.roadGraph;
    const car = new PlayerCar(v, createCitySim(bake));
    v.reset(-285, 7.62, 1734.7, -Math.PI / 2);
    v.velocity.x = 14;
    for (let i = 0; i < 180; i++) car.step({ throttle: 0.4, brake: 0, steer: 0, handbrake: false }, DT);
    const { x, y, z } = v.position;
    expect(x).toBeGreaterThan(-250);
    // Still up on its own road, the southern one of the two.
    const own = edgesNear(nodes, edges, x, z).filter((e) => distanceToEdge(nodes, e, x, z) < e.halfWidth && nodes[e.a].z > 1735 && nodes[e.b].z > 1735);
    expect(own.length).toBeGreaterThan(0);
    expect(y).toBeGreaterThan(edgeHeightAt(nodes, own[0], x, z) + 0.4);
  });

  test.each([
    ['midtown', -372, -539.6, -4, 0.5],
    ['chicago', -1470.9, -1360.5, 2, 9],
  ] as const)('is not needed where two ramps lie side by side: %s, crossing over never puts a car inside one', (id, x, z, dirX, dirZ) => {
    const bake = BAKES[id];
    const { nodes, edges = [] } = bake.roadGraph;
    const v = kestrel();
    const car = new PlayerCar(v, createCitySim(bake));
    const len = Math.hypot(dirX, dirZ);
    const top = (px: number, pz: number) => Math.max(0, ...edgesNear(nodes, edges, px, pz).filter((e) => distanceToEdge(nodes, e, px, pz) < e.halfWidth - 1).map((e) => edgeHeightAt(nodes, e, px, pz)));
    v.reset(x, top(x, z) + 0.7, z, Math.atan2(-dirX, -dirZ));
    v.velocity.x = (dirX / len) * 12;
    v.velocity.z = (dirZ / len) * 12;
    for (let i = 0; i < 60; i++) {
      car.step({ throttle: 0.5, brake: 0, steer: 0, handbrake: false }, DT);
      expect(v.position.y).toBeGreaterThan(top(v.position.x, v.position.z) - 0.2);
    }
  });

  test('goes round a dead end, leaving room to turn, but not where the road goes on out of town', () => {
    const nodes: CityRoadNode[] = [
      { id: 0, x: 0, z: 0, y: 6, neighbors: [1] },
      { id: 1, x: 0, z: 60, y: 6, neighbors: [0] },
    ];
    const edges = [{ a: 0, b: 1, halfWidth: 6, path: true }] as CityRoadEdge[];
    const { padRails } = bakeRoadDecks(nodes, edges, new Set([1]));
    expect(padRails.length).toBeGreaterThan(2);
    expect(padRails.every((r) => r.z < 0.5)).toBe(true);
    expect(Math.min(...padRails.map((r) => r.z))).toBeLessThan(-5);
  });
});
