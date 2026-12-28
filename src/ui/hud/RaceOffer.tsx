import { isEventRunning } from '@metro/sim/game/missions';
import { useGameWorld } from '../../hooks';
import type { TelemetrySnapshot } from '../../game/telemetry';
import { useTelemetry } from '../useTelemetry';
import type { HudLayout } from './hudLayout';
import { NoteButton } from './NoteButton';

/** Who offers a race now; nobody during an event or while its result shows. */
export const raceOffer = (s: Readonly<TelemetrySnapshot>) => (isEventRunning(s.mission) || s.mission.resultShown || s.roamers.challenge ? null : s.roamers.candidate);

/** Phones: a street racer nearby wants to race. A small button by the right thumb, clear of the car. */
export function RaceOffer({ layout }: { layout: HudLayout }) {
  const world = useGameWorld();
  const candidate = useTelemetry(raceOffer);
  const { offer, font } = layout;
  if (!offer || !candidate) return null;
  return (
    <div data-hud="offer" className="hud-text pointer-events-none absolute z-20 flex flex-col items-end justify-between text-right" style={{ left: offer.x, top: offer.y, width: offer.w, height: offer.h, fontSize: font.small }}>
      <div className="max-w-full truncate leading-tight">
        {candidate.roamerName} wants to race, {Math.round(candidate.distanceM)} m
      </div>
      <NoteButton size="touch" onClick={() => world?.triggerRoamerChallenge()}>
        Race them
      </NoteButton>
    </div>
  );
}
