import { useEffect, useRef, type RefObject } from 'react';
import { CityMapLayout } from '@metro/sim/game/cityBake';
import { MissionHudState } from '@metro/sim/game/missions';
import type { RoutePoint } from '@metro/sim/game/roadRoute';
import { MESSAGE_TIMES } from '../game/content/messageTimes';
import { MinimapAgentMarker, MinimapPeerPose } from '../game/telemetry';
import { HUD_COLORS } from '../ui/hud/hudPainter';
import { drawPitMark } from '../ui/minimap/pitMark';
import { drawRacerMark } from '../ui/minimap/racerMark';
import { drawRadioMark, radioMarkStrength, type RadioMark } from '../ui/minimap/radioMark';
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
  /** Drawn this wide, CSS pixels. */
  sizePx: number;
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
  /** Places the police radio has named; those that are over are taken out. */
  radioMarks: RefObject<RadioMark[]>;
  /** Where a race met on the road ends. */
  streetFinish?: { x: number; z: number } | null;
}

/** The map is drawn in this many units across, whatever its size on screen. */
const SIZE_PX = 180;
const CENTER = SIZE_PX / 2;
const RADIUS = SIZE_PX / 2 - 7;
/** The see-through ground and what lies on it. */
const MAP = { ground: 'rgba(11, 14, 17, 0.55)', park: 'rgba(120, 150, 120, 0.22)', water: 'rgba(120, 150, 180, 0.3)', road: '#C9CED2', bridge: '#E4E7E9' } as const;
/** How fast the drawn pose catches up with telemetry (per second). */
const FOLLOW_RATE = 12;

/** See-through heading-up map: light grey roads on dark glass, an amber route and checkpoint, the player always in the middle. */
export function Minimap2D(props: Minimap2DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const { layout, sizePx } = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !layout) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pixels = Math.round(sizePx * (window.devicePixelRatio || 1));
    canvas.width = pixels;
    canvas.height = pixels;
    const zoom = pixels / SIZE_PX;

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
      }, now, zoom);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [layout, sizePx]);

  return <canvas ref={canvasRef} style={{ width: sizePx, height: sizePx }} className="block rounded-full" role="img" aria-label="Minimap" />;
}

