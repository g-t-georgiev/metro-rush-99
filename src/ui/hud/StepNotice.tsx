import { useEffect, useState } from 'react';
import type { GameEventMap } from '../../game/events/gameEvents';
import { useGameEventListener } from '../../hooks';

/** How long it stays, ms. */
const SHOW_MS = 5000;

/** A step of a mission is done and saved: says so, and what comes next. */
export function StepNotice() {
  const [step, setStep] = useState<GameEventMap['STEP_COMPLETED'] | null>(null);
  useGameEventListener('STEP_COMPLETED', setStep);
  useEffect(() => {
    if (!step) return;
    const timer = setTimeout(() => setStep(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [step]);
  if (!step) return null;
  return (
    <div role="status" className="hud-text leading-tight">
      <div className="text-[1em]">Step done and saved: {step.done}</div>
      <div className="hud-accent text-[1.25em] font-bold">Next: {step.next}</div>
    </div>
  );
}
