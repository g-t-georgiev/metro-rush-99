import { clamp } from '@metro/sim/engine/math';
import type { VehicleTuning } from '@metro/sim/engine/physics';
import type { VehicleArchetypeSpec } from '@metro/sim/game/vehicles';

/** A car's strengths with its tuning, each 0..1, for the bars. */
export function carStats(spec: VehicleArchetypeSpec, tuning: VehicleTuning): ReadonlyArray<{ label: string; value: number }> {
  const drive = spec.drivetrain === 'AWD' ? 0.25 : spec.drivetrain === 'RWD' ? 0.16 : 0.14;
  return [
    { label: 'Top speed', value: clamp((spec.topSpeedMs * (1 + tuning.gearRatio * 0.48) - 24) / 36, 0.12, 1) },
    { label: 'Acceleration', value: clamp(((spec.engineForce * (1 - tuning.gearRatio * 0.42)) / spec.mass) / 15.5, 0.14, 1) },
    { label: 'Handling', value: clamp(((spec.lateralGrip * (1 + tuning.driftGripBias * 0.65) - 6.5) / 8.5) * 0.65 + drive, 0.15, 1) },
    { label: 'Toughness', value: clamp((spec.durability - 0.5) / 2.2, 0.15, 1) },
  ];
}

export const topSpeedKmh = (spec: VehicleArchetypeSpec, tuning: VehicleTuning): number => Math.round(spec.topSpeedMs * (1 + tuning.gearRatio * 0.48) * 3.6);