function drawRadar(
  ctx: CanvasRenderingContext2D,
  layout: CityMapLayout,
  p: Minimap2DProps,
  view: RadarView,
  now: number,
  zoom: number,
): void {
  const { cx, cy, radiusPx } = view;
  ctx.setTransform(zoom, 0, 0, zoom, 0, 0);
  ctx.clearRect(0, 0, SIZE_PX, SIZE_PX);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
  ctx.clip();

  ctx.fillStyle = MAP.ground;
  ctx.fillRect(0, 0, SIZE_PX, SIZE_PX);

  // --- Map layers, drawn in world metres under the radar transform ---
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-view.headingRad);
  ctx.scale(view.pxPerMeter, view.pxPerMeter);
  ctx.translate(-view.centerX, -view.centerZ);
  const h = layout.halfExtent;
  const minWorld = 1.5 / view.pxPerMeter;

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
    if (block.kind !== 'park' && block.kind !== 'water') continue;
    ctx.fillStyle = MAP[block.kind];
    rect(block.x, block.z, block.w, block.d);
  }

  for (const kind of ['park', 'water'] as const) {
    for (const a of layout.areas ?? []) {
      if (a.kind !== kind) continue;
      ctx.fillStyle = MAP[kind];
      ctx.beginPath();
      a.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.closePath();
      ctx.fill();
    }
  }

  const roadW = 20;
  for (const [colour, extra] of [[HUD_COLORS.dark, 5], [MAP.road, 0]] as const) {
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
    ctx.strokeStyle = MAP.bridge;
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
    ctx.fillStyle = block.z === 60 && p.drawbridgeOpenRatio > 0.15 ? HUD_COLORS.redline : MAP.bridge;
    rect(block.x, block.z, block.w, block.d);
  }

  // Raised overpasses cleanly layered above ground streets
  if (layout.deckRoads?.length) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [colour, extra] of [[HUD_COLORS.dark, 7], [MAP.bridge, 0]] as const) {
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

  // The route: amber with a dark edge.
  const { mission, gpsPath } = p;
  const activeGoal =
    mission.targetPosition && mission.status === 'active'
      ? mission.targetPosition
      : (p.streetFinish ?? null);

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
    ctx.strokeStyle = HUD_COLORS.dark;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = HUD_COLORS.accent;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  } else if (activeGoal) {
    const raw = projectToRadar(view, activeGoal.x, activeGoal.z);
    const pin = pinToRim(view, raw, 9);
    ctx.save();
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = HUD_COLORS.accent;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(pin.x, pin.y);
    ctx.stroke();
    ctx.restore();
  }

  // Other cars are blue; the ones that matter are bigger, and a cop on the chase blinks. Those the player races come last, on top.
  const flash = Math.floor(now / 180) % 2 === 0;
  for (const marker of p.aiMarkers) {
    const m = projectToRadar(view, marker.x, marker.z);
    if (marker.racing || !isInsideRadar(view, m, -4)) continue;
    if (marker.kind === 'traffic') {
      ctx.fillStyle = HUD_COLORS.dark;
      dot(ctx, m.x, m.y, 2.5);
      ctx.fillStyle = HUD_COLORS.others;
      dot(ctx, m.x, m.y, 1.6);
    } else if (marker.kind === 'train') {
      ctx.fillStyle = HUD_COLORS.text;
      ctx.fillRect(m.x - 3, m.y - 2, 6, 4);
    } else if (marker.kind === 'police') {
      ringedMarker(
        ctx,
        m.x,
        m.y,
        marker.chasing ? 5 : 3.4,
        marker.chasing && flash ? HUD_COLORS.redline : HUD_COLORS.others,
        HUD_COLORS.text,
      );
    } else if (marker.kind === 'helicopter') {
      // The cross of its blades, over a cop's dot.
      ctx.strokeStyle = HUD_COLORS.text;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const s of [-1, 1]) {
        ctx.moveTo(m.x - 7, m.y - 7 * s);
        ctx.lineTo(m.x + 7, m.y + 7 * s);
      }
      ctx.stroke();
      ringedMarker(ctx, m.x, m.y, 3.4, flash ? HUD_COLORS.redline : HUD_COLORS.others, HUD_COLORS.text);
    } else if (marker.kind === 'rival') {
      ringedMarker(ctx, m.x, m.y, 4.4, HUD_COLORS.others, HUD_COLORS.others);
    } else if (marker.kind === 'roamer') {
      ringedMarker(ctx, m.x, m.y, 4.4, HUD_COLORS.others, marker.racesOthers ? HUD_COLORS.racing : HUD_COLORS.others);
    } else if (marker.kind === 'tail') {
      ringedMarker(ctx, m.x, m.y, 5, HUD_COLORS.accent, HUD_COLORS.dark);
    }
  }

  for (const peer of p.remotePeers) {
    const m = projectToRadar(view, peer.x, peer.z);
    if (!peer.racing && isInsideRadar(view, m, -4)) {
      ringedMarker(ctx, m.x, m.y, 4.4, HUD_COLORS.others, HUD_COLORS.others);
    }
  }

  for (const car of [...p.aiMarkers, ...p.remotePeers]) {
    if (!car.racing) continue;
    const m = projectToRadar(view, car.x, car.z);
    if (isInsideRadar(view, m, -4)) drawRacerMark(ctx, m.x, m.y, 6);
  }

  // What the police radio has just named; out of range, on the rim the way it lies.
  const { radioMarks } = p;
  radioMarks.current = radioMarks.current.filter((m) => radioMarkStrength(m.sinceMs, now, MESSAGE_TIMES.radioMarkSec) > 0);
  for (const m of radioMarks.current) {
    const pin = pinToRim(view, projectToRadar(view, m.x, m.z), 11);
    drawRadioMark(ctx, pin.x, pin.y, 7, m.block, radioMarkStrength(m.sinceMs, now, MESSAGE_TIMES.radioMarkSec));
  }

  // The finish of a race met on the road
  if (p.streetFinish) {
    const raw = projectToRadar(view, p.streetFinish.x, p.streetFinish.z);
    const pin = pinToRim(view, raw, 9);
    ringedMarker(ctx, pin.x, pin.y, 6, HUD_COLORS.accent, HUD_COLORS.accent);
  }

  // The other checkpoints left, where any order goes.
  for (const stop of mission.status === 'active' ? mission.otherTargets : []) {
    const pin = pinToRim(view, projectToRadar(view, stop.x, stop.z), 9);
    ringedMarker(ctx, pin.x, pin.y, 4.2, HUD_COLORS.accent, HUD_COLORS.dark);
  }

  // Gates that repair the car.
  for (const pit of mission.pits) {
    const m = projectToRadar(view, pit.x, pit.z);
    if (isInsideRadar(view, m, -4)) drawPitMark(ctx, m.x, m.y, 5);
  }

  // The next checkpoint, or on the rim the way to it.
  if (mission.targetPosition && mission.status === 'active') {
    const raw = projectToRadar(view, mission.targetPosition.x, mission.targetPosition.z);
    const pin = pinToRim(view, raw, 9);

    if (pin.pinned) {
      ctx.save();
      ctx.translate(pin.x, pin.y);
      ctx.rotate(pin.angleRad);
      ctx.fillStyle = HUD_COLORS.accent;
      ctx.strokeStyle = HUD_COLORS.dark;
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
      ringedMarker(ctx, pin.x, pin.y, 6, HUD_COLORS.accent, HUD_COLORS.accent);
    }
  }

  // The player, in the middle and pointing up.
  ctx.fillStyle = HUD_COLORS.player;
  ctx.strokeStyle = HUD_COLORS.text;
  ctx.lineWidth = 1.8;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 10);
  ctx.lineTo(cx + 7, cy + 7);
  ctx.lineTo(cx, cy + 3);
  ctx.lineTo(cx - 7, cy + 7);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.restore(); // drop clip

  ctx.strokeStyle = HUD_COLORS.dark;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = HUD_COLORS.text;
  ctx.lineWidth = 2;
  ctx.stroke();

  // North, riding the rim.
  const n = northOnRim(view, 1);
  ctx.save();
  ctx.translate(n.x, n.y);
  ctx.rotate(Math.atan2(n.y - cy, n.x - cx));
  ctx.fillStyle = HUD_COLORS.text;
  ctx.strokeStyle = HUD_COLORS.dark;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(6, 0);
  ctx.lineTo(-4, -5);
  ctx.lineTo(-4, 5);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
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
  ctx.fillStyle = HUD_COLORS.dark;
  dot(ctx, x, y, r + 1.6);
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
