import { type ContentCatalog, type Goal, stopsOf, type WrittenStep } from '@metro/content';
import type { z } from 'zod';
import { DEFAULT_CHECKPOINT_RADIUS_M } from '@metro/sim/game/missions';
import { type EditResult, type LevelDoc, placeEntity, snap, waypointYawFromTo } from './levelEdits';

/*
 * The places a mission leads to, and the edits on them: the checkpoints of a
 * mission of one step, or those of one step of several.
 */

type MissionDoc = NonNullable<LevelDoc['missions']>[number];
type StepDoc = z.input<typeof WrittenStep>;
type GoalDoc = z.input<typeof Goal>;

/** Whose places: a mission's by its place in the list, and in a mission of several steps one of those. */
export interface RoutePlace {
  mission: number;
  step?: number;
}

/** The goals that lead somewhere: the player is shown the way to their places. */
const LEADS: ReadonlySet<string> = new Set<Goal['type']>(['gates', 'smash', 'follow']);

const leading = (step: StepDoc): GoalDoc | undefined => step.goals.find((g) => LEADS.has(g.type));

/** Whether a step has places to pick: some have nothing but, say, police to lose. */
export const hasRoute = (step: StepDoc): boolean => leading(step) !== undefined;

const withStops = (goal: GoalDoc, stops: string[]): GoalDoc =>
  goal.type === 'gates' ? { ...goal, checkpoints: stops } : goal.type === 'smash' ? { ...goal, near: stops } : goal.type === 'follow' ? { ...goal, stops } : goal;

export interface Route {
  /** Marker ids, in order. */
  stops: readonly string[];
  /** It never has fewer than this many. */
  least: number;
  /** The marker the way to the first of them begins at. */
  from: string;
}

/** The places of a mission or a step; null where there are none to pick. */
export function routeOf(doc: LevelDoc, { mission, step }: RoutePlace): Route | null {
  const m = doc.missions?.[mission];
  if (!m) return null;
  if (!m.steps) return step === undefined ? { stops: m.checkpoints ?? [], least: 0, from: m.start } : null;
  const s = step === undefined ? undefined : m.steps[step];
  const goal = s && leading(s);
  if (!goal) return null;
  return { stops: stopsOf(goal as Goal), least: goal.type === 'smash' ? 0 : 1, from: goal.type === 'follow' ? goal.start : (s.start ?? m.start) };
}

function put(doc: LevelDoc, { mission, step }: RoutePlace, stops: string[]): EditResult {
  const change = (m: MissionDoc): MissionDoc => {
    if (!m.steps) return { ...m, checkpoints: stops };
    const goal = leading(m.steps[step!]);
    return { ...m, steps: m.steps.map((s, i) => (i === step ? { ...s, goals: s.goals.map((g) => (g === goal ? withStops(g, stops) : g)) } : s)) };
  };
  return { ok: true, doc: { ...doc, missions: doc.missions!.map((m, i) => (i === mission ? change(m) : m)) } };
}

const noRoute = (doc: LevelDoc, { mission }: RoutePlace): EditResult => ({
  ok: false,
  error: doc.missions?.[mission] ? 'pick a step that leads somewhere: one with the goal gates, smash or follow' : `no mission ${mission}`,
});

/** Appends a marker (it can't follow itself). It takes the place of the one a new step begins with, which is only its own start. */
export function addCheckpoint(doc: LevelDoc, place: RoutePlace, markerId: string): EditResult {
  const route = routeOf(doc, place);
  if (!route) return noRoute(doc, place);
  const { stops, from } = route;
  if (stops.at(-1) === markerId) return { ok: false, error: `"${markerId}" is already the last checkpoint` };
  return put(doc, place, isUnpicked(route) && markerId !== from ? [markerId] : [...stops, markerId]);
}

/** Whether a step still leads to nothing but its own start, as a new one does. */
export const isUnpicked = ({ stops, least, from }: Route): boolean => least > 0 && stops.length === 1 && stops[0] === from;

