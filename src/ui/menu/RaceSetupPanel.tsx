import type { ReactNode } from 'react';
import type { Weather } from '@metro/content';
import type { RaceOptions, RaceSetup } from '@metro/sim/game/raceSetup';

const WEATHER_WORDS: Readonly<Record<Weather, string>> = { clear: 'Clear', cloudy: 'Cloudy', rain: 'Rain', snow: 'Snow' };

/** What the player chose for a race, in words: "5 laps, 1 opponent, rain". Practice has no opponents. */
export function setupWords({ laps, opponents, weather, practice }: RaceSetup): string {
  return [laps && `${laps} ${laps === 1 ? 'lap' : 'laps'}`, !practice && opponents && `${opponents} ${opponents === 1 ? 'opponent' : 'opponents'}`, weather && WEATHER_WORDS[weather].toLowerCase()].filter(Boolean).join(', ');
}

/** Laps, opponents and weather for the race about to be started. `chosen` holds only what differs from the standard race. */
export function RaceSetupPanel({ options, chosen, onChoose }: { options: RaceOptions; chosen: RaceSetup | null; onChoose: (wanted: RaceSetup) => void }) {
  const now = { ...options.standard, ...chosen };
  const row = <K extends keyof RaceOptions['standard']>(key: K, label: string, values: readonly NonNullable<RaceSetup[K]>[], word: (value: NonNullable<RaceSetup[K]>) => ReactNode) =>
    values.length > 1 && (
      <div role="group" aria-label={label} className="flex items-center gap-1.5">
        <span className="w-20 shrink-0 text-xs text-slate-300">{label}</span>
        <div className="flex flex-1 gap-1">
          {values.map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={now[key] === value}
              title={value === options.standard[key] ? 'As in the standard race' : undefined}
              onClick={() => onChoose({ ...chosen, [key]: value })}
              className={`min-h-9 flex-1 cursor-pointer border px-1 text-xs font-semibold ${
                now[key] === value ? 'border-amber-400 bg-amber-500 text-slate-950' : `bg-slate-900 text-slate-300 hover:text-white ${value === options.standard[key] ? 'border-slate-400' : 'border-slate-700'}`
              }`}
            >
              {word(value)}
            </button>
          ))}
        </div>
      </div>
    );
  return (
    <div data-testid="race-setup" className="space-y-1.5 border border-white/10 bg-slate-900/80 p-2.5">
      {row('laps', 'Laps', options.laps, (n) => n)}
      {row('opponents', 'Opponents', options.opponents, (n) => n)}
      {row('weather', 'Weather', options.weather, (w) => WEATHER_WORDS[w])}
      {chosen && (
        <div className="flex items-center justify-between gap-3 pt-0.5">
          <p className="text-[11px] leading-snug text-amber-300">Your own race: it has its own best time and does not count as a win for the garage.</p>
          <button type="button" onClick={() => onChoose({})} className="min-h-9 shrink-0 cursor-pointer border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 hover:border-amber-400">
            Standard race
          </button>
        </div>
      )}
    </div>
  );
}
