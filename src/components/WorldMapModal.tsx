import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Crosshair,
  MapPin,
  Minus,
  Navigation,
  Plus,
  X,
} from 'lucide-react';
import { clamp } from '@metro/sim/engine/math';
import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { useGameEvent, useGameWorld } from '../hooks';
import { useTelemetry } from '../ui/useTelemetry';
import { getStage, rectOnStage, toStage, useStage } from '../ui/stage';

interface WorldMapModalProps {
  open: boolean;
  onClose: () => void;
}

interface SnapTarget {
  x: number;
  z: number;
  yawRad: number;
  snappedToRoad: boolean;
  label: string;
}

/** The map is laid out in units of 1/560 of its side, whatever size it is shown at. */
const CANVAS_PX = 560;
const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const ZOOM_STEP = 1.28;
const PAN_BUTTON_FRACTION = 0.22;
/** A stage lower than this is a phone's: the map takes its whole height, with the buttons beside it. */
const PHONE_STAGE_PX = 520;

function nearestPointOnSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { x: number; z: number; distSq: number; dx: number; dz: number } {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-4) {
    const dx = px - ax;
    const dz = pz - az;
    return { x: ax, z: az, distSq: dx * dx + dz * dz, dx: 0, dz: -1 };
  }
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1);
  const cx = ax + vx * t;
  const cz = az + vz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return { x: cx, z: cz, distSq: dx * dx + dz * dz, dx: vx, dz: vz };
}

function snapWorldCoordinate(
  wx: number,
  wz: number,
  layout: CityMapLayout,
  fallbackYaw: number,
): SnapTarget {
  const h = layout.halfExtent - 16;
  const cx = clamp(wx, -h, h);
  const cz = clamp(wz, -h, h);

  let bestDistSq = 52 * 52;
  let bestX = cx;
  let bestZ = cz;
  let bestYaw = fallbackYaw;
  let snapped = false;

  for (const ax of layout.avenuesX) {
    const d = Math.abs(cx - ax);
    if (d * d < bestDistSq) {
      bestDistSq = d * d;
      bestX = ax;
      bestZ = cz;
      bestYaw = 0;
      snapped = true;
    }
  }
  for (const sz of layout.streetsZ) {
    const d = Math.abs(cz - sz);
    if (d * d < bestDistSq) {
      bestDistSq = d * d;
      bestX = cx;
      bestZ = sz;
      bestYaw = Math.PI * 0.5;
      snapped = true;
    }
  }
  if (layout.pathRoads) {
    for (const [ax, az, bx, bz] of layout.pathRoads) {
      const hit = nearestPointOnSegment(cx, cz, ax, az, bx, bz);
      if (hit.distSq < bestDistSq) {
        bestDistSq = hit.distSq;
        bestX = hit.x;
        bestZ = hit.z;
        bestYaw = Math.atan2(-hit.dx, -hit.dz);
        snapped = true;
      }
    }
  }
  if (layout.deckRoads) {
    for (const [ax, az, bx, bz] of layout.deckRoads) {
      const hit = nearestPointOnSegment(cx, cz, ax, az, bx, bz);
      if (hit.distSq < bestDistSq) {
        bestDistSq = hit.distSq;
        bestX = hit.x;
        bestZ = hit.z;
        bestYaw = Math.atan2(-hit.dx, -hit.dz);
        snapped = true;
      }
    }
  }

  return {
    x: Math.round(bestX),
    z: Math.round(bestZ),
    yawRad: bestYaw,
    snappedToRoad: snapped,
    label: snapped ? 'Roadway Drop' : 'Sector Drop',
  };
}

function clampPan(panX: number, panZ: number, halfExtent: number, zoom: number): { x: number; z: number } {
  if (zoom <= 1.01) return { x: 0, z: 0 };
  const maxPan = halfExtent * (1 - 1 / zoom);
  return {
    x: clamp(panX, -maxPan, maxPan),
    z: clamp(panZ, -maxPan, maxPan),
  };
}

