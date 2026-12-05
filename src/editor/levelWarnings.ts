import { ContentCatalog } from '@metro/content';
import { CityBake, ROAD_HALF_WIDTH_M } from '../game/cityBake';
import { entityAnchor, LevelDoc } from './levelEdits';
import { entityOutlines, EntityShape, pickEntity } from './entityPick';

/**
 * Things that are valid but probably wrong, which the schema can't see: a
 * building standing on a road (often after a road moved), something off the
 * map, a mission that starts inside a building or has nowhere to go.
 */
export interface LevelWarning {
  message: string;
  /** What to select when the warning is clicked. */
  entity?: number;
  mission?: number;
}

/** Kinds that must keep off the roads. Ramps, props, landmarks (the stunt deck) and markers may stand on them. */
const OFF_ROAD_KINDS = new Set(['building']);
/** Missions that drive to checkpoints. */
const NEEDS_CHECKPOINTS = new Set(['checkpoint', 'circuit', 'blitz']);
/** Overlaps smaller than this (metres) are ignored: footprints may touch the curb. */
const OVERLAP_SLACK_M = 0.5;

function aabb(s: EntityShape): { x0: number; x1: number; z0: number; z1: number } {
  if (s.type === 'circle') return { x0: s.x - s.r, x1: s.x + s.r, z0: s.z - s.r, z1: s.z + s.r };
  const c = Math.abs(Math.cos(s.yawRad));
  const n = Math.abs(Math.sin(s.yawRad));
  const hx = (s.w * c + s.d * n) / 2;
  const hz = (s.w * n + s.d * c) / 2;
  return { x0: s.x - hx, x1: s.x + hx, z0: s.z - hz, z1: s.z + hz };
}

type Box = { x0: number; x1: number; z0: number; z1: number };

/** The baked road pieces as boxes (the grid's lines stop at the river, so the bake is the truth). */
function roadBoxes(bake: CityBake): Array<Box & { label: string }> {
  const nodes = bake.roadGraph.nodes;
  const out: Array<Box & { label: string }> = [];
  for (const n of nodes) {
    for (const id of n.neighbors) {
      const m = nodes[id];
      if (!m || id < n.id) continue;
      // A road at an angle has no tight box; its overlaps are left to the play-test.
      if (n.x !== m.x && n.z !== m.z) continue;
      out.push({
        x0: Math.min(n.x, m.x) - ROAD_HALF_WIDTH_M,
        x1: Math.max(n.x, m.x) + ROAD_HALF_WIDTH_M,
        z0: Math.min(n.z, m.z) - ROAD_HALF_WIDTH_M,
        z1: Math.max(n.z, m.z) + ROAD_HALF_WIDTH_M,
        label: n.x === m.x ? `the avenue at x = ${n.x}` : `the street at z = ${n.z}`,
      });
    }
  }
  return out;
}

const overlaps = (a: Box, b: Box, slack = 0) => a.x1 > b.x0 + slack && a.x0 < b.x1 - slack && a.z1 > b.z0 + slack && a.z0 < b.z1 - slack;

export function levelWarnings(doc: LevelDoc, catalog: ContentCatalog, bake: CityBake): LevelWarning[] {
  const out: LevelWarning[] = [];
  const h = doc.bounds.halfExtent;
  const roads = roadBoxes(bake);

  const entities = doc.entities ?? [];
  const outlines = entityOutlines(doc, catalog);
  const name = (i: number) => {
    const e = entities[i];
    return e.id ? `${e.kind} "${e.id}"` : 'prefab' in e ? `${e.kind} ${e.prefab} (entities[${i}])` : `${e.kind} (entities[${i}])`;
  };

  outlines.forEach((o) => {
    const e = entities[o.index];
    const a = entityAnchor(e);
    if (e.kind !== 'river' && (Math.abs(a.x) > h || Math.abs(a.z) > h)) {
      out.push({ message: `${name(o.index)} is off the map (±${h} m)`, entity: o.index });
      return;
    }
    if (!OFF_ROAD_KINDS.has(e.kind)) return;
    for (const s of o.shapes) {
      const road = roads.find((r) => overlaps(aabb(s), r, OVERLAP_SLACK_M));
      if (road) {
        out.push({ message: `${name(o.index)} stands on ${road.label}`, entity: o.index });
        return;
      }
    }
  });

  const solid = outlines.filter((o) => o.kind === 'building');
  const markers = new Map(entities.flatMap((e) => (e.kind === 'marker' ? [[e.id, e] as const] : [])));
  (doc.missions ?? []).forEach((m, i) => {
    const start = markers.get(m.start);
    // The car is dropped at the start marker; inside a building it is stuck.
    const inside = start ? pickEntity(solid, start.at[0], start.at[2], 1e6) : null;
    if (inside !== null) {
      out.push({ message: `mission "${m.id}" starts inside ${name(inside)}`, mission: i });
    }
    if (NEEDS_CHECKPOINTS.has(m.kind) && (m.checkpoints ?? []).length === 0) {
      out.push({ message: `${m.kind} mission "${m.id}" has no checkpoints`, mission: i });
    }
  });
  return out;
}

/** What a validation error points at: `…: entities[4].prefab: …` → entity 4. */
export function errorTarget(error: string): { entity?: number; mission?: number } {
  const e = /: entities\[(\d+)\]/.exec(error);
  if (e) return { entity: Number(e[1]) };
  const m = /: missions\[(\d+)\]/.exec(error);
  if (m) return { mission: Number(m[1]) };
  return {};
}
