import type { VehicleTuning } from '@metro/sim/engine/physics';
import { RotateCcw } from 'lucide-react';
import { useGameWorld } from '../../../hooks';
import { Choice } from './parts';

interface Setting {
  key: 'gearRatio' | 'suspensionStiffness' | 'rideHeightOffset' | 'driftGripBias' | 'brakeBalance';
  label: string;
  /** What the slider's two ends give. */
  ends: readonly [string, string];
  min: number;
  max: number;
  step: number;
  /** The car on the turntable bounces when it is moved. */
  bounce?: boolean;
  words: (v: number) => string;
}

const SETTINGS: readonly Setting[] = [
  { key: 'gearRatio', label: 'Gearing', ends: ['Quicker off the line', 'Higher top speed'], min: -0.25, max: 0.25, step: 0.02, words: (v) => (3.8 - v * 2.4).toFixed(2) },
  { key: 'suspensionStiffness', label: 'Suspension', ends: ['Soft', 'Stiff'], min: 0.75, max: 1.35, step: 0.05, bounce: true, words: (v) => `${Math.round(((v - 0.75) / 0.6) * 100)}%` },
  { key: 'rideHeightOffset', label: 'Ride height', ends: ['Low', 'High'], min: -0.08, max: 0.1, step: 0.01, bounce: true, words: (v) => `${v > 0 ? '+' : ''}${Math.round(v * 350)} mm` },
  { key: 'driftGripBias', label: 'Tires', ends: ['Drift', 'Grip'], min: -0.25, max: 0.25, step: 0.02, words: (v) => (v < -0.04 ? 'More drift' : v > 0.04 ? 'More grip' : 'Balanced') },
  { key: 'brakeBalance', label: 'Brakes', ends: ['Gentle', 'Hard'], min: 0.8, max: 1.3, step: 0.05, words: (v) => `${Math.round(v * 100)}%` },
];

/** How the car drives: five sliders and a way back to how it came. */
export function TuningTab({ carId, tuning, onChanged, onBounce }: { carId: string; tuning: VehicleTuning; onChanged: () => void; onBounce: (push: number) => void }) {
  const world = useGameWorld();
  return (
    <div className="space-y-5">
      {SETTINGS.map((s) => (
        <label key={s.key} className="block text-base">
          <span className="flex items-baseline justify-between gap-3">
            <span className="font-semibold text-white">{s.label}</span>
            <span className="text-[#ffc02e]">{s.words(tuning[s.key])}</span>
          </span>
          <input
            type="range"
            min={s.min}
            max={s.max}
            step={s.step}
            value={tuning[s.key]}
            onChange={(e) => {
              world?.setVehicleTuning({ [s.key]: Number(e.target.value) }, carId);
              if (s.bounce) onBounce(-0.55);
              onChanged();
            }}
            className="hud-slider my-1 w-full"
            style={{ ['--done' as string]: `${((tuning[s.key] - s.min) / (s.max - s.min)) * 100}%` }}
          />
          <span className="flex justify-between text-sm text-slate-400">
            <span>{s.ends[0]}</span>
            <span>{s.ends[1]}</span>
          </span>
        </label>
      ))}
      <Choice
        chosen={false}
        onClick={() => {
          world?.resetVehicleTuning(carId);
          onBounce(-0.6);
          onChanged();
        }}
        className="flex w-full items-center justify-center gap-2"
      >
        <RotateCcw className="h-4 w-4" /> Back to standard
      </Choice>
    </div>
  );
}
