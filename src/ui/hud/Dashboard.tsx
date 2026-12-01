import { healthColorClass } from '../format';
import { useTelemetry } from '../useTelemetry';

const RPM_SEGMENTS = 16;

/** Bottom-right 1999-style speedometer, tachometer and damage gauge. */
export function Dashboard() {
  const t = useTelemetry((s) => ({
    speedKmh: s.speedKmh,
    speedMph: s.speedMph,
    gear: s.gear,
    transmissionMode: s.transmissionMode,
    litSegments: Math.round(s.rpmNorm * RPM_SEGMENTS),
    health: s.health,
    propsSmashed: s.propsSmashed,
    totalProps: s.totalProps,
    airborne: s.airborne,
    isDrifting: s.isDrifting,
    surface: s.surface,
    topSpeedKmh: s.topSpeedKmh,
  }));
  const healthColor = healthColorClass(t.health);

  return (
    <div className="ml-auto bg-slate-950/80 backdrop-blur-sm border border-white/10 px-4 py-3 sm:px-5 sm:py-4 min-w-[235px] sm:min-w-[275px]">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <div className="font-display font-mono-tabular text-4xl sm:text-5xl font-bold leading-none text-white tracking-tight">
            {t.speedKmh}
          </div>
          <div className="mt-1 flex items-center gap-2 text-xs text-slate-400 font-mono-tabular">
            <span>KM/H</span>
            <span aria-hidden="true">/</span>
            <span>{t.speedMph} MPH</span>
          </div>
        </div>

        <div className="text-right">
          <div className="text-xs text-slate-400 font-mono-tabular">
            {t.transmissionMode === 'manual' ? 'Manual' : 'Auto'}
          </div>
          <div className="font-display font-mono-tabular text-2xl sm:text-3xl font-bold leading-none text-amber-400">
            {t.gear}
          </div>
        </div>
      </div>

      {/* Segmented RPM Bar */}
      <div className="mt-2.5 grid grid-cols-16 gap-1" aria-label="Engine RPM">
        {Array.from({ length: RPM_SEGMENTS }).map((_, idx) => {
          const active = idx < t.litSegments;
          const colorClass = idx >= 13 ? 'bg-red-500' : idx >= 10 ? 'bg-amber-400' : 'bg-emerald-400';
          return <div key={idx} className={`h-2 transition-colors ${active ? colorClass : 'bg-slate-800'}`} />;
        })}
      </div>

      {/* Damage / Integrity Bar */}
      <div className="mt-2.5 flex items-center gap-2 text-[11px] font-mono-tabular">
        <span className="text-slate-400 w-12 shrink-0">DMG</span>
        <div className="flex-1 h-1.5 bg-slate-800">
          <div className={`h-full transition-all ${healthColor}`} style={{ width: `${t.health}%` }} />
        </div>
        <span className="text-slate-200 w-9 text-right">{t.health}%</span>
      </div>

      <div className="mt-2 flex items-center justify-between text-xs font-mono-tabular">
        <span className="text-slate-300">
          Props: {t.propsSmashed}/{t.totalProps}
        </span>
        <span
          className={`font-semibold ${
            t.airborne
              ? 'text-cyan-400'
              : t.isDrifting
                ? 'text-amber-400'
                : t.surface === 'water'
                  ? 'text-sky-400'
                  : t.surface === 'grass'
                    ? 'text-emerald-400'
                    : 'text-slate-400'
          }`}
        >
          {t.airborne
            ? 'AIRBORNE'
            : t.isDrifting
              ? 'DRIFTING'
              : t.surface !== 'asphalt'
                ? t.surface.toUpperCase()
                : `MAX ${t.topSpeedKmh}`}
        </span>
      </div>
    </div>
  );
}

/** Small speed, gear and health readout for phones (shown with touch controls). */
export function CompactSpeedo() {
  const t = useTelemetry((s) => ({ speedKmh: s.speedKmh, gear: s.gear, health: s.health }));
  return (
    <div className="sm:hidden bg-slate-950/80 backdrop-blur-sm border border-white/10 px-2.5 py-1.5 text-right shrink-0 min-w-[78px]">
      <div className="font-display font-mono-tabular text-xl font-bold leading-none text-white">{t.speedKmh}</div>
      <div className="text-[10px] font-mono-tabular text-amber-400">KM/H · {t.gear}</div>
      <div className="mt-1 h-1 w-full bg-slate-800">
        <div className={`h-full ${healthColorClass(t.health)}`} style={{ width: `${t.health}%` }} />
      </div>
    </div>
  );
}

/** Tow countdown while the car is wrecked. */
export function DisabledNotice() {
  // Round to tenths so this re-renders only when the shown number changes.
  const seconds = useTelemetry((s) => Math.ceil(s.disabledTimer * 10) / 10);
  if (seconds <= 0) return null;
  return (
    <div className="self-center bg-red-950/90 border border-red-400 px-4 py-2 text-xs font-mono-tabular font-bold text-red-100">
      VEHICLE DISABLED — ROADSIDE REPAIR ({seconds.toFixed(1)}s)
    </div>
  );
}
