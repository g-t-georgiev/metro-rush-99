import { Lock, Unlock } from 'lucide-react';
import { useGameWorld } from '../../hooks';
import { CAR_CLASS_LABELS, CAR_CLASS_ORDER, rosterOfClass } from '@metro/sim/game/vehicles';
import { useTelemetry } from '../useTelemetry';

export function GarageTab() {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({ missionWins: s.missionWins, unlockAll: s.unlockAll, vehicleId: s.vehicleId }));

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-400 font-mono-tabular">Races won: {t.missionWins}</span>
        <button
          type="button"
          onClick={() => world?.toggleUnlockAllGarage()}
          className={`flex items-center gap-1 px-2 py-1 border text-[11px] cursor-pointer ${
            t.unlockAll
              ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
              : 'bg-slate-900 border-slate-700 text-slate-300'
          }`}
        >
          {t.unlockAll ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
          <span>{t.unlockAll ? 'All Unlocked' : 'Unlock All'}</span>
        </button>
      </div>

      {CAR_CLASS_ORDER.map((carClass) => (
        <div key={carClass} className="space-y-2">
          <div className="text-xs font-semibold text-amber-400">{CAR_CLASS_LABELS[carClass]}</div>
          {rosterOfClass(carClass).map((spec) => {
            const unlocked = t.unlockAll || t.missionWins >= spec.unlockWinsRequired;
            const active = t.vehicleId === spec.id;
            return (
              <button
                key={spec.id}
                type="button"
                disabled={!unlocked}
                onClick={() => world?.selectVehicle(spec.id)}
                className={`w-full text-left p-2.5 border transition-colors ${
                  active
                    ? 'bg-amber-500/15 border-amber-400 text-white cursor-pointer'
                    : unlocked
                      ? 'bg-slate-900/70 border-white/10 text-slate-200 hover:border-white/30 cursor-pointer'
                      : 'bg-slate-950 border-slate-800 text-slate-500 cursor-not-allowed'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="flex items-center gap-2">
                    <span className="inline-block w-2.5 h-2.5" style={{ backgroundColor: spec.accentColor }} />
                    <span>{spec.name}</span>
                  </span>
                  <span className="font-mono-tabular text-[11px]">
                    {unlocked
                      ? `${spec.drivetrain} · ${Math.round(spec.mass)} kg · ${Math.round(spec.topSpeedMs * 3.6)} km/h`
                      : `Win ${spec.unlockWinsRequired} race${spec.unlockWinsRequired > 1 ? 's' : ''}`}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400 leading-snug">{spec.tagline}</p>
              </button>
            );
          })}
        </div>
      ))}
    </section>
  );
}
