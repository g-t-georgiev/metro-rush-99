import type { CityRoadNode } from './cityBake';
import { type CityRoadEdge, distanceToEdge, edgeHeightAt, edgesNear, isDeckEdge, junctionAxis, nodeY } from './roadNetwork';

/** Raised roads turn at most this much from one straight piece to the next. */
const BEND_STEP_RAD = (8 * Math.PI) / 180;
/** Gentler bends stay as they are: their corners do not show. */
const BEND_FROM_RAD = (10 * Math.PI) / 180;
/** Sharper ones are hairpins, with room to turn round them. */
const BEND_TO_RAD = (130 * Math.PI) / 180;
const BEND_RADIUS_M = 45;
/** A rounded road leaves its old line by at most this much, unless it needs more to turn at all. */
const BEND_OFF_LINE_M = 1;
/** The inner edge keeps a radius of at least this. */
const INNER_RADIUS_M = 1.5;
/** An arc takes up at most this share of the road on either side. */
const BEND_SHARE = 0.45;
/** Less towards a junction: the roads part there, and both must stay where they are. */
const BEND_SHARE_AT_JUNCTION = 0.25;
/** No piece of an arc is shorter than this. */
const PIECE_M = 3;
/** Where another raised road lies against this one, less than this higher or lower, cars cross from one to the other: both keep close to their lines. */
const BESIDE_LEVEL_M = 1.76;
const BESIDE_OFF_LINE_M = 0.3;
const BESIDE_FROM_RAD = (18 * Math.PI) / 180;

/**
 * Rounds the bends of the raised roads, in place: where one just runs on into
 * another at an angle, an arc of short pieces takes the place of the corner.
 * It is the road itself that is rounded, so whatever drives there follows it.
 */
export function roundDeckBends(nodes: CityRoadNode[], edges: CityRoadEdge[]): void {
  const decks = new Map<number, CityRoadEdge[]>();
  for (const e of edges) {
    if (!isDeckEdge(nodes, e)) continue;
    for (const id of [e.a, e.b]) decks.set(id, [...(decks.get(id) ?? []), e]);
  }
  const raised = edges.filter((e) => isDeckEdge(nodes, e));
  const beside = new Set(
    [...decks].flatMap(([id, roads]) => {
      const n = nodes[id];
      const reach = Math.max(...roads.map((e) => e.halfWidth));
      return edgesNear(nodes, raised, n.x, n.z).some((e) => !roads.includes(e) && distanceToEdge(nodes, e, n.x, n.z) < reach + e.halfWidth && Math.abs(edgeHeightAt(nodes, e, n.x, n.z) - nodeY(n)) < BESIDE_LEVEL_M) ? [id] : [];
    }),
  );
  for (const [id, roads] of decks) {
    const n = nodes[id];
    if (roads.length !== 2 || n.neighbors.length !== 2) continue;
    const [first, second] = roads[0].b === id ? roads : [roads[1], roads[0]];
    const [from, to] = [first, second].map((e) => nodes[e.a === id ? e.b : e.a]);
    const [inM, outM] = [Math.hypot(n.x - from.x, n.z - from.z), Math.hypot(to.x - n.x, to.z - n.z)];
    if (Math.min(inM, outM) < 1 || from === to) continue;
    const [ux, uz, vx, vz] = [(n.x - from.x) / inM, (n.z - from.z) / inM, (to.x - n.x) / outM, (to.z - n.z) / outM];
    const cross = ux * vz - uz * vx;
    const turn = Math.atan2(Math.abs(cross), ux * vx + uz * vz);
    if (turn < (beside.has(id) ? BESIDE_FROM_RAD : BEND_FROM_RAD) || turn > BEND_TO_RAD) continue;
    const share = (far: CityRoadNode) => (far.neighbors.length === 2 ? BEND_SHARE : BEND_SHARE_AT_JUNCTION);
    const half = Math.min(first.halfWidth, second.halfWidth);
    const least = half + INNER_RADIUS_M;
    const offLine = 1 / Math.cos(turn / 2) - 1;
    const mostOff = beside.has(id) ? BESIDE_OFF_LINE_M : BEND_OFF_LINE_M;
    const wanted = Math.max(least, Math.min(BEND_RADIUS_M, mostOff / offLine));
    const radius = Math.min(wanted, Math.min(inM * share(from), outM * share(to)) / Math.tan(turn / 2));
    if (radius < least) continue;

    const back = radius * Math.tan(turn / 2);
    const side = Math.sign(cross);
    const start = { x: n.x - ux * back, z: n.z - uz * back, y: nodeY(n) + ((nodeY(from) - nodeY(n)) * back) / inM };
    const endY = nodeY(n) + ((nodeY(to) - nodeY(n)) * back) / outM;
    const [cx, cz] = [start.x - uz * radius * side, start.z + ux * radius * side];
    const steps = Math.max(1, Math.min(Math.ceil(turn / BEND_STEP_RAD), Math.round((radius * turn) / PIECE_M)));
    const arc: CityRoadNode[] = [];
    for (let k = 0; k <= steps; k++) {
      const angle = (side * turn * k) / steps;
      const [px, pz] = [start.x - cx, start.z - cz];
      const place = {
        x: cx + px * Math.cos(angle) - pz * Math.sin(angle),
        z: cz + px * Math.sin(angle) + pz * Math.cos(angle),
        y: start.y + ((endY - start.y) * k) / steps,
        axisRad: junctionAxis(ux * Math.cos(angle) - uz * Math.sin(angle), ux * Math.sin(angle) + uz * Math.cos(angle)),
        neighbors: [],
      };
      // The old junction becomes the middle of the arc.
      if (k === Math.floor(steps / 2)) arc.push(Object.assign(n, place));
      else {
        const added: CityRoadNode = { ...n, ...place, id: nodes.length };
        nodes.push(added);
        arc.push(added);
      }
    }
    const last = arc[arc.length - 1];
    /** Moves an end of a road (and its far node's link) from the old junction to an end of the arc. */
    const move = (e: CityRoadEdge, far: CityRoadNode, end: CityRoadNode) => {
      if (e.a === id) e.a = end.id;
      else e.b = end.id;
      far.neighbors[far.neighbors.indexOf(id)] = end.id;
      end.neighbors.push(far.id);
    };
    move(first, from, arc[0]);
    move(second, to, last);
    const forth = first.b === arc[0].id;
    for (let k = 0; k < steps; k++) {
      const [a, b] = forth ? [arc[k], arc[k + 1]] : [arc[k + 1], arc[k]];
      arc[k].neighbors.push(arc[k + 1].id);
      arc[k + 1].neighbors.push(arc[k].id);
      edges.push({ ...(first.halfWidth <= second.halfWidth ? first : second), a: a.id, b: b.id });
    }
    // The far ends still count on finding these two roads by their nodes.
    decks.set(id, []);
  }
}
