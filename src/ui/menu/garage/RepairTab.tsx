import { useGameWorld } from '../../../hooks';
import { useTelemetry } from '../../useTelemetry';

const FINE = '#34d399';
const WORN = '#ffc02e';
const HURT = '#fb923c';
const BROKEN = '#f87171';

/** The color of a part by how dented it is, 0..1. */
export function dentColor(dent: number, health: number): string {
  if (health <= 0 || dent > 0.55) return BROKEN;
  if (dent > 0.22) return HURT;
  return dent > 0.04 ? WORN : FINE;
}

export function engineColor(health: number, heat: number): string {
  if (health <= 30) return BROKEN;
  if (health < 65 || heat >= 0.72) return HURT;
  return health < 96 ? WORN : FINE;
}

/** The car you drive seen from above, each part in the color of its damage, and the one button that mends it all. */
export function RepairTab({ onBounce }: { onBounce: (push: number) => void }) {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({ health: s.health, engine: s.engineHealth, heat: s.engineHeat, dents: s.deformLevels, locked: s.menuLock !== null, name: s.vehicleName }));
  const [front, rear, left, right] = t.dents;
  const parts = [
    { label: 'Front', whole: 1 - front, color: dentColor(front, t.health) },
    { label: 'Rear', whole: 1 - rear, color: dentColor(rear, t.health) },
    { label: 'Left', whole: 1 - left, color: dentColor(left, t.health) },
    { label: 'Right', whole: 1 - right, color: dentColor(right, t.health) },
    { label: t.heat > 0.72 ? 'Engine (hot)' : 'Engine', whole: t.engine / 100, color: engineColor(t.engine, t.heat) },
  ];
  const whole = Math.min(t.health, t.engine);
  const mended = whole >= 100 && t.dents.every((d) => d <= 0.01);
  const panel = (color: string) => ({ fill: color, fillOpacity: 0.35, stroke: color, strokeWidth: 2 });
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-6">
        <svg viewBox="0 0 120 168" className="h-44 shrink-0" role="img" aria-label={`Damage of the ${t.name}`}>
          <path d="M28,14 Q60,4 92,14 L88,40 L32,40 Z" {...panel(parts[0].color)} />
          <rect x="36" y="42" width="48" height="26" rx="3" {...panel(parts[4].color)} />
          <rect x="16" y="44" width="17" height="74" rx="3" {...panel(parts[2].color)} />
          <rect x="87" y="44" width="17" height="74" rx="3" {...panel(parts[3].color)} />
          <rect x="38" y="72" width="44" height="44" rx="4" {...panel(dentColor(0, t.health))} />
          <path d="M32,122 L88,122 L92,150 Q60,158 28,150 Z" {...panel(parts[1].color)} />
        </svg>
        <dl className="min-w-0 flex-1 space-y-1 text-base">
          <div className="mb-2 truncate text-lg font-bold">
            {t.name}: {whole}%
          </div>
          {parts.map((p) => (
            <div key={p.label} className="flex justify-between gap-3">
              <dt className="text-slate-300">{p.label}</dt>
              <dd className="font-semibold" style={{ color: p.color }}>
                {Math.round(p.whole * 100)}%
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <button
        type="button"
        disabled={t.locked || mended}
        onClick={() => {
          world?.repairVehicle();
          onBounce(-0.85);
        }}
        className="min-h-12 w-full cursor-pointer rounded-full bg-[#ffc02e] px-5 text-lg font-bold text-[#0b0e11] hover:bg-[#ffd15c] disabled:cursor-not-allowed disabled:opacity-40"
      >
        {mended ? 'Nothing to repair' : 'Repair everything'}
      </button>
    </div>
  );
}
