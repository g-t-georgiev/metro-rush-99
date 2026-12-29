import type { EntityOutline } from './entityPick';
import { type Ray, rayGround } from './orbit';
import type { JunctionLegRoad, LegSpot } from '@metro/sim/game/junctions';
import type { LightCrossing } from './signalEdits';
import { type PlanView, worldToScreen } from './viewport';

/** How a road's light looks, on the map and in the panel. */
export const LAMP_COLORS = { green: '#22c55e', amber: '#fbbf24', red: '#ef4444' } as const;
const CROSSING = '#22d3ee';
const OWN = '#f59e0b';
const DARK = '#0f172a';
/** How far along a road the highlight reaches, m. */
const REACH_M = 45;
export const STEP_M = 3;
/** A road goes on in one that turns off less than this (the cosine of 60 degrees). */
const AHEAD_COS = 0.5;
/** The letters keep at least this far from the crossing's middle on screen, px. */
const LETTER_PX = 34;
const LETTER_R_PX = 11;

type Dot = { x: number; z: number };

function line(ctx: CanvasRenderingContext2D, view: PlanView, points: readonly Dot[], color: string, width: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach((p, i) => {
    const s = worldToScreen(view, p.x, p.z);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.stroke();
}

/** The middle line of a road from the crossing out, a point every `STEP_M`. Where it forks or meets another soon, on along the straightest. */
export function roadLine(c: LightCrossing, road: JunctionLegRoad, reachM = REACH_M): Dot[] {
  const out: Dot[] = [];
  let on: JunctionLegRoad | undefined = road;
  let before = 0;
  for (let m = 0; m <= reachM && on; m += STEP_M) {
    while (on && m - before > on.fullM) {
      before += on.fullM;
      const last: LegSpot = on.at(on.fullM - 0.01)!;
      const from: JunctionLegRoad = on;
      const next: JunctionLegRoad[] = (c.legs.get(from.end) ?? []).filter((r) => r.ux * last.ux + r.uz * last.uz > AHEAD_COS);
      on = next.length > 0 ? next.reduce((a, b) => (b.ux * last.ux + b.uz * last.uz > a.ux * last.ux + a.uz * last.uz ? b : a)) : undefined;
    }
    const spot = on?.at(m - before);
    if (spot) out.push({ x: spot.x, z: spot.z });
  }
  return out;
}

/** The short roads between the crossings of a group. */
export const joinsOf = (c: LightCrossing): [Dot, Dot][] =>
  c.nodes.flatMap((n) => c.legs.get(n.id)!.flatMap((r) => (r.joins && n.id < r.end ? [[n, c.nodes.find((o) => o.id === r.end)!] as [Dot, Dot]] : [])));

/** All crossings with lights as dots, the ones that share a plan joined up; the picked one with its roads. `lit` are the roads to show with green. */
export function drawCrossings(ctx: CanvasRenderingContext2D, view: PlanView, crossings: readonly LightCrossing[], picked: LightCrossing | null, hovered: LightCrossing | null, lit: readonly number[]): void {
  ctx.lineCap = 'round';
  for (const c of crossings) {
    const color = c.own ? OWN : CROSSING;
    const big = c === picked || c === hovered;
    for (const j of joinsOf(c)) line(ctx, view, j, color, big ? 5 : 3);
    for (const n of c.nodes) {
      const s = worldToScreen(view, n.x, n.z);
      ctx.beginPath();
      ctx.arc(s.x, s.y, big ? 8 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.strokeStyle = big ? '#f8fafc' : DARK;
      ctx.lineWidth = big ? 2.5 : 1.5;
      ctx.fill();
      ctx.stroke();
    }
  }
  if (!picked) return;
  for (const way of lit) {
    const w = Math.max(6, picked.ways[way].road.edge.halfWidth * view.pxPerM);
    const points = roadLine(picked, picked.ways[way].road);
    line(ctx, view, points, DARK, w + 4);
    line(ctx, view, points, LAMP_COLORS.green, w);
  }
  ctx.font = '700 13px "Archivo Narrow", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const drawn: { x: number; y: number }[] = [];
  picked.ways.forEach(({ road: r }, way) => {
    const spot = (m: number) => {
      const at = roadLine(picked, r, m).at(-1)!;
      return worldToScreen(view, at.x, at.z);
    };
    let m = Math.max(REACH_M * 0.75, LETTER_PX / view.pxPerM);
    let s = spot(m);
    // Where two roads run close together the second letter stands further out.
    for (let tries = 0; tries < 4 && drawn.some((d) => Math.hypot(d.x - s.x, d.y - s.y) < 2 * LETTER_R_PX); tries++) s = spot((m += (2 * LETTER_R_PX) / view.pxPerM));
    drawn.push(s);
    ctx.beginPath();
    ctx.arc(s.x, s.y, LETTER_R_PX, 0, Math.PI * 2);
    ctx.fillStyle = lit.includes(way) ? LAMP_COLORS.green : DARK;
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = lit.includes(way) ? DARK : '#f8fafc';
    ctx.fillText(picked.letters[way], s.x, s.y + 1);
  });
}

/** The same marks for the 3D view, which draws outlines: a ring at each crossing, and the roads with green. */
export function crossingOutlines(c: LightCrossing, lit: readonly number[]): EntityOutline[] {
  const flat = { index: -1, kind: 'lights', layer: 0, height: 0 };
  return [
    { ...flat, shapes: c.nodes.map((n) => ({ type: 'circle' as const, x: n.x, z: n.z, r: 6 })) },
    ...lit.map((way): EntityOutline => {
      const { road } = c.ways[way];
      const points = roadLine(c, road);
      const a = points[Math.min(points.length - 2, Math.round(road.mouthM / STEP_M))];
      const b = points[points.length - 1];
      return { ...flat, shapes: [{ type: 'box', x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, w: road.edge.halfWidth * 2, d: Math.hypot(b.x - a.x, b.z - a.z), yawRad: Math.atan2(b.x - a.x, b.z - a.z) }] };
    }),
  ];
}

/** The crossing under the pointer in 3D: also right on one up on a raised road. */
export function crossingOnRay(crossings: readonly LightCrossing[], ray: Ray, reachM: number): LightCrossing | null {
  let best: LightCrossing | null = null;
  let least = reachM;
  for (const c of crossings) {
    for (const n of c.nodes) {
      const g = rayGround(ray, n.y ?? 0);
      const m = g ? Math.hypot(g.x - n.x, g.z - n.z) : Infinity;
      if (m <= least) [best, least] = [c, m];
    }
  }
  return best;
}
