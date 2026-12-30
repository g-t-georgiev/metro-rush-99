import { useState } from 'react';
import type { FrameCost } from '../../game/frameMeter';
import { useGameEventListener } from '../../hooks';
import { useTelemetry } from '../useTelemetry';
import type { HudLayout } from './hudLayout';

/** What the frames cost, a line each. `other` is what is neither: the browser, the HUD, and waiting for the graphics card. */
export function frameLines(c: Readonly<FrameCost>): string[] {
  const ms = (v: number) => (v < 9.95 ? v.toFixed(1) : String(Math.round(v)));
  return [
    `${Math.round(c.fps)} fps, ${ms(c.frameMs)} ms, worst ${Math.round(c.worstMs)}`,
    `Sim ${ms(c.simMs)}, draw ${ms(c.drawMs)}, other ${ms(Math.max(0, c.frameMs - c.simMs - c.drawMs))}`,
    `GPU ${c.gpuMs === null ? '?' : c.gpuExact ? ms(c.gpuMs.most) : `done after ${ms(c.gpuMs.least)} to ${ms(c.gpuMs.most)}`}, ${c.quality}`,
    `${Math.round(c.triangles / 1000)}k triangles, ${c.drawCalls} calls, ${c.width}x${c.height}`,
    c.slowest ? `Longest step ${ms(c.slowest.ms)}, ${c.slowest.part.replace(/System$/, '')} ${ms(c.slowest.partMs)}` : 'No steps',
  ];
}

/** The longest line there is, in characters, and how wide one is for its height. */
const LONGEST = 41;
const LINES = 5;
const CHAR_WIDTH = 0.43;
const LINE_HEIGHT = 1.2;

/** The speed of the picture as bare numbers, for finding out what is slow on a phone. Off unless the player wants it. */
export function FrameReadout({ layout: { frames } }: { layout: HudLayout }) {
  const on = useTelemetry((s) => s.frameReadout);
  const [cost, setCost] = useState<FrameCost | null>(null);
  useGameEventListener('FRAME_COST', setCost);
  if (!on || !cost) return null;
  const fontSize = Math.min(frames.h / (LINES * LINE_HEIGHT), frames.w / (LONGEST * CHAR_WIDTH));
  return (
    <div data-hud="frames" className="hud-text absolute overflow-hidden whitespace-nowrap" style={{ left: frames.x, top: frames.y, width: frames.w, height: frames.h, fontSize, lineHeight: LINE_HEIGHT }}>
      {frameLines(cost).map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </div>
  );
}
