import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  MapPin,
  Minus,
  Navigation,
  Play,
  Plus,
} from 'lucide-react';
import { clamp } from '@metro/sim/engine/math';
import type { CityMapLayout } from '@metro/sim/game/cityBake';
import { useGameEvent, useGameWorld } from '../../hooks';
import { useTelemetry } from '../useTelemetry';
import { HUD_COLORS } from '../hud/hudPainter';
import { drawPitMark } from '../minimap/pitMark';
import { drawRacerMark } from '../minimap/racerMark';
import { getStage, rectOnStage, toStage, useStage } from '../stage';
import { LockNote } from './LockNote';
import { OnlineNote } from './OnlineNote';
import { CANVAS_PX, coordinatesAt, coordinateText, mapPxPerMeter, mapToWorld, worldToMap } from './mapView';
import { isLowScreen, mapPageLayout } from './menuLayout';

interface SnapTarget {
  x: number;
  z: number;
  yawRad: number;
  snappedToRoad: boolean;
  label: string;
}

/** Places written as `x,z x,z`. */
const placesIn = (text: string): Array<{ x: number; z: number }> => (text ? text.split(' ').map((p) => p.split(',').map(Number)).map(([x, z]) => ({ x, z })) : []);

const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const ZOOM_STEP = 1.28;
const PAN_BUTTON_FRACTION = 0.22;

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

