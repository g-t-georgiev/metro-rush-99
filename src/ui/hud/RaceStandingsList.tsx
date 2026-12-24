import { useEffect, useRef, useState } from 'react';
import { ListOrdered } from 'lucide-react';
import type { StandingRow } from '../../game/raceStandings';
import { useTelemetry } from '../useTelemetry';
import type { HudLayout } from './hudLayout';

/** How solid the rows are over the picture, 0..1. The road has to stay visible through them. */
export const STANDINGS_OPACITY = { row: 0.55, mine: 0.85 } as const;

const ROW = `rgba(14, 18, 22, ${STANDINGS_OPACITY.row})`;
const MINE = `rgba(255, 255, 255, ${STANDINGS_OPACITY.mine})`;

/**
 * Who is where in a race against others. On a desktop the list stands under
 * the checkpoint; on a touch screen it is behind a button, and opens beside
 * it until the next touch anywhere, which still does its own job.
 */
export function RaceStandingsList({ layout }: { layout: HudLayout }) {
  const rows = useTelemetry((s) => s.standings);
  if (!rows) return null;
  return layout.rivals ? <StandingsButton rows={rows} layout={layout} /> : <Rows rows={rows} layout={layout} />;
}

function StandingsButton({ rows, layout }: { rows: StandingRow[]; layout: HudLayout }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onTouch = (e: PointerEvent) => {
      // The button itself closes it on its own.
      if (!button.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = () => setOpen(false);
    window.addEventListener('pointerdown', onTouch, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onTouch, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const at = layout.rivals!;
  return (
    <>
      <button
        ref={button}
        type="button"
        data-hud="rivals"
        // With a thumb on the gas a second finger gives no click, only pointer events; a keyboard gives only the click.
        onPointerDown={() => setOpen((v) => !v)}
        onClick={(e) => e.detail === 0 && setOpen((v) => !v)}
        className="hud-button hud-text absolute flex touch-none items-center justify-center rounded-full"
        style={{ left: at.x, top: at.y, width: at.w, height: at.h }}
        aria-label="Race standings"
        aria-expanded={open}
      >
        <ListOrdered style={{ width: '50%', height: '50%' }} />
      </button>
      {open && <Rows rows={rows} layout={layout} />}
    </>
  );
}

/** Touches go through to whatever is under it. */
function Rows({ rows, layout }: { rows: StandingRow[]; layout: HudLayout }) {
  const { standings: box, standingsRow: row } = layout;
  return (
    <ol
      data-hud="standings"
      aria-label="Race standings"
      className="hud-text pointer-events-none absolute z-30 flex flex-col font-semibold"
      style={{ left: box.x, top: box.y, width: box.w, gap: row.gap, fontSize: row.font }}
    >
      {rows.map((r) => (
        <li
          key={r.id}
          className={`flex items-center ${r.me ? 'text-[#0b0e11] [text-shadow:none]' : ''}`}
          style={{ height: row.h, background: r.me ? MINE : ROW, padding: '0 0.5em', gap: '0.5em' }}
          aria-current={r.me || undefined}
        >
          <span className="w-[1.1em] shrink-0 text-right font-bold">{r.place}</span>
          <span className="min-w-0 flex-1 truncate">{r.name}</span>
          <span className="shrink-0">{r.gap}</span>
        </li>
      ))}
    </ol>
  );
}
