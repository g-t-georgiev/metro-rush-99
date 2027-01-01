import { type Level, missionMarkers, stopsOf } from '@metro/content';
import type { CityBake } from '@metro/sim/game/cityBake';
import { type MissionDefinition, missionsFromLevel } from '@metro/sim/game/missions';
import type { PitGate } from '@metro/sim/game/pits';
import type { SlalomGate } from '@metro/sim/game/slalom';
import { RaceGate, raceCourse } from '@metro/sim/game/raceGates';
import { EditResult, LevelDoc, setEntityField } from './levelEdits';

/** A gate as the game races it, whatever its marker looks like: the road gives its direction and width unless the level does. */
export interface PlanGate {
  /** The checkpoint's marker id. */
  id: string;
  x: number;
  z: number;
  radius: number;
  /** Unit direction of travel through it. */
  nx: number;
  nz: number;
  /** From its middle to either end. */
  halfM: number;
}

/** Turning a gate by its handle goes in 5° steps. */
const GATE_SNAP = Math.PI / 36;

type MissionDef = Level['missions'][number];

/** A mission as the game has it; null while a marker it names is missing. */
function playable(level: Level, def: MissionDef): MissionDefinition | null {
  const markers = new Set(level.entities.flatMap((e) => (e.kind === 'marker' ? [e.id] : [])));
  if (missionMarkers(def).some((id) => !markers.has(id))) return null;
  // Built from this one mission, so a broken one elsewhere does not hide it.
  return missionsFromLevel({ ...level, missions: [def] })[0] ?? null;
}

/** What stands along a mission's course besides its checkpoints. */
export function missionExtras(level: Level, missionId: string): { slalom: SlalomGate[]; pits: PitGate[] } {
  const def = level.missions.find((m) => m.id === missionId);
  const mission = def && playable(level, def);
  const runs = mission ? (mission.stages ?? [mission]) : [];
  return { slalom: runs.flatMap((r) => r.slalom ?? []), pits: runs.flatMap((r) => r.pits ?? []) };
}

/** The mission's gates in order, from the game's own rules. */
export function missionGates(level: Level, bake: CityBake, missionId: string): PlanGate[] {
  const def = level.missions.find((m) => m.id === missionId);
  const mission = def && playable(level, def);
  if (!def || !mission) return [];
  // Each step of a mission of several has a course of its own.
  const runs = (mission.stages ?? [mission]).map((run, i) => ({ run, ids: def.steps ? def.steps[i].goals.flatMap(stopsOf) : def.checkpoints }));
  return runs.flatMap(({ run, ids }) => raceCourse(run, bake.roadGraph).gates.map((g: RaceGate, i) => ({
    id: ids[i],
    x: g.x,
    z: g.z,
    radius: g.radius,
    nx: g.nx,
    nz: g.nz,
    halfM: g.reachM + g.radius,
  })));
}

/** The mission whose gate a marker is: the one shown if it goes through there, else the first that does. */
export function gateMission(doc: LevelDoc, markerId: string, shownId: string | null): string | null {
  const through = (doc.missions ?? []).filter((m) => m.checkpoints?.includes(markerId) || m.steps?.some((s) => s.goals.some((g) => stopsOf(g).includes(markerId))));
  return (through.find((m) => m.id === shownId) ?? through[0])?.id ?? null;
}

type MarkerDoc = Extract<NonNullable<LevelDoc['entities']>[number], { kind: 'marker' }>;

/** The gate with what the marker says now, as while it is being dragged. */
export function gateWith(gate: PlanGate, marker: MarkerDoc): PlanGate {
  const { yawRad, widthM } = marker.gate ?? {};
  return {
    ...gate,
    x: marker.at[0],
    z: marker.at[2],
    nx: yawRad === undefined ? gate.nx : -Math.sin(yawRad),
    nz: yawRad === undefined ? gate.nz : -Math.cos(yawRad),
    halfM: widthM === undefined ? gate.halfM : Math.max(gate.radius, widthM / 2),
  };
}

export interface GateHandles {
  /** Drag it round to turn the gate. */
  way: { x: number; z: number };
  /** Drag either to make it wider or narrower. */
  ends: [{ x: number; z: number }, { x: number; z: number }];
}

export function gateHandles(g: PlanGate, reachM: number): GateHandles {
  return {
    way: { x: g.x + g.nx * (g.radius + reachM), z: g.z + g.nz * (g.radius + reachM) },
    ends: [
      { x: g.x - g.nz * g.halfM, z: g.z + g.nx * g.halfM },
      { x: g.x + g.nz * g.halfM, z: g.z - g.nx * g.halfM },
    ],
  };
}

/** Sets the way through a gate, as a heading. */
export function setGateYaw(doc: LevelDoc, index: number, yawRad: number): EditResult {
  const e = doc.entities?.[index];
  if (e?.kind !== 'marker') return { ok: false, error: 'only checkpoints have a gate' };
  const yaw = Math.round(Math.atan2(Math.sin(yawRad), Math.cos(yawRad)) * 10000) / 10000;
  return setEntityField(doc, index, 'gate', { ...e.gate, yawRad: Object.is(yaw, -0) ? 0 : yaw });
}

/** Faces the gate towards (x, z). */
export function turnGate(doc: LevelDoc, index: number, x: number, z: number): EditResult {
  const e = doc.entities?.[index];
  if (e?.kind !== 'marker') return { ok: false, error: 'only checkpoints have a gate' };
  const dx = x - e.at[0];
  const dz = z - e.at[2];
  if (Math.hypot(dx, dz) < 0.5) return { ok: true, doc };
  return setGateYaw(doc, index, Math.round(Math.atan2(-dx, -dz) / GATE_SNAP) * GATE_SNAP);
}

/** Makes the gate reach as far to each side as (x, z) lies from its middle; never less than its radius, which always counts. */
export function widenGate(doc: LevelDoc, index: number, gate: PlanGate, x: number, z: number): EditResult {
  const e = doc.entities?.[index];
  if (e?.kind !== 'marker') return { ok: false, error: 'only checkpoints have a gate' };
  const half = Math.abs((x - e.at[0]) * -gate.nz + (z - e.at[2]) * gate.nx);
  return setEntityField(doc, index, 'gate', { ...e.gate, widthM: Math.round(Math.max(gate.radius, half) * 2) });
}

/** Back to the road's own direction and width. */
export function resetGate(doc: LevelDoc, index: number): EditResult {
  const e = doc.entities?.[index];
  if (e?.kind !== 'marker' || !e.gate) return { ok: true, doc };
  return setEntityField(doc, index, 'gate', e.gate.anyWay === undefined ? undefined : { anyWay: e.gate.anyWay });
}
