import type { EntityOutline } from './entityPick';
import { duplicateEntity, EditResult, entityAnchor, hasYaw, LevelDoc, missionsUsing, moveEntityTo, rotateEntityTo } from './levelEdits';

/*
 * Edits on everything selected at once. Each gives one new level, so it is
 * one step to undo; if one of the things can't take the edit, none does.
 */

/** Moves the entities by whole metres, keeping where they stand to each other. */
export function moveEntities(doc: LevelDoc, indices: readonly number[], dx: number, dz: number): EditResult {
  const mx = Math.round(dx);
  const mz = Math.round(dz);
  if (mx === 0 && mz === 0) return { ok: true, doc };
  let next = doc;
  for (const i of indices) {
    const e = next.entities?.[i];
    if (!e) return { ok: false, error: `no entity ${i}` };
    const a = entityAnchor(e);
    const r = moveEntityTo(next, i, a.x + mx, a.z + mz);
    if (!r.ok) return r;
    next = r.doc;
  }
  return { ok: true, doc: next };
}

/** The middle of the entities' anchors: what a group is carried and turned by. */
export function groupCentre(doc: LevelDoc, indices: readonly number[]): { x: number; z: number } {
  const at = indices.flatMap((i) => (doc.entities?.[i] ? [entityAnchor(doc.entities[i])] : []));
  if (at.length === 0) return { x: 0, z: 0 };
  const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
  return { x: mid(at.map((a) => a.x)), z: mid(at.map((a) => a.z)) };
}

export function canTurn(doc: LevelDoc, indices: readonly number[]): boolean {
  return indices.length > 0 && indices.every((i) => !!doc.entities?.[i] && hasYaw(doc.entities[i]));
}

/** Turns the entities together round their middle; to the left on the plan for a positive angle. */
export function turnEntities(doc: LevelDoc, indices: readonly number[], byRad: number): EditResult {
  if (!canTurn(doc, indices)) return { ok: false, error: 'only structures and markers turn' };
  const c = groupCentre(doc, indices);
  const cos = Math.cos(byRad);
  const sin = Math.sin(byRad);
  const tenth = (v: number) => Math.round(v * 10) / 10;
  let next = doc;
  for (const i of indices) {
    const e = next.entities![i] as { yawRad?: number; at: [number, number, number] };
    const r = rotateEntityTo(next, i, (e.yawRad ?? 0) + byRad);
    if (!r.ok) return r;
    next = r.doc;
    if (indices.length === 1) continue;
    const dx = e.at[0] - c.x;
    const dz = e.at[2] - c.z;
    const entities = [...next.entities!];
    entities[i] = { ...entities[i], at: [tenth(c.x + dx * cos + dz * sin), e.at[1], tenth(c.z - dx * sin + dz * cos)] } as (typeof entities)[number];
    next = { ...next, entities };
  }
  return { ok: true, doc: next };
}

export function removeEntities(doc: LevelDoc, indices: readonly number[]): EditResult {
  const gone = new Set(indices);
  for (const i of gone) {
    const e = doc.entities?.[i];
    if (!e) return { ok: false, error: `no entity ${i}` };
    const using = e.kind === 'marker' ? missionsUsing(doc, e.id) : [];
    if (using.length > 0) return { ok: false, error: `marker "${e.kind === 'marker' ? e.id : i}" is used by ${using.map((m) => `"${m}"`).join(', ')}` };
  }
  return { ok: true, doc: { ...doc, entities: (doc.entities ?? []).filter((_, i) => !gone.has(i)) } };
}

/** Copies of the entities, 10 m east and south of them; the copies are the last `indices.length` entities. */
export function duplicateEntities(doc: LevelDoc, indices: readonly number[]): EditResult {
  let next = doc;
  for (const i of indices) {
    const r = duplicateEntity(next, i);
    if (!r.ok) return r;
    next = r.doc;
  }
  return { ok: true, doc: next };
}

/** Everything whose middle lies in the box between two corners; whole-map things (rivers, zones) are left out. */
export function entitiesInBox(outlines: readonly EntityOutline[], a: { x: number; z: number }, b: { x: number; z: number }): number[] {
  const [x0, x1] = a.x < b.x ? [a.x, b.x] : [b.x, a.x];
  const [z0, z1] = a.z < b.z ? [a.z, b.z] : [b.z, a.z];
  return outlines
    .filter((o) => o.kind !== 'river' && o.kind !== 'zone' && o.kind !== 'transit' && o.shapes.length > 0)
    .filter(({ shapes: [s] }) => s.x >= x0 && s.x <= x1 && s.z >= z0 && s.z <= z1)
    .map((o) => o.index);
}