/** The menu's map: the whole city with the events beside it, and fast travel to any street. */
export function MapPage({ onDrive }: { onDrive: () => void }) {
  const world = useGameWorld();
  const mapLayout = useGameEvent('WORLD_READY')?.mapLayout ?? null;
  const network = useGameEvent('NETWORK_STATUS');
  const stage = useStage();
  const phone = isLowScreen(stage);
  const page = mapPageLayout(stage);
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
    menuLock: s.menuLock,
    // As text, so that the page is drawn again only when one of them has moved.
    racers: [...s.aiMarkers, ...s.remotePeers].flatMap((c) => (c.racing ? [`${c.x.toFixed(1)},${c.z.toFixed(1)}`] : [])).join(' '),
    raceFinish: s.streetFinish ? `${s.streetFinish.x},${s.streetFinish.z}` : '',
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
  const coordinatesRef = useRef<HTMLDivElement | null>(null);
  /** The mouse over the map, as shares of its side; null when it is elsewhere, and for fingers. */
  const cursorRef = useRef<{ x: number; y: number } | null>(null);
  const pinchRef = useRef<{ active: boolean; lastDist: number }>({ active: false, lastDist: 0 });

  const [hoverTarget, setHoverTarget] = useState<SnapTarget | null>(null);
  const [readiness, setReadiness] = useState<{ ready: boolean; progress: number }>({ ready: true, progress: 1 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; z: number }>({ x: 0, z: 0 });
  const [dropMode, setDropMode] = useState(false);
  /** Side of the map on screen, CSS px. */
  const [viewPx, setViewPx] = useState(CANVAS_PX);

  const serverRuns = network?.authority === 'server';
  const canFastTravel = Boolean(world && !serverRuns && !t.menuLock && !t.fastTravelActive);

  useEffect(
    () => () => {
      if (world && !world.fastTravel.active) world.clearFastTravelPrefetch();
    },
    [world],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => setViewPx(Math.max(1, canvas.clientWidth)));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  const halfExtent = mapLayout?.halfExtent ?? 500;
  const view = useMemo(() => ({ panX: pan.x, panZ: pan.z, zoom, halfExtent }), [pan, zoom, halfExtent]);
  const pxPerMeter = mapPxPerMeter(view);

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

  useEffect(() => {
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
  }, [zoomBy, panByMeters, halfExtent, zoom]);

  const events = useMemo(() => (world ? world.missions.list().map((m) => ({ id: m.id, title: m.title, kind: m.kind, ...m.spawn })) : []), [world]);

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
    if (!world || !hoverTarget) return;
    setReadiness(world.getFastTravelReadiness(hoverTarget.x, hoverTarget.z));
    const timer = window.setInterval(() => {
      setReadiness(world.getFastTravelReadiness(hoverTarget.x, hoverTarget.z));
    }, 120);
    return () => window.clearInterval(timer);
  }, [world, hoverTarget]);

  // Draw map matching Minimap2D Simplified Street GPS (Cyan & Blue) aesthetic.
  useEffect(() => {
    if (!mapLayout) return;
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

    const toPx = (wx: number, wz: number) => worldToMap(view, wx, wz);

    // The route, amber as on the small map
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
      ctx.strokeStyle = 'rgba(255, 192, 46, 0.35)';
      ctx.lineWidth = 6.5;
      ctx.stroke();
      ctx.strokeStyle = HUD_COLORS.accent;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.restore();
    }

    // Ringed mission spawn pins matching Minimap2D
    for (const spot of events) {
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

    // Where to drive to: the next checkpoint, or the finish of a street race
    const goal = t.mission.targetPosition && t.mission.status === 'active' ? t.mission.targetPosition : placesIn(t.raceFinish)[0];
    if (goal) {
      const mp = toPx(goal.x, goal.z);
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

    // The other checkpoints left, where any order goes
    for (const stop of t.mission.status === 'active' ? t.mission.otherTargets : []) {
      const p = toPx(stop.x, stop.z);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Gates that repair the car
    for (const pit of t.mission.pits) {
      const p = toPx(pit.x, pit.z);
      drawPitMark(ctx, p.x, p.y, 6);
    }

    // The cars the player races
    for (const car of placesIn(t.racers)) {
      const p = toPx(car.x, car.z);
      drawRacerMark(ctx, p.x, p.y, 7);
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
  }, [mapLayout, events, hoverTarget, dropMode, t, pxPerMeter, pan, view, viewPx]);

  /** Where on the map a pointer is, as shares of its side. */
  const pointerOnMap = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = rectOnStage(getStage(), canvas.getBoundingClientRect());
    const at = toStage(getStage(), clientX, clientY);
    return { x: (at.x - rect.x) / Math.max(1, rect.w), y: (at.y - rect.y) / Math.max(1, rect.h) };
  };

  const mapPointerToWorld = (clientX: number, clientY: number) => {
    const at = pointerOnMap(clientX, clientY);
    if (!at || !mapLayout) return null;
    const place = mapToWorld(view, at.x, at.y);
    return snapWorldCoordinate(place.x, place.z, mapLayout, t.playerHeadingRad);
  };

  // Written straight into its element: a move of the cursor renders and draws nothing.
  const showCoordinates = (at: { x: number; y: number } | null) => {
    const el = coordinatesRef.current;
    if (!el) return;
    const text = at && coordinatesAt(view, at.x, at.y);
    el.textContent = text;
    el.hidden = !text;
  };

  // The city can move under a cursor that stands still: by the wheel, the keys or the buttons.
  useEffect(() => {
    if (cursorRef.current) showCoordinates(cursorRef.current);
  }, [view]);

  const triggerTravel = (x: number, z: number, yawRad: number, label: string) => {
    if (!world || !canFastTravel) return;
    if (world.fastTravelTo(x, z, yawRad, label)) {
      onDrive();
    }
  };

  const start = (id: string) => {
    world?.startMission(id);
    onDrive();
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
  const hintLine = (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 px-1">
      <span>
        {hoverTarget
          ? `${hoverTarget.label} (${coordinateText(hoverTarget.x, hoverTarget.z)})`
          : dropMode
            ? touch
              ? 'Tap a street to drop in'
              : 'Click on any street or district to drop in'
            : touch
              ? 'Drag to move, pinch to zoom. Press Drop and tap a street to go there.'
              : 'Drag to move, scroll to zoom. Press Drop and click a street to go there.'}
      </span>
      {!readiness.ready && <span className="text-amber-300">Loading the streets there, {Math.round(readiness.progress * 100)}%</span>}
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
    <div className={`flex h-full gap-3 ${page.beside ? '' : 'flex-col'}`} style={{ padding: page.pad }}>
      <div className="relative shrink-0 touch-none select-none self-center overflow-hidden bg-[#0c131d]" style={{ width: page.mapPx, height: page.mapPx }}>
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
            if (e.pointerType !== 'touch') {
              cursorRef.current = pointerOnMap(e.clientX, e.clientY);
              showCoordinates(cursorRef.current);
            }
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
            // A finger has no cursor: the point it tapped stays shown.
            if (wasClick && e.pointerType === 'touch') showCoordinates(pointerOnMap(e.clientX, e.clientY));
            if (wasClick && dropMode && canFastTravel) {
              const snap = mapPointerToWorld(e.clientX, e.clientY);
              if (snap) triggerTravel(snap.x, snap.z, snap.yawRad, snap.label);
            }
          }}
          onPointerCancel={() => {
            dragRef.current.active = false;
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'touch') {
              cursorRef.current = null;
              showCoordinates(null);
            }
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

        <div ref={coordinatesRef} hidden data-map="coordinates" className="pointer-events-none absolute bottom-2 left-2 bg-[#0c131d]/80 px-1.5 py-0.5 text-xs tabular-nums text-slate-300" />

        {!phone && (
          <>
            <div className="absolute left-2.5 top-2.5">{dropButton}</div>
            <div className="absolute right-2.5 top-2.5">{zoomButtons}</div>
            <div className="absolute bottom-2.5 right-2.5">{panButtons}</div>
          </>
        )}
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        {phone && (
          <div className="flex flex-wrap items-center gap-1.5">
            {dropButton}
            {zoomButtons}
          </div>
        )}
        <OnlineNote />
        {hintLine}
        <LockNote />
        {serverRuns && <p className="border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">No fast travel in this room: the server drives the cars.</p>}
        <ul className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain pr-1" style={{ touchAction: 'pan-y' }} aria-label="Events">
          {events.map((spot) => {
            const show = () => {
              setHoverTarget({ x: spot.x, z: spot.z, yawRad: spot.yawRad, snappedToRoad: true, label: spot.title });
              requestPrefetch(spot.x, spot.z);
            };
            return (
              <li key={spot.id} onPointerEnter={show} className="flex items-center gap-2 border border-white/10 bg-[#141a22] py-1 pl-3 pr-1 hover:border-white/30">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-white">
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-[#ffc02e]" />
                    <span className="truncate">{spot.title}</span>
                  </div>
                  <div className="text-xs capitalize text-slate-400">{spot.kind}</div>
                </div>
                <button
                  type="button"
                  disabled={!canFastTravel}
                  onClick={() => triggerTravel(spot.x, spot.z, spot.yawRad, spot.title)}
                  className="flex h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 px-2 text-sm font-semibold text-sky-300 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
                  title="Go there"
                  aria-label={`Go to the start of ${spot.title}`}
                >
                  <Navigation className="h-5 w-5" />
                  <span className="hidden stage-lg:inline">Go there</span>
                </button>
                <button
                  type="button"
                  onClick={() => start(spot.id)}
                  className="flex h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 px-2 text-sm font-semibold text-[#ffc02e] hover:bg-white/10"
                  title="Start"
                  aria-label={`Start ${spot.title}`}
                >
                  <Play className="h-5 w-5 fill-current" />
                  <span className="hidden stage-lg:inline">Start</span>
                </button>
              </li>
            );
          })}
        </ul>
        {mapLayout?.attribution && <p className="text-[10px] text-slate-400">{mapLayout.attribution}</p>}
      </div>
    </div>
  );
}
