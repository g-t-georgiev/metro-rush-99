import type { DifficultyTier } from '@metro/content';
import { DIFFICULTY_LEVELS } from '@metro/sim/game/content/difficulty';
import { useGameWorld } from '../../hooks';
import { useTelemetry } from '../useTelemetry';

/** One button per difficulty level, the chosen one lit. */
export function DifficultyButtons() {
  const world = useGameWorld();
  const chosen = useTelemetry((s) => s.difficulty);
  return DIFFICULTY_LEVELS.map(({ id, name, description }) => (
    <button
      key={id}
      type="button"
      title={description}
      aria-pressed={chosen === id}
      onClick={() => world?.setDifficulty(id as DifficultyTier)}
      className={`min-h-9 cursor-pointer border px-2 py-1.5 text-[11px] font-semibold ${
        chosen === id ? 'border-amber-400 bg-amber-500 text-slate-950' : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
      }`}
    >
      {name}
    </button>
  ));
}
