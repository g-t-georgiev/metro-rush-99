import type { CityRoadNode } from './cityBake';
import type { CityRoadEdge } from './roadNetwork';

/*
 * One-way roads. A road path can be `oneWay`: traffic and cops on patrol
 * drive it only from its first point to its last, while players, racers and
 * cops in pursuit go either way. Each junction lists where that traffic may
 * go next, leaving out roads it could never get out of again (a one-way
 * street cut off by the map edge, say).
 */

/** Where civil traffic may drive on to from `node`; any road, when it is somewhere it should not be. */
export function trafficWays(node: Readonly<CityRoadNode>): readonly number[] {
  return node.trafficOut && node.trafficOut.length > 0 ? node.trafficOut : node.neighbors;
}

/** The same for cops on patrol, who never leave town. */
export function patrolWays(node: Readonly<CityRoadNode>): readonly number[] {
  return node.patrolOut && node.patrolOut.length > 0 ? node.patrolOut : node.neighbors;
}

/** Whether traffic can drive on from `node` by the rules, so may be put there. */
export function isTrafficNode(node: Readonly<CityRoadNode>): boolean {
  return node.trafficOut ? node.trafficOut.length > 0 : node.neighbors.length > 0;
}

/** The same for cops on patrol. */
export function isPatrolNode(node: Readonly<CityRoadNode>): boolean {
  return node.patrolOut ? node.patrolOut.length > 0 : node.neighbors.length > 0;
}

/**
 * Fills in `trafficOut` and `patrolOut` on every node of a network with
 * one-way roads (others are left alone: every neighbour is fine there).
 * `exits` are the roads out of town, where traffic that leaves by one comes
 * back by another.
 */
export function markTrafficDirections(nodes: CityRoadNode[], edges: readonly CityRoadEdge[], exits: readonly number[]): void {
  if (!edges.some((e) => e.oneWay)) return;
  const legal: number[][] = nodes.map(() => []);
  for (const e of edges) {
    // A closed junction is not linked any more.
    if (!nodes[e.a].neighbors.includes(e.b)) continue;
    legal[e.a].push(e.b);
    if (!e.oneWay) legal[e.b].push(e.a);
  }
  const within = (hub: boolean): number[][] => {
    // Out of town is one more junction that every exit joins.
    const graph = legal.map((l) => [...l]);
    graph.push([]);
    if (hub) {
      const town = nodes.length;
      for (const id of exits) {
        if (graph.some((l, from) => from !== id && l.includes(id))) graph[id].push(town);
        if (legal[id].length > 0) graph[town].push(id);
      }
    }
    const group = strongComponents(graph);
    const size = new Map<number, number>();
    for (const g of group) size.set(g, (size.get(g) ?? 0) + 1);
    let main = 0;
    for (const [g, n] of size) if (n > (size.get(main) ?? 0)) main = g;
    return legal.map((l, id) => (group[id] === main ? l.filter((to) => group[to] === main) : []));
  };
  const traffic = within(true);
  const patrol = within(false);
  for (const n of nodes) {
    n.trafficOut = traffic[n.id];
    n.patrolOut = patrol[n.id];
  }
}

/** For each vertex, the group of vertices that can all reach each other (Tarjan's algorithm, without recursion). */
function strongComponents(graph: readonly number[][]): number[] {
  const group = graph.map(() => -1);
  const index = graph.map(() => -1);
  const low = graph.map(() => 0);
  const onStack = graph.map(() => false);
  const stack: number[] = [];
  let next = 0;
  let groups = 0;
  for (let root = 0; root < graph.length; root++) {
    if (index[root] >= 0) continue;
    const work: Array<{ v: number; i: number }> = [{ v: root, i: 0 }];
    while (work.length > 0) {
      const frame = work[work.length - 1];
      const { v } = frame;
      if (frame.i === 0) {
        index[v] = low[v] = next++;
        stack.push(v);
        onStack[v] = true;
      }
      if (frame.i < graph[v].length) {
        const to = graph[v][frame.i++];
        if (index[to] < 0) work.push({ v: to, i: 0 });
        else if (onStack[to]) low[v] = Math.min(low[v], index[to]);
        continue;
      }
      if (low[v] === index[v]) {
        let u: number;
        do {
          u = stack.pop()!;
          onStack[u] = false;
          group[u] = groups;
        } while (u !== v);
        groups++;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1].v;
        low[parent] = Math.min(low[parent], low[v]);
      }
    }
  }
  return group;
}
