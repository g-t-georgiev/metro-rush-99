import { useEffect, useRef } from 'react';
import type { TelemetrySnapshot } from '../../game/telemetry';
import { useGameHost } from '../../hooks/GameHostContext';
import { INITIAL_NETWORK, INITIAL_TELEMETRY } from '../initialState';
import type { HudLayout } from './hudLayout';
import { HUD_FONT } from './gaugePainter';
import { HudPainter } from './hudPainter';
import { hudReadouts, hudText, onlinePlace } from './hudReadouts';

/** How fast the rev line catches up with telemetry, per second. */
const REV_RATE = 22;
/** Screen readers get fresh numbers this often; they are read on request, never called out. */
const TEXT_EVERY_MS = 1000;

/**
 * The driving read-outs, as bare numbers on one transparent canvas over the
 * game. Telemetry goes straight to the painter: React renders this once per
 * screen size, not per tick.
 */
export function DriveHud({ layout }: { layout: HudLayout }) {
  const host = useGameHost();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    const painter = new HudPainter(ctx, layout, dpr);

    let latest: TelemetrySnapshot = host.getLatest('TELEMETRY') ?? INITIAL_TELEMETRY;
    const placeNow = () => {
      const network = host.getLatest('NETWORK_STATUS') ?? INITIAL_NETWORK;
      return network.wsState === 'connected' ? onlinePlace(network.race, network.localPeerId) : null;
    };
    let readouts = hudReadouts(latest, placeNow());
    let rpm = latest.rpmNorm;
    let frame = 0;
    let last = 0;
    let textAt = -Infinity;

    const draw = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      rpm += (latest.rpmNorm - rpm) * (1 - Math.exp(-REV_RATE * dt));
      const settled = Math.abs(latest.rpmNorm - rpm) < 0.003;
      if (settled) rpm = latest.rpmNorm;
      painter.paint(readouts, rpm);
      // Frames only while the rev line is still moving.
      frame = settled ? 0 : requestAnimationFrame(draw);
      if (settled) last = 0;
    };
    const wake = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const off = host.events.on('TELEMETRY', (t) => {
      latest = t;
      readouts = hudReadouts(t, placeNow());
      const now = performance.now();
      if (textRef.current && now - textAt >= TEXT_EVERY_MS) {
        textAt = now;
        const text = hudText(readouts);
        if (textRef.current.textContent !== text) textRef.current.textContent = text;
      }
      wake();
    });
    wake();

    // The first drawing may be in the fallback font.
    let live = true;
    const weights = ['500', '600', '700', 'italic 600', 'italic 700'].map((w) => document.fonts?.load(`${w} 20px ${HUD_FONT}`));
    void Promise.all(weights)
      .then(() => {
        if (!live) return;
        painter.reset(layout, dpr);
        wake();
      })
      .catch(() => undefined);

    return () => {
      live = false;
      off();
      cancelAnimationFrame(frame);
    };
  }, [host, layout]);

  return (
    <>
      <canvas ref={canvasRef} aria-hidden="true" data-hud="readouts" className="pointer-events-none absolute inset-0 z-10 h-full w-full" />
      <div ref={textRef} role="group" aria-label="Driving read-outs" aria-live="off" className="sr-only" />
    </>
  );
}
