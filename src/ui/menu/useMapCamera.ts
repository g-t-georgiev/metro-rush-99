import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clamp } from '@metro/sim/engine/math';
import { CANVAS_PX, mapPxPerMeter, type MapView } from './mapView';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
export const ZOOM_STEP = 1.28;
/** A press of a pan button or an arrow key moves the map by this share of what it shows. */
export const PAN_BUTTON_FRACTION = 0.22;

function clampPan(panX: number, panZ: number, halfExtent: number, zoom: number): { x: number; z: number } {
  if (zoom <= 1.01) return { x: 0, z: 0 };
  const maxPan = halfExtent * (1 - 1 / zoom);
  return {
    x: clamp(panX, -maxPan, maxPan),
    z: clamp(panZ, -maxPan, maxPan),
  };
}

export interface MapCamera {
  view: MapView;
  /** Side of the map on screen, CSS px. */
  viewPx: number;
  zoomBy: (factor: number) => void;
  panByMeters: (dx: number, dz: number) => void;
  /** Moves the city with a finger or the mouse, by CSS px. */
  panByPixels: (dx: number, dy: number) => void;
  /** Whether two fingers are on the map. */
  pinching: () => boolean;
}

/** What a big map shows: moved by the wheel, two fingers and the keys; dragging is the caller's, who lets go of it at `onPinch`. */
export function useMapCamera(canvasRef: RefObject<HTMLCanvasElement | null>, halfExtent: number, onPinch: () => void): MapCamera {
  const pinchStarts = useRef(onPinch);
  pinchStarts.current = onPinch;
  const pinchRef = useRef<{ active: boolean; lastDist: number }>({ active: false, lastDist: 0 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; z: number }>({ x: 0, z: 0 });
  const [viewPx, setViewPx] = useState(CANVAS_PX);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => setViewPx(Math.max(1, canvas.clientWidth)));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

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
        pinchStarts.current();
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
      if (e.target instanceof HTMLInputElement) return;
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

  const panByPixels = (dx: number, dy: number) => panByMeters(-(dx * CANVAS_PX) / viewPx / pxPerMeter, -(dy * CANVAS_PX) / viewPx / pxPerMeter);
  return { view, viewPx, zoomBy, panByMeters, panByPixels, pinching: () => pinchRef.current.active };
}
