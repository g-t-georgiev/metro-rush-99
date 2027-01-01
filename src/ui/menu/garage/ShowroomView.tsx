import { type RefObject, useEffect, useRef } from 'react';
import { clamp } from '@metro/sim/engine/math';
import type { VehicleArchetypeSpec } from '@metro/sim/game/vehicles';
import type { GarageCustomization } from '../../../game/services/GarageSettings';
import { ShowroomRenderer } from '../../../game/showroomRenderer';
import { getStage, toStage } from '../../stage';

export interface ShowroomCar {
  spec: VehicleArchetypeSpec;
  look: GarageCustomization;
  unlocked: boolean;
}

/** The car on its turntable: turns by itself until it is dragged. `renderer` lets the page make it bounce. */
export function ShowroomView({ car, renderer, className }: { car: ShowroomCar; renderer: RefObject<ShowroomRenderer | null>; className: string }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const shown = useRef(car);
  shown.current = car;
  const drag = useRef({ on: false, x: 0, y: 0 });

  useEffect(() => {
    if (!canvas.current) return;
    let showroom: ShowroomRenderer;
    try {
      showroom = new ShowroomRenderer(canvas.current);
    } catch {
      return; // no WebGL2 left for a second picture
    }
    renderer.current = showroom;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { spec, look, unlocked } = shown.current;
      showroom.setVehicle(spec, look.paintHex, look.rimFinish, look.rimSpokes, look.hasStripes, look.tuning.rideHeightOffset, look.kits);
      showroom.render(dt, !unlocked);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      showroom.dispose();
      renderer.current = null;
    };
  }, [renderer]);

  const spin = (on: boolean) => {
    drag.current.on = !on;
    if (renderer.current) renderer.current.autoSpin = on;
  };
  return (
    <canvas
      ref={canvas}
      aria-label="The car; drag to turn it"
      className={`block w-full cursor-grab touch-none active:cursor-grabbing ${className}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        Object.assign(drag.current, toStage(getStage(), e.clientX, e.clientY));
        spin(false);
      }}
      onPointerMove={(e) => {
        const showroom = renderer.current;
        if (!drag.current.on || !showroom) return;
        const at = toStage(getStage(), e.clientX, e.clientY);
        showroom.yawRad -= (at.x - drag.current.x) * 0.012;
        showroom.pitchRad = clamp(showroom.pitchRad + (at.y - drag.current.y) * 0.008, 0.06, 0.85);
        Object.assign(drag.current, at);
      }}
      onPointerUp={() => spin(true)}
      onPointerCancel={() => spin(true)}
    />
  );
}
