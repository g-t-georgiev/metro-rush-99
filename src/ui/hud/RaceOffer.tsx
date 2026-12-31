import { isEventRunning } from '@metro/sim/game/missions';
import { ChevronsRight, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useGameWorld } from '../../hooks';
import type { TelemetrySnapshot } from '../../game/telemetry';
import { useTelemetry } from '../useTelemetry';
import { HelmetIcon } from './hudIcons';
import type { HudLayout } from './hudLayout';

/** Who can be raced now, another player before a street racer; nobody during an event, while its result shows, or in a race already. */
export const raceOffer = (s: Readonly<TelemetrySnapshot>) =>
  isEventRunning(s.mission) || s.mission.resultShown || s.roamers.challenge || (s.duel && s.duel.phase !== 'over') ? null : (s.playerNearby ?? s.roamers.candidate);

/** Who asks the player for a race and waits for an answer. */
export const raceQuestion = (s: Readonly<TelemetrySnapshot>) => (s.duel?.phase === 'asked' && !s.duel.askedByMe ? { name: s.duel.opponentName, leftSec: s.duel.leftSec } : null);

/** Whoever can be raced, or asks for a race: a card at the top right, on phones at the bottom center, where the clock is during an event. */
export function RaceOffer({ layout }: { layout: HudLayout }) {
  const world = useGameWorld();
  const offer = useTelemetry(raceOffer);
  const asked = useTelemetry(raceQuestion);
  if (asked) {
    return (
      <RacerCard
        layout={layout}
        title={asked.name}
        sub={`Wants to race you (${asked.leftSec})`}
        action="Race them"
        hotkey="B"
        onRace={() => world?.answerDuel(true)}
        onRefuse={() => world?.answerDuel(false)}
      />
    );
  }
  if (!offer) return null;
  const player = 'peerId' in offer;
  const far = `${Math.round(offer.distanceM)} m`;
  return (
    <RacerCard
      layout={layout}
      title={player ? `${offer.name} is near` : `${offer.roamerName} wants to race`}
      sub={layout.offer ? `Tap to ${player ? 'ask' : 'race'}, ${far}` : `${offer.vehicleName}, ${far} away`}
      action={player ? 'Ask to race' : 'Race them'}
      hotkey="B"
      onRace={() => world?.raceNearby()}
    />
  );
}

interface RacerCardProps {
  layout: HudLayout;
  title: string;
  sub: string;
  action: string;
  hotkey: string;
  onRace: () => void;
  onRefuse?: () => void;
}

/** Pink, as racers are on the maps. On phones the card itself is the button. */
function RacerCard({ layout, title, sub, action, hotkey, onRace, onRefuse }: RacerCardProps) {
  const { offer, events, scale, touch, font } = layout;
  const w = offer?.w ?? events?.w ?? 0;
  const h = offer?.h ?? 64 * scale;
  const slant = h * 0.24;
  const at = offer ? { position: 'absolute' as const, left: offer.x, top: offer.y } : { position: 'relative' as const };
  const inside = { left: h * 0.95 + slant * 0.6 + font.msg * 0.35, right: slant * 0.5 + font.msg * 0.35 };
  // The whole title has to be read at a glance: it gets smaller before it is cut.
  const beside = offer ? (onRefuse ? h * 0.52 : font.msg * 1.6) : font.msg * (action.length * 0.45 + (touch ? 1.5 : 2.7)) + (onRefuse ? h * 0.6 : 0);
  const titlePx = Math.max(font.msg * 0.8, Math.min(font.msg * 1.08, (w - inside.left - inside.right - beside - font.msg * 0.5) / (title.length * 0.44)));
  const words = (
    <span className="block min-w-0 flex-1 leading-tight">
      <span className="block truncate font-bold" style={{ fontSize: titlePx }}>{title}</span>
      <span className="block truncate font-medium" style={{ fontSize: Math.max(10, font.msg * 0.9) }}>
        {sub}
      </span>
    </span>
  );
  const frame = (
    <>
      <svg width={w} height={h} aria-hidden="true" className="absolute inset-0 overflow-visible">
        <path d={`M${slant} 1H${w - 1}L${w - slant - 1} ${h - 1}H1z`} fill="#170b1b" fillOpacity={0.8} stroke="#ff5cc8" strokeWidth={1.3} />
        <path d={`M${slant + 1} 1.6h${h * 0.95}l${-slant} ${h - 3.2}H1.8z`} fill="#8e2275" />
      </svg>
      <HelmetIcon className="absolute" style={{ left: slant * 0.72, bottom: 1, width: h * 0.86, height: h * 0.86 }} />
    </>
  );
  const row = (children: ReactNode) => (
    <span className="absolute inset-y-0 flex items-center gap-[0.5em]" style={inside}>
      {children}
    </span>
  );
  const refuse = onRefuse && (
    <button type="button" aria-label="No" onClick={onRefuse} className="hud-touch pointer-events-auto relative flex shrink-0 cursor-pointer items-center justify-center rounded-full border border-white/70 bg-[#0b0e11]/60" style={{ width: h * 0.52, height: h * 0.52 }}>
      <X className="h-3/5 w-3/5" />
    </button>
  );
  const box = { ...at, width: w, height: h, fontSize: font.msg };
  if (offer) {
    return (
      <div data-hud="offer" role="status" className="hud-text pointer-events-none z-20 text-left" style={box}>
        {frame}
        <button type="button" onClick={onRace} aria-label={`${title}. ${action}`} className="hud-touch pointer-events-auto absolute inset-0 cursor-pointer" />
        <span className="pointer-events-none absolute inset-y-0 flex items-center gap-[0.4em]" style={inside}>
          {words}
          {refuse ?? <ChevronsRight className="h-[1.6em] w-[1.6em] shrink-0 text-[#ff5cc8]" strokeWidth={3} />}
        </span>
      </div>
    );
  }
  return (
    <div data-hud="offer" role="status" className="hud-text shrink-0 text-left" style={box}>
      {frame}
      {row(
        <>
          {words}
          <button
            type="button"
            onClick={onRace}
            className="hud-touch pointer-events-auto relative flex shrink-0 cursor-pointer items-center gap-[0.4em] rounded-full bg-[#ff5cc8] px-[0.75em] font-bold whitespace-nowrap text-[#1a0716] [text-shadow:none] hover:bg-[#ff86d6] focus-visible:outline-3 focus-visible:outline-white"
            style={{ height: h * 0.52 }}
          >
            {action}
            {!touch && <kbd className="rounded-[3px] border border-[#1a0716] px-[0.3em] text-[0.78em] leading-tight [font-family:inherit]">{hotkey}</kbd>}
          </button>
          {refuse}
        </>,
      )}
    </div>
  );
}
