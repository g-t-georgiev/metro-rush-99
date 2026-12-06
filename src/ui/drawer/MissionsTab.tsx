import { useGameWorld } from '../../hooks';
import { isRaceMission } from '@metro/shared';
import { CITY_MISSIONS, DifficultyTier } from '@metro/sim/game/missions';
import { CAR_CLASS_LABELS } from '@metro/sim/game/vehicles';
import { LeaderboardPanel } from './LeaderboardPanel';
import { useTelemetry } from '../useTelemetry';

const TIERS: DifficultyTier[] = ['amateur', 'professional'];

export function MissionsTab({ onMissionStarted }: { onMissionStarted: () => void }) {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({ difficulty: s.difficulty, missionId: s.mission.missionId }));
  const missions = world?.missions.list() ?? CITY_MISSIONS;
  const current = missions.find((m) => m.id === t.missionId);

  return (
    <section className="space-y-4">
      <div>
        <div className="text-xs font-semibold text-amber-400 mb-1.5">Difficulty Tier</div>
        <div className="grid grid-cols-2 gap-1.5">
          {TIERS.map((tier) => (
            <button
              key={tier}
              type="button"
              onClick={() => world?.setDifficulty(tier)}
              className={`py-1.5 px-2 text-xs font-medium border capitalize cursor-pointer ${
                t.difficulty === tier
                  ? 'bg-amber-500 border-amber-400 text-slate-950 font-semibold'
                  : 'bg-slate-900 border-slate-700 text-slate-300'
              }`}
            >
              {tier}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-amber-400">Events &amp; Modes</div>
        {missions.map((m) => {
          const active = m.id === t.missionId;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                world?.startMission(m.id);
                onMissionStarted();
              }}
              className={`w-full text-left px-3 py-2 border transition-colors cursor-pointer ${
                active
                  ? 'bg-amber-500/15 border-amber-400 text-white'
                  : 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/30'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="flex items-center gap-1.5">
                  <span>{m.title}</span>
                  {m.carClass && (
                    <span className="px-1 border border-sky-400/50 text-sky-300 text-[10px] font-medium">{CAR_CLASS_LABELS[m.carClass]} only</span>
                  )}
                </span>
                <span className="font-mono-tabular text-amber-400">
                  {m.laps ? `${m.laps} Laps` : m.timeLimitSec > 0 ? `${m.timeLimitSec}s` : 'Free'}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400 leading-snug">{m.subtitle}</p>
            </button>
          );
        })}
      </div>

      {current && isRaceMission(current) && <LeaderboardPanel missionId={current.id} onStarted={onMissionStarted} />}
    </section>
  );
}
