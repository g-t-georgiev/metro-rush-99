import { isEventRunning } from '@metro/sim/game/missions';
import { useGameWorld } from '../../hooks';
import type { TelemetrySnapshot } from '../../game/telemetry';
import { useTelemetry } from '../useTelemetry';
import type { HudLayout } from './hudLayout';
import { NoteButton } from './NoteButton';

/** Who can be raced now, another player before a street racer; nobody during an event, while its result shows, or in a race already. */
export const raceOffer = (s: Readonly<TelemetrySnapshot>) =>
  isEventRunning(s.mission) || s.mission.resultShown || s.roamers.challenge || (s.duel && s.duel.phase !== 'over') ? null : (s.playerNearby ?? s.roamers.candidate);

/** Who that is. */
export const offerName = (offer: NonNullable<ReturnType<typeof raceOffer>>): string => ('peerId' in offer ? offer.name : offer.roamerName);

/** Phones: somebody nearby to race. A small button by the right thumb, clear of the car. */
export function RaceOffer({ layout }: { layout: HudLayout }) {
  const world = useGameWorld();
  const candidate = useTelemetry(raceOffer);
  const { offer, font } = layout;
  if (!offer || !candidate) return null;
  return (
    <div data-hud="offer" className="hud-text pointer-events-none absolute z-20 flex flex-col items-end justify-between text-right" style={{ left: offer.x, top: offer.y, width: offer.w, height: offer.h, fontSize: font.small }}>
      <div className="max-w-full truncate leading-tight">
        {'peerId' in candidate ? `${candidate.name} is near` : `${candidate.roamerName} wants to race`}, {Math.round(candidate.distanceM)} m
      </div>
      <NoteButton size="touch" onClick={() => world?.raceNearby()}>
        {'peerId' in candidate ? 'Ask to race' : 'Race them'}
      </NoteButton>
    </div>
  );
}
