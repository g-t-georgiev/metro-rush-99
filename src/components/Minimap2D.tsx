import { useEffect, useRef } from 'react';
import { CityMapLayout } from '@metro/sim/game/cityBake';
import { MissionHudState } from '@metro/sim/game/missions';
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

interface Minimap2DProps {
  layout: CityMapLayout | null;
  playerX: number;
  playerZ: number;
  playerHeadingRad: number;
  speedKmh: number;
  drawbridgeOpenRatio: number;
  mission: MissionHudState;
  remotePeers: MinimapPeerPose[];
  aiMarkers: MinimapAgentMarker[];
}

const SIZE_PX = 176;
const CENTER = SIZE_PX / 2;
const RADIUS = SIZE_PX / 2 - 2;
/** How fast the drawn pose catches up with telemetry (per second). */
const FOLLOW_RATE = 12;

/**
 * Heading-up circular radar: the player arrow stays in the centre pointing
 * up and the city turns and scrolls around it. Telemetry arrives at 15 Hz;
 * the canvas redraws every animation frame and eases toward the latest pose
 * so the rotation stays smooth.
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
    <div className="relative rounded-full bg-slate-950/85 backdrop-blur-sm border-2 border-white/20 p-1 shadow-lg shadow-black/40">
      <canvas
        ref={canvasRef}
        width={SIZE_PX}
        height={SIZE_PX}
        className="w-[128px] h-[128px] sm:w-[164px] sm:h-[164px] block rounded-full"
        aria-label="Minimap"
      />
      {mission.targetPosition && mission.status === 'active' && (
        <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 bg-slate-950/90 border border-white/15 px-1.5 text-[10px] font-mono-tabular font-semibold text-amber-400 pointer-events-none">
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

  // Beyond the city walls.
  ctx.fillStyle = '#0b0e13';
  ctx.fillRect(0, 0, SIZE_PX, SIZE_PX);

  // --- Map layers, drawn in world metres under the radar transform ---
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-view.headingRad);
  ctx.scale(view.pxPerMeter, view.pxPerMeter);
  ctx.translate(-view.centerX, -view.centerZ);
  const h = layout.halfExtent;
  const minWorld = 1.5 / view.pxPerMeter; // keep tiny footprints visible

  ctx.fillStyle = '#181c23';
  ctx.fillRect(-h, -h, h * 2, h * 2);

  const rect = (x: number, z: number, w: number, d: number, yawRad = 0) => {
    if (!yawRad) {
      ctx.fillRect(x - w * 0.5, z - d * 0.5, Math.max(minWorld, w), Math.max(minWorld, d));
      return;
    }
    // Turned as its mesh is: a yaw turns local x toward -z, the canvas's rotate the other way.
    ctx.save();
    ctx.translate(x, z);
    ctx.rotate(-yawRad);
    ctx.fillRect(-w * 0.5, -d * 0.5, Math.max(minWorld, w), Math.max(minWorld, d));
    ctx.restore();
  };

  for (const block of layout.blocks) {
    if (block.kind === 'building' || block.kind === 'bridge') continue;
    ctx.fillStyle = block.color;
    rect(block.x, block.z, block.w, block.d);
  }

  // Parks, plazas and water of any shape (water last: a lake in a park).
  for (const kind of ['park', 'plaza', 'water'] as const) {
    for (const a of layout.areas ?? []) {
      if (a.kind !== kind) continue;
      ctx.fillStyle = a.color;
      ctx.beginPath();
      a.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.closePath();
      ctx.fill();
    }
  }

  ctx.fillStyle = '#333944';
  const roadW = 20;
  for (const ax of layout.avenuesX) ctx.fillRect(ax - roadW * 0.5, -h, roadW, h * 2);
  for (const sz of layout.streetsZ) ctx.fillRect(-h, sz - roadW * 0.5, h * 2, roadW);
  if (layout.pathRoads?.length) {
    ctx.strokeStyle = '#333944';
    ctx.lineCap = 'round';
    for (const [ax, az, bx, bz, w] of layout.pathRoads) {
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(bx, bz);
      ctx.stroke();
    }
  }

  if (layout.bridgeRoads?.length) {
    ctx.strokeStyle = '#cbd5e1';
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
    ctx.fillStyle = block.z === 60 && p.drawbridgeOpenRatio > 0.15 ? '#f59e0b' : '#cbd5e1';
    rect(block.x, block.z, block.w, block.d);
  }

  for (const block of layout.blocks) {
    if (block.kind !== 'building') continue;
    ctx.fillStyle = block.color;
    rect(block.x, block.z, block.w, block.d, block.yawRad);
  }

  // Raised roads over everything under them, with a darker edge for the barriers.
  if (layout.deckRoads?.length) {
    ctx.lineCap = 'round';
    for (const [colour, extra] of [['#1f2937', 3], ['#4b5563', 0]] as const) {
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
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.7)';
    ctx.lineWidth = 1.2 / view.pxPerMeter;
    ctx.strokeRect(el.minX, el.minZ, el.maxX - el.minX, el.maxZ - el.minZ);
  }
  ctx.restore();

  // --- Markers, in screen pixels so they keep their size at any zoom ---
  const flash = Math.floor(now / 180) % 2 === 0;
  for (const marker of p.aiMarkers) {
    const m = projectToRadar(view, marker.x, marker.z);
    if (!isInsideRadar(view, m, -4)) continue;
    if (marker.kind === 'traffic') {
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(m.x - 1.5, m.y - 1.5, 3, 3);
    } else if (marker.kind === 'train') {
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(m.x - 3, m.y - 2, 6, 4);
    } else if (marker.kind === 'police') {
      ctx.fillStyle = marker.chasing ? (flash ? '#ef4444' : '#3b82f6') : '#60a5fa';
      dot(ctx, m.x, m.y, marker.chasing ? 3.2 : 2.3);
    } else if (marker.kind === 'rival') {
      ctx.fillStyle = '#22d3ee';
      dot(ctx, m.x, m.y, 3);
    } else if (marker.kind === 'tail') {
      ctx.fillStyle = '#f472b6';
      dot(ctx, m.x, m.y, 3.6);
    }
  }

  ctx.fillStyle = '#a855f7';
  for (const peer of p.remotePeers) {
    const m = projectToRadar(view, peer.x, peer.z);
    if (isInsideRadar(view, m, -4)) dot(ctx, m.x, m.y, 3);
  }

  // Mission target: a pulsing ring on the map, or an arrow on the rim when it's off the edge.
  const { mission } = p;
  if (mission.targetPosition && mission.status === 'active') {
    const raw = projectToRadar(view, mission.targetPosition.x, mission.targetPosition.z);
    const pin = pinToRim(view, raw, 9);

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.6)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(pin.x, pin.y);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#fbbf24';
    if (pin.pinned) {
      ctx.save();
      ctx.translate(pin.x, pin.y);
      ctx.rotate(pin.angleRad);
      ctx.strokeStyle = '#0b0e13';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(7, 0);
      ctx.lineTo(-4, -5.5);
      ctx.lineTo(-4, 5.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else {
      const pulse = 5 + Math.sin(now * 0.008) * 1.8;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pin.x, pin.y, pulse, 0, Math.PI * 2);
      ctx.stroke();
      dot(ctx, pin.x, pin.y, 2.5);
    }
  }

  // Player: fixed in the centre, always pointing up.
  ctx.fillStyle = '#ef4444';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 7);
  ctx.lineTo(cx + 5, cy + 5);
  ctx.lineTo(cx, cy + 2.5);
  ctx.lineTo(cx - 5, cy + 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore(); // drop the clip

  // Rim and the north badge riding it.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx - 0.5, 0, Math.PI * 2);
  ctx.stroke();

  const n = northOnRim(view, 9);
  ctx.fillStyle = '#0b0e13';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  dot(ctx, n.x, n.y, 7.5);
  ctx.stroke();
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 10px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', n.x, n.y + 0.5);
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}
