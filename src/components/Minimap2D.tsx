import { useEffect, useRef } from 'react';
import { CityMapLayout } from '@metro/sim/game/cityBake';
import { MissionHudState } from '@metro/sim/game/missions';
import type { RoutePoint } from '@metro/sim/game/roadRoute';
import { MinimapAgentMarker, MinimapPeerPose } from '../game/telemetry';
import {
  angleDelta,
  isInsideRadar,
  northOnRim,
  pinToRim,
  projectToRadar,
  radarRangeMeters,
  RadarView,
} from '../ui/minimap/radarMath';

import type { RoamerChallengeState } from '@metro/sim/ecs/roamerSystem';

interface Minimap2DProps {
  layout: CityMapLayout | null;
  playerX: number;
  playerZ: number;
  playerHeadingRad: number;
  speedKmh: number;
  drawbridgeOpenRatio: number;
  mission: MissionHudState;
  gpsPath?: RoutePoint[];
  remotePeers: MinimapPeerPose[];
  aiMarkers: MinimapAgentMarker[];
  roamerChallenge?: RoamerChallengeState | null;
}

const SIZE_PX = 180;
const CENTER = SIZE_PX / 2;
const RADIUS = SIZE_PX / 2 - 4;
/** How fast the drawn pose catches up with telemetry (per second). */
const FOLLOW_RATE = 12;

/**
 * Simplified Street GPS (Cyan & Blue) heading-up radar:
 *  - Sleek thin glowing cyan/blue border (no thick gray bezel, no compass text/ticks)
 *  - Glowing magenta street-network GPS route to active target
 *  - Bright lime-green player chevron centered
 *  - Styled circular ringed markers + pulsing target ring
 *  - Yellow triangle/arrow north indicator rotating on the rim
 */
export function Minimap2D(props: Minimap2DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const { layout } = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !layout) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const first = latest.current;
    const pose = {
      x: first.playerX,
      z: first.playerZ,
      heading: first.playerHeadingRad,
      range: radarRangeMeters(first.speedKmh),
    };
    let lastTime = performance.now();
    let frame = 0;

    const draw = (now: number) => {
      const p = latest.current;
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      const k = 1 - Math.exp(-FOLLOW_RATE * dt);
      pose.x += (p.playerX - pose.x) * k;
      pose.z += (p.playerZ - pose.z) * k;
      pose.heading += angleDelta(pose.heading, p.playerHeadingRad) * k;
      pose.range += (radarRangeMeters(p.speedKmh) - pose.range) * (k * 0.25);

      drawRadar(ctx, layout, p, {
        centerX: pose.x,
        centerZ: pose.z,
        headingRad: pose.heading,
        cx: CENTER,
        cy: CENTER,
        radiusPx: RADIUS,
        pxPerMeter: RADIUS / pose.range,
      }, now);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [layout]);

  const { mission } = props;
  return (
    <div className="relative w-fit h-fit shrink-0 rounded-full bg-slate-950/90 shadow-[0_8px_24px_rgba(0,0,0,0.7),0_0_14px_rgba(14,165,233,0.28)]">
      <canvas
        ref={canvasRef}
        width={SIZE_PX}
        height={SIZE_PX}
        className="w-[132px] h-[132px] sm:w-[172px] sm:h-[172px] block rounded-full"
        aria-label="Minimap"
      />
      {mission.targetPosition && mission.status === 'active' && (
        <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 bg-slate-950/95 border border-sky-400/50 px-1.5 text-[10px] font-mono-tabular font-semibold text-sky-300 pointer-events-none">
          {mission.distanceMeters}m
        </span>
      )}
    </div>
  );
}

