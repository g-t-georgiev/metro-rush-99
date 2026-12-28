import { useEffect, useState } from 'react';
import { useGameWorld } from '../../hooks';
import type { TelemetrySnapshot } from '../../game/telemetry';
import { useTelemetry } from '../useTelemetry';
import type { HudLayout } from './hudLayout';
import { NoteButton } from './NoteButton';

/** Who asks the player for a race and waits for an answer. */
export const raceQuestion = (s: Readonly<TelemetrySnapshot>) => (s.duel?.phase === 'asked' && !s.duel.askedByMe ? { name: s.duel.opponentName, leftSec: s.duel.leftSec } : null);

const nameOf = (s: Readonly<TelemetrySnapshot>) => raceQuestion(s)?.name ?? null;
const leftOf = (s: Readonly<TelemetrySnapshot>) => raceQuestion(s)?.leftSec ?? 0;

/** Another player asks for a race: yes, no, or drive on and it goes by itself. On phones held sideways it is by the right thumb, where offers are. */
export function DuelQuestion({ layout }: { layout: HudLayout }) {
  const world = useGameWorld();
  const name = useTelemetry(nameOf);
  const leftSec = useTelemetry(leftOf);
  if (name === null) return null;
  const { offer, font } = layout;
  return (
    <div
      role="status"
      data-hud={offer ? 'offer' : undefined}
      className={offer ? 'hud-text pointer-events-none absolute z-20 flex flex-col items-end justify-between text-right' : 'hud-text flex flex-col items-center gap-1.5'}
      style={offer ? { left: offer.x, top: offer.y, width: offer.w, height: offer.h, fontSize: font.small } : undefined}
    >
      <div className="max-w-full truncate leading-tight">
        <span className="hud-accent font-bold">{name}</span> wants to race ({leftSec})
      </div>
      <div className={offer ? 'flex gap-2' : 'hud-actions justify-center'}>
        <NoteButton size={layout.touch ? 'touch' : 'small'} onClick={() => world?.answerDuel(true)}>
          {layout.touch ? 'Race them' : 'Race them (B)'}
        </NoteButton>
        <NoteButton size={layout.touch ? 'touch' : 'small'} onClick={() => world?.answerDuel(false)}>
          No
        </NoteButton>
      </div>
    </div>
  );
}

const countOf = (s: Readonly<TelemetrySnapshot>) => (s.duel?.phase === 'count' ? Math.max(1, s.duel.leftSec) : s.duel?.phase === 'racing' ? 0 : null);

/** 3, 2, 1, GO before a race with another player, over the road while both drive on. */
export function DuelCount() {
  const count = useTelemetry(countOf);
  const [go, setGo] = useState(false);
  useEffect(() => {
    if (count !== 0) return;
    setGo(true);
    const timer = setTimeout(() => setGo(false), 1000);
    return () => clearTimeout(timer);
  }, [count]);
  if (count === null || (count === 0 && !go)) return null;
  return (
    <div role="status" className="hud-text text-[3em] font-bold">
      {count > 0 ? count : 'GO!'}
    </div>
  );
}
