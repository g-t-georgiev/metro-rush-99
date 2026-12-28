import { useEffect, useState } from 'react';
import type { GameEventMap } from '../../game/events/gameEvents';
import { useGameEventListener, useGameWorld } from '../../hooks';
import { useTelemetry } from '../useTelemetry';
import { NoteButton } from './NoteButton';

/** How long it stays, ms: long enough to reach for the button. */
const SHOW_MS = 8000;

/** A step of a mission is done and saved: says so and what comes next, and lets the player leave the rest for later. */
export function StepNotice() {
  const world = useGameWorld();
  const missionId = useTelemetry((s) => s.mission.missionId);
  const [step, setStep] = useState<GameEventMap['STEP_COMPLETED'] | null>(null);
  useGameEventListener('STEP_COMPLETED', setStep);
  useEffect(() => {
    if (!step) return;
    const timer = setTimeout(() => setStep(null), SHOW_MS);
    return () => clearTimeout(timer);
  }, [step]);
  // Another event by now, or none: there is nothing to stop.
  if (!step || step.missionId !== missionId) return null;
  const stopHere = () => {
    setStep(null);
    world?.leaveEvent();
  };
  return (
    <div role="status" className="hud-text leading-tight">
      <div className="text-[1em]">Step done and saved: {step.done}</div>
      <div className="hud-accent text-[1.25em] font-bold">Next: {step.next}</div>
      <div className="hud-actions mt-1.5 justify-center">
        <NoteButton onClick={stopHere} large>
          Stop here
        </NoteButton>
      </div>
    </div>
  );
}