function drawRadar(
  ctx: CanvasRenderingContext2D,
  layout: CityMapLayout,
  p: Minimap2DProps,
  view: RadarView,
  now: number,
): void {
  const { cx, cy, radiusPx } = view;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, SIZE_PX, SIZE_PX);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
  ctx.clip();

  // Outer void beyond city borders.
  ctx.fillStyle = '#0c131d';
  ctx.fillRect(0, 0, SIZE_PX, SIZE_PX);

  // --- Map layers, drawn in world metres under the radar transform ---
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-view.headingRad);
  ctx.scale(view.pxPerMeter, view.pxPerMeter);
  ctx.translate(-view.centerX, -view.centerZ);
  const h = layout.halfExtent;
  const minWorld = 1.5 / view.pxPerMeter;

  // Dark urban base matching Simplified Street GPS palette
  ctx.fillStyle = '#18202c';
  ctx.fillRect(-h, -h, h * 2, h * 2);

  const rect = (x: number, z: number, w: number, d: number, yawRad = 0) => {
    if (!yawRad) {
      ctx.fillRect(x - w * 0.5, z - d * 0.5, Math.max(minWorld, w), Math.max(minWorld, d));
      return;
    }
    ctx.save();
    ctx.translate(x, z);
    ctx.rotate(-yawRad);
    ctx.fillRect(-w * 0.5, -d * 0.5, Math.max(minWorld, w), Math.max(minWorld, d));
    ctx.restore();
  };

  for (const block of layout.blocks) {
    if (block.kind === 'building' || block.kind === 'bridge') continue;
    ctx.fillStyle = block.kind === 'park' ? '#173327' : block.kind === 'water' ? '#132844' : '#212b3a';
    rect(block.x, block.z, block.w, block.d);
  }

  // Parks, plazas and water polygons
  for (const kind of ['park', 'plaza', 'water'] as const) {
    for (const a of layout.areas ?? []) {
      if (a.kind !== kind) continue;
      ctx.fillStyle = kind === 'park' ? '#173327' : kind === 'water' ? '#132844' : '#222d3c';
      ctx.beginPath();
      a.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.closePath();
      ctx.fill();
      if (kind === 'water') {
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.25)';
        ctx.lineWidth = 1.2 / view.pxPerMeter;
        ctx.stroke();
      }
    }
  }

  // Cased ground streets (dark outline then cool slate fill)
  const roadW = 20;
  for (const [colour, extra] of [['#0d131d', 3], ['#475569', 0]] as const) {
    ctx.fillStyle = colour;
    ctx.strokeStyle = colour;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const ax of layout.avenuesX) ctx.fillRect(ax - (roadW + extra) * 0.5, -h, roadW + extra, h * 2);
    for (const sz of layout.streetsZ) ctx.fillRect(-h, sz - (roadW + extra) * 0.5, h * 2, roadW + extra);
    if (layout.pathRoads?.length) {
      for (const [ax, az, bx, bz, w] of layout.pathRoads) {
        ctx.lineWidth = w + extra;
        ctx.beginPath();
        ctx.moveTo(ax, az);
        ctx.lineTo(bx, bz);
        ctx.stroke();
      }
    }
  }

  if (layout.bridgeRoads?.length) {
    ctx.strokeStyle = '#94a3b8';
    ctx.lineCap = 'butt';
    for (const [ax, az, bx, bz, w] of layout.bridgeRoads) {
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(bx, bz);
      ctx.stroke();
    }
  }
  for (const block of layout.blocks) {
    if (block.kind !== 'bridge') continue;
    ctx.fillStyle = block.z === 60 && p.drawbridgeOpenRatio > 0.15 ? '#f59e0b' : '#94a3b8';
    rect(block.x, block.z, block.w, block.d);
  }

  // Subtle dark building blocks so streets and GPS route stay crisp
  for (const block of layout.blocks) {
    if (block.kind !== 'building') continue;
    ctx.fillStyle = '#242e3d';
    rect(block.x, block.z, block.w, block.d, block.yawRad);
  }

  // Raised overpasses cleanly layered above ground streets
  if (layout.deckRoads?.length) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [colour, extra] of [['#0a1019', 3.4], ['#5b6a80', 0]] as const) {
      ctx.strokeStyle = colour;
      for (const [ax, az, bx, bz, w] of layout.deckRoads) {
        ctx.lineWidth = w + extra;
        ctx.beginPath();
        ctx.moveTo(ax, az);
        ctx.lineTo(bx, bz);
        ctx.stroke();
      }
    }
  }

  const el = layout.elLoopRect;
  if (el) {
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
    ctx.lineWidth = 1.2 / view.pxPerMeter;
    ctx.strokeRect(el.minX, el.minZ, el.maxX - el.minX, el.maxZ - el.minZ);
  }
  ctx.restore();

  // --- Glowing Magenta GPS Street Route Line ---
  const { mission, gpsPath } = p;
  const activeGoal =
    mission.targetPosition && mission.status === 'active'
      ? mission.targetPosition
      : p.roamerChallenge?.status === 'active'
        ? { x: p.roamerChallenge.finishX, z: p.roamerChallenge.finishZ }
        : null;

  if (gpsPath && gpsPath.length >= 2) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let i = 0; i < gpsPath.length; i++) {
      const pt = projectToRadar(view, gpsPath[i].x, gpsPath[i].z);
      ctx.lineTo(pt.x, pt.y);
    }
    if (activeGoal) {
      const goalPt = projectToRadar(view, activeGoal.x, activeGoal.z);
      ctx.lineTo(goalPt.x, goalPt.y);
    }
    // Outer soft magenta glow
    ctx.strokeStyle = 'rgba(217, 70, 239, 0.38)';
    ctx.lineWidth = 6.5;
    ctx.stroke();
    // Bright neon magenta core
    ctx.strokeStyle = '#e845ff';
    ctx.lineWidth = 2.8;
    ctx.stroke();
    ctx.restore();
  } else if (activeGoal) {
    const raw = projectToRadar(view, activeGoal.x, activeGoal.z);
    const pin = pinToRim(view, raw, 9);
    ctx.save();
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = 'rgba(232, 69, 255, 0.8)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(pin.x, pin.y);
    ctx.stroke();
    ctx.restore();
  }

  // --- Styled Circular Ringed Map Markers ---
  const flash = Math.floor(now / 180) % 2 === 0;
  for (const marker of p.aiMarkers) {
    const m = projectToRadar(view, marker.x, marker.z);
    if (!isInsideRadar(view, m, -4)) continue;
    if (marker.kind === 'traffic') {
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(m.x - 1.4, m.y - 1.4, 2.8, 2.8);
    } else if (marker.kind === 'train') {
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(m.x - 3, m.y - 2, 6, 4);
    } else if (marker.kind === 'police') {
      ringedMarker(
        ctx,
        m.x,
        m.y,
        marker.chasing ? 3.8 : 2.9,
        marker.chasing ? (flash ? '#ef4444' : '#38bdf8') : '#3b82f6',
        '#e0f2fe',
      );
    } else if (marker.kind === 'rival') {
      ringedMarker(ctx, m.x, m.y, 3.6, '#22d3ee', '#ecfeff');
    } else if (marker.kind === 'roamer') {
      ringedMarker(ctx, m.x, m.y, 3.8, '#fb923c', '#ffedd5');
    } else if (marker.kind === 'tail') {
      ringedMarker(ctx, m.x, m.y, 4.1, '#e879f9', '#fae8ff');
    }
  }

  for (const peer of p.remotePeers) {
    const m = projectToRadar(view, peer.x, peer.z);
    if (isInsideRadar(view, m, -4)) {
      ringedMarker(ctx, m.x, m.y, 3.6, '#a855f7', '#f3e8ff');
    }
  }

  // Roamer challenge finish ring
  if (p.roamerChallenge?.status === 'active') {
    const raw = projectToRadar(view, p.roamerChallenge.finishX, p.roamerChallenge.finishZ);
    const pin = pinToRim(view, raw, 9);
    ringedMarker(ctx, pin.x, pin.y, 4.2, '#fb923c', '#fef3c7');
  }

  // Active Mission target pin / pulsing ring
  if (mission.targetPosition && mission.status === 'active') {
    const raw = projectToRadar(view, mission.targetPosition.x, mission.targetPosition.z);
    const pin = pinToRim(view, raw, 9);

    if (pin.pinned) {
      ctx.save();
      ctx.translate(pin.x, pin.y);
      ctx.rotate(pin.angleRad);
      ctx.fillStyle = '#e879f9';
      ctx.strokeStyle = '#090f19';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(6.5, 0);
      ctx.lineTo(-3.5, -5);
      ctx.lineTo(-3.5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else {
      const pulse = 5.5 + Math.sin(now * 0.008) * 1.8;
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, pulse, 0, Math.PI * 2);
      ctx.stroke();
      ringedMarker(ctx, pin.x, pin.y, 3.8, '#22c55e', '#facc15');
    }
  }

  // Player chevron: bright lime green, fixed in centre pointing up.
  ctx.save();
  ctx.fillStyle = '#22c55e';
  ctx.strokeStyle = '#052e16';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 8);
  ctx.lineTo(cx + 5.5, cy + 5.5);
  ctx.lineTo(cx, cy + 2.4);
  ctx.lineTo(cx - 5.5, cy + 5.5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Crisp inner highlight facet
  ctx.fillStyle = '#86efac';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 6.2);
  ctx.lineTo(cx, cy + 1.8);
  ctx.lineTo(cx - 3.6, cy + 3.8);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.restore(); // drop clip

  // --- Clean Thin Glowing Cyan & Blue Rim (no gray riveted bezel, no compass ticks/letters) ---
  const rimGrad = ctx.createLinearGradient(0, 0, SIZE_PX, SIZE_PX);
  rimGrad.addColorStop(0, '#38bdf8');
  rimGrad.addColorStop(0.5, '#0ea5e9');
  rimGrad.addColorStop(1, '#2563eb');

  ctx.save();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // --- Yellow Arrow/Triangle North Marker riding the rim (no 'N' letter or compass) ---
  const n = northOnRim(view, 5.5);
  const northAngle = Math.atan2(n.y - cy, n.x - cx);
  ctx.save();
  ctx.translate(n.x, n.y);
  ctx.rotate(northAngle);
  ctx.fillStyle = '#facc15';
  ctx.strokeStyle = '#090f19';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(6.2, 0);
  ctx.lineTo(-4.2, -4.6);
  ctx.lineTo(-4.2, 4.6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function ringedMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  ringColor: string,
  coreColor: string,
): void {
  ctx.save();
  ctx.fillStyle = '#090f19';
  dot(ctx, x, y, r + 1.3);
  ctx.fillStyle = ringColor;
  dot(ctx, x, y, r);
  ctx.fillStyle = coreColor;
  dot(ctx, x, y, r * 0.45);
  ctx.restore();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}