export function removeCheckpoint(doc: LevelDoc, place: RoutePlace, at: number): EditResult {
  const route = routeOf(doc, place);
  if (!route) return noRoute(doc, place);
  if (route.stops.length <= route.least) return { ok: false, error: 'this step needs at least one checkpoint: add another first' };
  return put(doc, place, route.stops.filter((_, i) => i !== at));
}

export function shiftCheckpoint(doc: LevelDoc, place: RoutePlace, at: number, by: -1 | 1): EditResult {
  const list = [...(routeOf(doc, place)?.stops ?? [])];
  const to = at + by;
  if (!list[at] || to < 0 || to >= list.length) return { ok: true, doc };
  [list[at], list[to]] = [list[to], list[at]];
  return put(doc, place, list);
}

/** Removes the last occurrence of `markerId`. */
export function removeCheckpointByMarker(doc: LevelDoc, place: RoutePlace, markerId: string): EditResult {
  const route = routeOf(doc, place);
  if (!route) return noRoute(doc, place);
  const at = route.stops.lastIndexOf(markerId);
  if (at < 0) return { ok: false, error: `"${markerId}" is not in this route` };
  return removeCheckpoint(doc, place, at);
}

/** Takes out all of them; a step that needs one starts over as a new one does. */
export function clearCheckpoints(doc: LevelDoc, place: RoutePlace): EditResult {
  const route = routeOf(doc, place);
  if (!route) return noRoute(doc, place);
  if (route.stops.length === 0 || isUnpicked(route)) return { ok: true, doc };
  return put(doc, place, route.least > 0 ? [route.from] : []);
}

/** Where the last place is (or the start while there is none): the next one is headed for from here. */
export function lastWaypoint(doc: LevelDoc, place: RoutePlace): { id: string; x: number; y: number; z: number } | null {
  const route = routeOf(doc, place);
  const id = route && (route.stops.at(-1) ?? route.from);
  const marker = (doc.entities ?? []).find((e) => e.kind === 'marker' && e.id === id);
  if (marker?.kind !== 'marker') return null;
  return { id: marker.id, x: marker.at[0], y: marker.at[1], z: marker.at[2] };
}

export interface RouteCheckpointInput {
  x: number;
  z: number;
  y?: number;
  radius?: number;
  autoOrient?: boolean;
  existingMarkerId?: string;
}

/**
 * Adds a stop picked on the map. Attaches `existingMarkerId` when supplied, or
 * drops a new marker at (`x`, `y ?? 0`, `z`), turned to face on from the place
 * before it.
 */
export function appendRouteCheckpoint(doc: LevelDoc, catalog: ContentCatalog, place: RoutePlace, input: RouteCheckpointInput): EditResult {
  if (!routeOf(doc, place)) return noRoute(doc, place);
  if (input.existingMarkerId) return addCheckpoint(doc, place, input.existingMarkerId);
  const sx = snap(input.x);
  const sz = snap(input.z);
  const prev = lastWaypoint(doc, place);
  let yawRad: number | undefined;
  if (input.autoOrient !== false && prev && Math.hypot(sx - prev.x, sz - prev.z) >= 1) {
    yawRad = waypointYawFromTo(prev.x, prev.z, sx, sz);
  }
  const radius =
    input.radius !== undefined && Math.abs(input.radius - DEFAULT_CHECKPOINT_RADIUS_M) > 1e-6 ? input.radius : undefined;
  const placed = placeEntity(doc, catalog, null, sx, sz, { y: input.y, yawRad, radius });
  if (!placed.ok) return placed;
  return addCheckpoint(placed.doc, place, placed.doc.entities!.at(-1)!.id!);
}

/** The steps of a read mission that lead nowhere yet, by title. */
export function unpickedSteps(doc: LevelDoc, mission: number): string[] {
  return (doc.missions?.[mission]?.steps ?? []).flatMap((s, step) => {
    const route = routeOf(doc, { mission, step });
    return route && isUnpicked(route) ? [s.title] : [];
  });
}

