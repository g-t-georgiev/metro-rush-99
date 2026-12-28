import { MODULAR_KIT_VARIANTS } from '@metro/content';
import type { DetachablePartKey } from '@metro/sim/engine/physics';
import type { VehicleArchetypeSpec } from '@metro/sim/game/vehicles';
import { type GarageCustomization, PAINT_SWATCHES, RIM_FINISHES, RIM_SPOKE_OPTIONS } from '../../../game/services/GarageSettings';
import { useGameWorld } from '../../../hooks';
import { Choice, Group, Swatch } from './parts';

const KIT_SLOTS: ReadonlyArray<{ key: DetachablePartKey; label: string }> = [
  { key: 'frontBumper', label: 'Front bumper' },
  { key: 'rearBumper', label: 'Rear bumper' },
  { key: 'spoiler', label: 'Spoiler' },
  { key: 'hood', label: 'Hood' },
];

/** Paint, stripes, wheels and body parts. */
export function StyleTab({ spec, look, onChanged }: { spec: VehicleArchetypeSpec; look: GarageCustomization; onChanged: () => void }) {
  const world = useGameWorld();
  const change = (apply: () => void) => () => {
    apply();
    onChanged();
  };
  return (
    <div className="space-y-5">
      <Group title="Paint" value={PAINT_SWATCHES.find((p) => p.hex === look.paintHex)?.label}>
        <div className="flex flex-wrap gap-2.5">
          {PAINT_SWATCHES.map((p) => (
            <Swatch key={p.id} color={p.hex ?? spec.accentColor} label={p.label} chosen={look.paintHex === p.hex} onClick={change(() => world?.setVehiclePaint(p.hex, spec.id))} />
          ))}
        </div>
      </Group>
      <Group title="Racing stripes">
        <div className="grid grid-cols-2 gap-2">
          {[false, true].map((on) => (
            <Choice key={String(on)} chosen={look.hasStripes === on} onClick={change(() => world?.setVehicleHasStripes(on, spec.id))}>
              {on ? 'Two stripes' : 'None'}
            </Choice>
          ))}
        </div>
      </Group>
      <Group title="Rims" value={RIM_FINISHES.find((r) => r.id === look.rimFinish)?.label}>
        <div className="flex flex-wrap items-center gap-2.5">
          {RIM_FINISHES.map((r) => (
            <Swatch key={r.id} color={r.swatch} label={r.label} chosen={look.rimFinish === r.id} onClick={change(() => world?.setVehicleRimFinish(r.id, spec.id))} />
          ))}
          <div className="ml-auto flex gap-2">
            {RIM_SPOKE_OPTIONS.map((n) => (
              <Choice key={n} chosen={look.rimSpokes === n} onClick={change(() => world?.setVehicleRimSpokes(n, spec.id))}>
                {n} spokes
              </Choice>
            ))}
          </div>
        </div>
      </Group>
      {KIT_SLOTS.map(({ key, label }) => (
        <Group key={key} title={label}>
          <div className="grid grid-cols-4 gap-2">
            {MODULAR_KIT_VARIANTS.map((variant) => (
              <Choice key={variant} chosen={look.kits[key] === variant} onClick={change(() => world?.setVehicleKit(key, variant, spec.id))} className="truncate px-1 capitalize">
                {variant}
              </Choice>
            ))}
          </div>
        </Group>
      ))}
    </div>
  );
}
