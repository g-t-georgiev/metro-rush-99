import { useTelemetry } from '../useTelemetry';
import { type HudLayout, rowsAround } from './hudLayout';

/** How solid the rows are over the picture, 0..1. The road has to stay visible through them. */
export const STANDINGS_OPACITY = { row: 0.55, mine: 0.88 } as const;

const ROW = `rgba(11, 14, 17, ${STANDINGS_OPACITY.row})`;
const MINE = `rgba(255, 255, 255, ${STANDINGS_OPACITY.mine})`;

/** Who is where in a race against others: all of them where there is room, else the ones round the player. Touches go through to whatever is under it. */
export function RaceStandingsList({ layout }: { layout: HudLayout }) {
  const all = useTelemetry((s) => s.standings);
  if (!all) return null;
  const { standings: box, standingsRow: row } = layout;
  const [from, to] = rowsAround(all.length, all.findIndex((r) => r.me), row.rows);
  return (
    <ol
      data-hud="standings"
      aria-label="Race standings"
      className="hud-text pointer-events-none absolute flex flex-col font-semibold"
      style={{ left: box.x, top: box.y, width: box.w, gap: row.gap, fontSize: row.font }}
    >
      {all.slice(from, to).map((r) => (
        <li
          key={r.id}
          className={`flex items-center rounded-[3px] leading-none ${r.me ? 'text-[#0b0e11] [text-shadow:none]' : ''}`}
          style={{ height: row.h, background: r.me ? MINE : ROW, padding: '0 0.45em', gap: '0.45em' }}
          aria-current={r.me || undefined}
        >
          <span className="w-[0.7em] shrink-0 font-bold">{r.place}</span>
          <span className="min-w-0 flex-1 truncate leading-normal">{r.name}</span>
          <span className="shrink-0">{r.gap}</span>
        </li>
      ))}
    </ol>
  );
}