export function WorldMapModal({ open, onClose }: WorldMapModalProps) {
  const world = useGameWorld();
  const mapLayout = useGameEvent('WORLD_READY')?.mapLayout ?? null;
  const network = useGameEvent('NETWORK_STATUS');
  const stage = useStage();
  const phone = stage.height < PHONE_STAGE_PX;
  // Fingers need 44 px to hit a button.
  const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const big = phone || touch;
  const t = useTelemetry((s) => ({
    playerX: s.playerX,
    playerZ: s.playerZ,
    playerHeadingRad: s.playerHeadingRad,
    mission: s.mission,
    gpsPath: s.gpsPath,
    drawbridgeOpenRatio: s.drawbridgeOpenRatio,
    fastTravelActive: s.fastTravelActive,
  }));

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPrefetchRef = useRef<{ x: number; z: number; time: number }>({ x: NaN, z: NaN, time: 0 });
  const dragRef = useRef<{ active: boolean; pointerId: number; lastX: number; lastY: number; moved: boolean }>({
    active: false,
    pointerId: -1,
    lastX: 0,
    lastY: 0,
    moved: false,
  });
  const pinchRef = useRef<{ active: boolean; lastDist: number }>({ active: false, lastDist: 0 });

  const [hoverTarget, setHoverTarget] = useState<SnapTarget | null>(null);
  const [readiness, setReadiness] = useState<{ ready: boolean; progress: number }>({ ready: true, progress: 1 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; z: number }>({ x: 0, z: 0 });
  const [dropMode, setDropMode] = useState(false);
  /** Side of the map on screen, CSS px. */
  const [viewPx, setViewPx] = useState(CANVAS_PX);

  const onlineBusy = Boolean(world?.onlineRace.racing) || network?.authority === 'server';
  const canFastTravel = Boolean(world && !onlineBusy && !t.fastTravelActive);

  // Reset transient modal interaction state whenever opened/closed.
  useEffect(() => {
    if (!open) {
      setDropMode(false);
      setHoverTarget(null);
      dragRef.current.active = false;
      pinchRef.current.active = false;
      if (world && !world.fastTravel.active) world.clearFastTravelPrefetch();
      return;
    }
    setZoom(1);
    setPan({ x: 0, z: 0 });
    setDropMode(false);
  }, [open, world]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || !canvas) return;
    const observer = new ResizeObserver(() => setViewPx(Math.max(1, canvas.clientWidth)));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [open]);

  const halfExtent = mapLayout?.halfExtent ?? 500;
  const basePxPerMeter = (CANVAS_PX - 24) / Math.max(1, halfExtent * 2);
  const pxPerMeter = basePxPerMeter * zoom;

  const zoomBy = useCallback(
    (factor: number) => {
      setZoom((prev) => {
        const next = clamp(prev * factor, MIN_ZOOM, MAX_ZOOM);
        setPan((cur) => clampPan(cur.x, cur.z, halfExtent, next));
        return next;
      });
    },
    [halfExtent],
  );

  const panByMeters = useCallback(
    (dx: number, dz: number) => {
      setPan((cur) => clampPan(cur.x + dx, cur.z + dz, halfExtent, zoom));
    },
    [halfExtent, zoom],
  );

  // Cleanly attach/detach wheel & keyboard listeners strictly while modal is open.
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.18 : 1 / 1.18);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchRef.current = { active: true, lastDist: Math.hypot(dx, dy) };
        dragRef.current.active = false;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchRef.current.active) {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        if (pinchRef.current.lastDist > 8 && dist > 8) {
          zoomBy(dist / pinchRef.current.lastDist);
        }
        pinchRef.current.lastDist = dist;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinchRef.current.active = false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomBy(ZOOM_STEP);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomBy(1 / ZOOM_STEP);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        panByMeters(0, -(halfExtent / zoom) * PAN_BUTTON_FRACTION);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        panByMeters(0, (halfExtent / zoom) * PAN_BUTTON_FRACTION);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        panByMeters(-(halfExtent / zoom) * PAN_BUTTON_FRACTION, 0);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        panByMeters((halfExtent / zoom) * PAN_BUTTON_FRACTION, 0);
      }
    };

    canvas?.addEventListener('wheel', onWheel, { passive: false });
    canvas?.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas?.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas?.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('keydown', onKeyDown);

    return () => {
      canvas?.removeEventListener('wheel', onWheel);
      canvas?.removeEventListener('touchstart', onTouchStart);
      canvas?.removeEventListener('touchmove', onTouchMove);
      canvas?.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, zoomBy, panByMeters, halfExtent, zoom]);

  const quickSpots = useMemo(() => {
    if (!world || !open) return [];
    const seen = new Set<string>();
    const spots: Array<{ id: string; title: string; kind: string; x: number; z: number; yawRad: number }> = [];
    for (const m of world.missions.list()) {
      const key = `${Math.round(m.spawn.x)}:${Math.round(m.spawn.z)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      spots.push({
        id: m.id,
        title: m.title,
        kind: m.kind,
        x: m.spawn.x,
        z: m.spawn.z,
        yawRad: m.spawn.yawRad,
      });
    }
    return spots;
  }, [world, open]);

  const requestPrefetch = (x: number, z: number) => {
    if (!world || !canFastTravel) return;
    const now = performance.now();
    const prev = lastPrefetchRef.current;
    const dist = Number.isFinite(prev.x) ? Math.hypot(x - prev.x, z - prev.z) : Infinity;
    if (dist > 18 || now - prev.time > 110) {
      lastPrefetchRef.current = { x, z, time: now };
      world.prefetchFastTravel(x, z);
    }
    setReadiness(world.getFastTravelReadiness(x, z));
  };

  useEffect(() => {
    if (!open || !world || !hoverTarget) return;
    setReadiness(world.getFastTravelReadiness(hoverTarget.x, hoverTarget.z));
    const timer = window.setInterval(() => {
      setReadiness(world.getFastTravelReadiness(hoverTarget.x, hoverTarget.z));
    }, 120);
    return () => window.clearInterval(timer);
  }, [open, world, hoverTarget]);

  // Draw map matching Minimap2D Simplified Street GPS (Cyan & Blue) aesthetic.
  useEffect(() => {
    if (!open || !mapLayout) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const h = mapLayout.halfExtent;
    const minWorld = 1.1 / pxPerMeter;

    // One canvas pixel per screen pixel, so roads stay sharp at any size.
    const side = Math.round(viewPx * Math.min(2, window.devicePixelRatio || 1));
    if (canvas.width !== side) canvas.width = canvas.height = side;
    const res = side / CANVAS_PX;
    ctx.setTransform(res, 0, 0, res, 0, 0);
    ctx.fillStyle = '#0c131d';
    ctx.fillRect(0, 0, CANVAS_PX, CANVAS_PX);

    ctx.save();
    ctx.translate(CANVAS_PX * 0.5, CANVAS_PX * 0.5);
    ctx.scale(pxPerMeter, pxPerMeter);
    ctx.translate(-pan.x, -pan.z);

    // Dark urban base matching Simplified Street GPS palette
    ctx.fillStyle = '#18202c';
    ctx.fillRect(-h, -h, h * 2, h * 2);

    const drawRect = (x: number, z: number, w: number, d: number, yawRad = 0) => {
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

    for (const b of mapLayout.blocks) {
      if (b.kind === 'building' || b.kind === 'bridge') continue;
      ctx.fillStyle = b.kind === 'park' ? '#173327' : b.kind === 'water' ? '#132844' : '#212b3a';
      drawRect(b.x, b.z, b.w, b.d);
    }

    // Parks, plazas and water polygons with subtle cyan shoreline stroke
    for (const kind of ['park', 'plaza', 'water'] as const) {
      for (const a of mapLayout.areas ?? []) {
        if (a.kind !== kind) continue;
        ctx.fillStyle = kind === 'park' ? '#173327' : kind === 'water' ? '#132844' : '#222d3c';
        ctx.beginPath();
        a.points.forEach(([x, z], i) => (i === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
        ctx.closePath();
        ctx.fill();
        if (kind === 'water') {
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
          ctx.lineWidth = 1.4 / pxPerMeter;
          ctx.stroke();
        }
      }
    }

    // Cased ground streets (dark outline then slate fill)
    const roadW = 20;
    for (const [colour, extra] of [['#0d131d', 3], ['#475569', 0]] as const) {
      ctx.fillStyle = colour;
      ctx.strokeStyle = colour;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const ax of mapLayout.avenuesX) ctx.fillRect(ax - (roadW + extra) * 0.5, -h, roadW + extra, h * 2);
      for (const sz of mapLayout.streetsZ) ctx.fillRect(-h, sz - (roadW + extra) * 0.5, h * 2, roadW + extra);
      if (mapLayout.pathRoads?.length) {
        for (const [ax, az, bx, bz, w] of mapLayout.pathRoads) {
          ctx.lineWidth = w + extra;
          ctx.beginPath();
          ctx.moveTo(ax, az);
          ctx.lineTo(bx, bz);
          ctx.stroke();
        }
      }
    }

    if (mapLayout.bridgeRoads?.length) {
      ctx.strokeStyle = '#94a3b8';
      ctx.lineCap = 'butt';
      for (const [ax, az, bx, bz, w] of mapLayout.bridgeRoads) {
        ctx.lineWidth = w;
        ctx.beginPath();
        ctx.moveTo(ax, az);
        ctx.lineTo(bx, bz);
        ctx.stroke();
      }
    }
    for (const b of mapLayout.blocks) {
      if (b.kind !== 'bridge') continue;
      ctx.fillStyle = b.z === 60 && t.drawbridgeOpenRatio > 0.15 ? '#f59e0b' : '#94a3b8';
      drawRect(b.x, b.z, b.w, b.d);
    }

    // Subtle dark building blocks matching Minimap2D
    for (const b of mapLayout.blocks) {
      if (b.kind !== 'building') continue;
      ctx.fillStyle = '#242e3d';
      drawRect(b.x, b.z, b.w, b.d, b.yawRad);
    }

    // Raised overpasses cleanly layered above ground streets
    if (mapLayout.deckRoads?.length) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const [colour, extra] of [['#0a1019', 3.4], ['#5b6a80', 0]] as const) {
        ctx.strokeStyle = colour;
        for (const [ax, az, bx, bz, w] of mapLayout.deckRoads) {
          ctx.lineWidth = w + extra;
          ctx.beginPath();
          ctx.moveTo(ax, az);
          ctx.lineTo(bx, bz);
          ctx.stroke();
        }
      }
    }

    const el = mapLayout.elLoopRect;
    if (el) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
      ctx.lineWidth = 1.2 / pxPerMeter;
      ctx.strokeRect(el.minX, el.minZ, el.maxX - el.minX, el.maxZ - el.minZ);
    }
    ctx.restore();

    const toPx = (wx: number, wz: number) => ({
      x: CANVAS_PX * 0.5 + (wx - pan.x) * pxPerMeter,
      y: CANVAS_PX * 0.5 + (wz - pan.z) * pxPerMeter,
    });

    // Glowing Magenta GPS Street Route Line (if active)
    if (t.gpsPath && t.gpsPath.length >= 2) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const first = toPx(t.gpsPath[0].x, t.gpsPath[0].z);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < t.gpsPath.length; i++) {
        const pt = toPx(t.gpsPath[i].x, t.gpsPath[i].z);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.strokeStyle = 'rgba(217, 70, 239, 0.35)';
      ctx.lineWidth = 6.5;
      ctx.stroke();
      ctx.strokeStyle = '#e845ff';
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.restore();
    }

    // Ringed mission spawn pins matching Minimap2D
    for (const spot of quickSpots) {
      const p = toPx(spot.x, spot.z);
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e0f2fe';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // Active mission target ring
    if (t.mission.targetPosition && t.mission.status === 'active') {
      const mp = toPx(t.mission.targetPosition.x, t.mission.targetPosition.z);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 6, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Hovered fast-travel target reticle (only shown prominently when Drop Mode is active or hovering Quick Spots)
    if (hoverTarget) {
      const hp = toPx(hoverTarget.x, hoverTarget.z);
      ctx.strokeStyle = dropMode ? '#22d3ee' : 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(hp.x - 14, hp.y);
      ctx.lineTo(hp.x + 14, hp.y);
      ctx.moveTo(hp.x, hp.y - 14);
      ctx.lineTo(hp.x, hp.y + 14);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 8, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Bright lime-green player chevron matching Minimap2D
    const pp = toPx(t.playerX, t.playerZ);
    ctx.save();
    ctx.translate(pp.x, pp.y);
    ctx.rotate(t.playerHeadingRad);
    ctx.fillStyle = '#4ade80';
    ctx.strokeStyle = '#052e16';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6.5, 6.5);
    ctx.lineTo(0, 3.2);
    ctx.lineTo(-6.5, 6.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Subtle yellow North indicator badge matching Minimap2D rim arrow
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.moveTo(CANVAS_PX * 0.5, 6);
    ctx.lineTo(CANVAS_PX * 0.5 - 5, 14);
    ctx.lineTo(CANVAS_PX * 0.5 + 5, 14);
    ctx.closePath();
    ctx.fill();
  }, [open, mapLayout, quickSpots, hoverTarget, dropMode, t, pxPerMeter, pan, viewPx]);

  if (!open) return null;

  const mapPointerToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !mapLayout) return null;
    const rect = rectOnStage(getStage(), canvas.getBoundingClientRect());
    const at = toStage(getStage(), clientX, clientY);
    const nx = (at.x - rect.x) / Math.max(1, rect.w);
    const ny = (at.y - rect.y) / Math.max(1, rect.h);
    const px = nx * CANVAS_PX - CANVAS_PX * 0.5;
    const py = ny * CANVAS_PX - CANVAS_PX * 0.5;
    return snapWorldCoordinate(pan.x + px / pxPerMeter, pan.z + py / pxPerMeter, mapLayout, t.playerHeadingRad);
  };

  const triggerTravel = (x: number, z: number, yawRad: number, label: string) => {
    if (!world || !canFastTravel) return;
    if (world.fastTravelTo(x, z, yawRad, label)) {
      onClose();
    }
  };

  const floatBtn =
    'flex items-center justify-center bg-white/15 hover:bg-white/25 active:bg-white/30 text-white border border-white/25 backdrop-blur-sm transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed';

  const panAmount = (halfExtent / zoom) * PAN_BUTTON_FRACTION;

  const zoomBtn = `flex items-center justify-center ${big ? 'w-11 h-11' : 'p-1.5'} hover:bg-white/20 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer`;

  const dropButton = (
    <button
      type="button"
      disabled={!canFastTravel}
      onClick={() => setDropMode((v) => !v)}
      className={`flex items-center gap-1.5 ${big ? 'h-11 px-2.5 text-sm' : 'px-2.5 py-1.5 text-[11px]'} font-mono-tabular font-semibold border backdrop-blur-sm transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
        dropMode
          ? 'bg-sky-400/35 border-sky-300/80 text-white shadow-[0_0_12px_rgba(56,189,248,0.45)]'
          : 'bg-white/15 hover:bg-white/25 border-white/25 text-white'
      }`}
      title={dropMode ? 'Cancel Drop Mode' : 'Enable Fast-Travel Drop Mode'}
    >
      <Crosshair className="w-3.5 h-3.5" />
      <span>{dropMode ? 'Drop On' : 'Drop'}</span>
    </button>
  );
  const closeButton = (
    <button
      type="button"
      onClick={onClose}
      aria-label="Close"
      className={`flex items-center justify-center gap-1.5 ${phone ? 'w-11 h-11' : big ? 'px-3 h-11 text-sm' : 'px-3 py-1.5 text-xs'} font-medium bg-white/10 hover:bg-white/20 text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer`}
    >
      <X className={phone ? 'w-5 h-5' : 'w-3.5 h-3.5'} />
      {!phone && <span>Close</span>}
    </button>
  );
  const hintLine = (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 font-mono-tabular px-1">
      <span>
        {hoverTarget
          ? `${hoverTarget.label} (${hoverTarget.x}m, ${hoverTarget.z}m)`
          : dropMode
            ? touch
              ? 'Tap a street to drop in'
              : 'Click on any street or district to drop in'
            : touch
              ? 'Drag to move · Pinch to zoom · Drop, then tap a street'
              : 'Drag or use arrows to pan · Scroll / +/- to zoom · Toggle Drop to fast travel'}
      </span>
      {(!phone || !readiness.ready) && (
        <span className={readiness.ready ? 'text-sky-300' : 'text-amber-300'}>
          Road cache {Math.round(readiness.progress * 100)}% {readiness.ready ? '· Ready' : '· Priming'}
        </span>
      )}
    </div>
  );
  const zoomButtons = (
    <div className="flex items-center border border-white/25 bg-white/10 backdrop-blur-sm text-white">
      <button
        type="button"
        disabled={zoom >= MAX_ZOOM - 0.01}
        onClick={() => zoomBy(ZOOM_STEP)}
        className={zoomBtn}
        aria-label="Zoom in"
        title="Zoom in (+)"
      >
        <Plus className="w-4 h-4" />
      </button>
      <span className="px-2 text-xs font-mono-tabular border-x border-white/20 select-none">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        disabled={zoom <= MIN_ZOOM + 0.01}
        onClick={() => zoomBy(1 / ZOOM_STEP)}
        className={zoomBtn}
        aria-label="Zoom out"
        title="Zoom out (-)"
      >
        <Minus className="w-4 h-4" />
      </button>
    </div>
  );
  const panButtons = (
    <div className={`grid grid-cols-3 gap-0.5 ${big ? 'w-[138px]' : 'w-[76px]'}`}>
      <span />
      <button
        type="button"
        disabled={zoom <= MIN_ZOOM + 0.01}
        onClick={() => panByMeters(0, -panAmount)}
        className={`${floatBtn} ${big ? 'h-11' : 'h-6'}`}
        aria-label="Pan north"
        title="Pan North (↑)"
      >
        <ChevronUp className="w-3.5 h-3.5" />
      </button>
      <span />
      <button
        type="button"
        disabled={zoom <= MIN_ZOOM + 0.01}
        onClick={() => panByMeters(-panAmount, 0)}
        className={`${floatBtn} ${big ? 'h-11' : 'h-6'}`}
        aria-label="Pan west"
        title="Pan West (←)"
      >
        <ChevronLeft className="w-3.5 h-3.5" />
      </button>
      <span className="bg-white/10 border border-white/15 backdrop-blur-sm" aria-hidden="true" />
      <button
        type="button"
        disabled={zoom <= MIN_ZOOM + 0.01}
        onClick={() => panByMeters(panAmount, 0)}
        className={`${floatBtn} ${big ? 'h-11' : 'h-6'}`}
        aria-label="Pan east"
        title="Pan East (→)"
      >
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
      <span />
      <button
        type="button"
        disabled={zoom <= MIN_ZOOM + 0.01}
        onClick={() => panByMeters(0, panAmount)}
        className={`${floatBtn} ${big ? 'h-11' : 'h-6'}`}
        aria-label="Pan south"
        title="Pan South (↓)"
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      <span />
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/92 backdrop-blur-md"
      style={phone ? { paddingLeft: stage.safe.left, paddingRight: stage.safe.right, paddingBottom: stage.safe.bottom, paddingTop: stage.safe.top } : { padding: stage.width < 640 ? 8 : 16 }}
      role="dialog"
      aria-modal="true"
      aria-label="World Map and Fast Travel"
    >
      <div className={`bg-[#0c131d] text-slate-100 flex flex-col ${phone ? 'w-full h-full' : 'w-full max-w-5xl max-h-full border border-sky-400/30 shadow-[0_0_40px_rgba(14,165,233,0.18)]'}`}>
        {!phone && <div className="flex items-center justify-between gap-4 px-4 py-2 stage-sm:px-5 stage-sm:py-3 border-b border-sky-400/20 bg-[#0f1927]">
          <div className="flex items-center gap-2.5 min-w-0">
            <Compass className="w-4 h-4 text-sky-400 shrink-0" />
            <h2 className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap">
              City Map &amp; Fast Travel
            </h2>
            {mapLayout?.attribution && (
              <span className="hidden stage-sm:inline text-xs text-slate-400 truncate">
                {mapLayout.attribution}
              </span>
            )}
          </div>
          {closeButton}
        </div>}

        <div className={phone ? 'flex flex-1 min-h-0 gap-2' : 'grid grid-cols-1 stage-wide:grid-cols-[auto_minmax(0,1fr)] stage-md:grid-cols-[auto_minmax(0,1fr)] gap-4 p-3 stage-sm:p-5 overflow-y-auto'}>
          <div className={phone ? 'shrink-0' : 'flex flex-col gap-2.5 min-w-0 stage-wide:w-min stage-md:w-min'}>
            <div
              className={`relative bg-[#0c131d] aspect-square overflow-hidden select-none touch-none ${phone ? '' : 'border border-sky-400/40 shadow-[inset_0_0_24px_rgba(14,165,233,0.12)] w-[min(calc(100cqw-3rem),calc(100cqh-11rem),680px)] stage-wide:max-w-[58cqw] stage-md:max-w-[58cqw] mx-auto'}`}
              style={phone ? { width: Math.min(stage.height - stage.safe.top - stage.safe.bottom, stage.width * 0.62) } : undefined}
            >
              <canvas
                ref={canvasRef}
                onPointerDown={(e) => {
                  if (e.button !== 0 && e.pointerType === 'mouse') return;
                  if (pinchRef.current.active) return;
                  const at = toStage(getStage(), e.clientX, e.clientY);
                  dragRef.current = {
                    active: true,
                    pointerId: e.pointerId,
                    lastX: at.x,
                    lastY: at.y,
                    moved: false,
                  };
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (dragRef.current.active && dragRef.current.pointerId === e.pointerId && !pinchRef.current.active) {
                    const at = toStage(getStage(), e.clientX, e.clientY);
                    const dxPx = at.x - dragRef.current.lastX;
                    const dyPx = at.y - dragRef.current.lastY;
                    if (Math.abs(dxPx) > 2 || Math.abs(dyPx) > 2) {
                      dragRef.current.moved = true;
                    }
                    dragRef.current.lastX = at.x;
                    dragRef.current.lastY = at.y;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const scaleToCanvas = CANVAS_PX / Math.max(1, rect.width);
                    const dxM = -(dxPx * scaleToCanvas) / pxPerMeter;
                    const dzM = -(dyPx * scaleToCanvas) / pxPerMeter;
                    if (zoom > 1.01) {
                      setPan((cur) => clampPan(cur.x + dxM, cur.z + dzM, halfExtent, zoom));
                    }
                    if (!dropMode) return;
                  }
                  if (dropMode) {
                    const snap = mapPointerToWorld(e.clientX, e.clientY);
                    if (!snap) return;
                    setHoverTarget(snap);
                    requestPrefetch(snap.x, snap.z);
                  }
                }}
                onPointerUp={(e) => {
                  const wasClick = dragRef.current.active && !dragRef.current.moved;
                  dragRef.current.active = false;
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                  if (wasClick && dropMode && canFastTravel) {
                    const snap = mapPointerToWorld(e.clientX, e.clientY);
                    if (snap) triggerTravel(snap.x, snap.z, snap.yawRad, snap.label);
                  }
                }}
                onPointerCancel={() => {
                  dragRef.current.active = false;
                }}
                onPointerLeave={() => {
                  if (!dragRef.current.active && dropMode) setHoverTarget(null);
                  if (world && !world.fastTravel.active) world.clearFastTravelPrefetch();
                }}
                className={`w-full h-full block ${
                  dropMode && canFastTravel
                    ? 'cursor-crosshair'
                    : zoom > 1.01
                      ? 'cursor-grab active:cursor-grabbing'
                      : 'cursor-default'
                }`}
              />

              {!phone && (
                <>
                  <div className="absolute top-2.5 left-2.5">{dropButton}</div>
                  <div className="absolute top-2.5 right-2.5">{zoomButtons}</div>
                  <div className="absolute bottom-2.5 right-2.5">{panButtons}</div>
                </>
              )}
            </div>

            {!phone && hintLine}
          </div>

          <div className={`flex flex-col min-w-0 ${phone ? 'flex-1 gap-2 py-2 pr-2' : 'gap-3'}`}>
            {phone && (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  {dropButton}
                  {zoomButtons}
                  <div className="ml-auto">{closeButton}</div>
                </div>
                {hintLine}
              </>
            )}
            {onlineBusy && (
              <div className="border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Fast Travel is disabled during an active online race or server-authority session.
              </div>
            )}

            <div className="text-xs font-medium text-slate-400">
              Quick Drop Destinations
            </div>

            <div className={`flex-1 overflow-y-auto space-y-1.5 pr-1 ${phone ? 'min-h-0' : 'max-h-[380px]'}`}>
              {quickSpots.map((spot) => (
                <button
                  key={spot.id}
                  type="button"
                  disabled={!canFastTravel}
                  onMouseEnter={() => {
                    setHoverTarget({
                      x: spot.x,
                      z: spot.z,
                      yawRad: spot.yawRad,
                      snappedToRoad: true,
                      label: spot.title,
                    });
                    requestPrefetch(spot.x, spot.z);
                  }}
                  onClick={() => triggerTravel(spot.x, spot.z, spot.yawRad, spot.title)}
                  className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left border border-sky-400/20 bg-[#121c2b] hover:bg-[#1a283d] hover:border-sky-400/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white truncate">
                      <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span className="truncate">{spot.title}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400 font-mono-tabular">
                      {spot.kind} · {Math.round(spot.x)}m, {Math.round(spot.z)}m
                    </div>
                  </div>
                  <Navigation className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                </button>
              ))}
            </div>
            {phone && mapLayout?.attribution && <div className="text-[10px] text-slate-400">{mapLayout.attribution}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
