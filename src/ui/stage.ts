import { useSyncExternalStore } from 'react';
import { PHONE_MAX_SIDE_PX } from '../config/device';

/**
 * The stage is the box the whole game is drawn in: picture, HUD and menus. It
 * is the window, except on a phone held upright, where it is the window turned
 * a quarter to the right, so the game is always in landscape. Everything in it
 * is laid out in stage pixels; pointer positions come in window pixels, so
 * whoever reads `clientX` turns them with `toStage` first.
 */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Stage {
  turned: boolean;
  width: number;
  height: number;
  safe: Insets;
}

export interface Viewport {
  width: number;
  height: number;
  safe: Insets;
  /** Touch is the main way in: no desktop window or touch laptop. */
  coarse: boolean;
  /** How the device is held, which a keyboard on the screen does not change. */
  upright: boolean;
}

export function stageFor({ width, height, safe, coarse, upright }: Readonly<Viewport>): Stage {
  if (!coarse || !upright || width >= height || width >= PHONE_MAX_SIDE_PX) return { turned: false, width, height, safe };
  return { turned: true, width: height, height: width, safe: { top: safe.right, right: safe.bottom, bottom: safe.left, left: safe.top } };
}

/** A window position in stage pixels. */
export function toStage(stage: Readonly<Stage>, clientX: number, clientY: number): { x: number; y: number } {
  return stage.turned ? { x: clientY, y: stage.height - clientX } : { x: clientX, y: clientY };
}

type Box = Readonly<{ left: number; top: number; width: number; height: number }>;

/** An element's `getBoundingClientRect()` in stage pixels. */
export function rectOnStage(stage: Readonly<Stage>, r: Box): { x: number; y: number; w: number; h: number } {
  return stage.turned ? { x: r.top, y: stage.height - r.left - r.width, w: r.height, h: r.width } : { x: r.left, y: r.top, w: r.width, h: r.height };
}

/**
 * A phone on its side tells of its camera on both sides, however it is held;
 * only the side it is on has to be kept free. `turn` is `window.orientation`:
 * 90 with the camera on the left, -90 with it on the right.
 */
export function cameraSide(safe: Readonly<Insets>, turn: number | undefined): Insets {
  if (safe.left === 0 || safe.left !== safe.right || Math.abs(turn ?? 0) !== 90) return { ...safe };
  return turn === 90 ? { ...safe, right: 0 } : { ...safe, left: 0 };
}

/** The safe insets only exist in CSS, so an element's padding carries them over. */
function safeInsets(): Insets {
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;visibility:hidden;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
  document.body.append(probe);
  const s = getComputedStyle(probe);
  const px = (v: string) => Number.parseFloat(v) || 0;
  const out = { top: px(s.paddingTop), right: px(s.paddingRight), bottom: px(s.paddingBottom), left: px(s.paddingLeft) };
  probe.remove();
  return out;
}

function readViewport(): Viewport {
  const { innerWidth: width, innerHeight: height } = window;
  const held = window.screen.orientation?.type;
  return { width, height, safe: cameraSide(safeInsets(), window.orientation), coarse: window.matchMedia?.('(pointer: coarse)').matches ?? false, upright: held ? held.startsWith('portrait') : width < height };
}

const isTyping = () => document.activeElement instanceof HTMLElement && document.activeElement.matches('input:not([type=range]), textarea');

let current: Stage | null = null;
let currentKey = '';
const listeners = new Set<() => void>();

/** The stage as it is now. Outside a browser there is none to turn. */
export function getStage(): Stage {
  if (!current) {
    current = typeof window === 'undefined' ? { turned: false, width: 1280, height: 720, safe: { top: 0, right: 0, bottom: 0, left: 0 } } : stageFor(readViewport());
    currentKey = JSON.stringify(current);
  }
  return current;
}

function refresh(): void {
  const view = readViewport();
  // The on-screen keyboard only takes height away for a while: the game stays as it is behind it.
  const was = getStage();
  if (isTyping() && view.width === (was.turned ? was.height : was.width)) return;
  const next = stageFor(view);
  const key = JSON.stringify(next);
  if (key === currentKey) return;
  current = next;
  currentKey = key;
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('resize', refresh);
    window.addEventListener('orientationchange', refresh);
    window.addEventListener('focusout', refreshSoon);
    window.screen.orientation?.addEventListener?.('change', refresh);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.removeEventListener('resize', refresh);
    window.removeEventListener('orientationchange', refresh);
    window.removeEventListener('focusout', refreshSoon);
    window.screen.orientation?.removeEventListener?.('change', refresh);
  };
}

/** After typing, once the keyboard has gone. */
function refreshSoon(): void {
  window.setTimeout(refresh, 300);
}

export const useStage = (): Stage => useSyncExternalStore(subscribe, getStage, getStage);
