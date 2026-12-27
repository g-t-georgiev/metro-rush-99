import { MODULAR_KIT_VARIANTS, ModularKitVariant } from '@metro/content';
import { DEFAULT_VEHICLE_TUNING, DetachablePartKey, VehicleTuning } from '@metro/sim/engine/physics';
import type { RimFinish, RimSpokeCount } from '../../engine/vehicleMesh';

export interface PaintSwatch {
  id: string;
  label: string;
  hex: string | null;
}

export const PAINT_SWATCHES: readonly PaintSwatch[] = [
  { id: 'stock', label: 'Factory', hex: null },
  { id: 'crimson', label: 'Crimson', hex: '#d92626' },
  { id: 'cobalt', label: 'Cobalt', hex: '#1d4ed8' },
  { id: 'taxi', label: 'Sunburst', hex: '#eab308' },
  { id: 'emerald', label: 'British', hex: '#15803d' },
  { id: 'graphite', label: 'Stealth', hex: '#262930' },
  { id: 'pearl', label: 'Pearl', hex: '#e8ecf2' },
  { id: 'tangerine', label: 'Sunset', hex: '#ea580c' },
];

export const RIM_FINISHES: ReadonlyArray<{ id: RimFinish; label: string; swatch: string }> = [
  { id: 'alloy', label: 'Alloy', swatch: '#cbd5e1' },
  { id: 'chrome', label: 'Chrome', swatch: '#f8fafc' },
  { id: 'gold', label: 'Gold', swatch: '#eab308' },
  { id: 'matte', label: 'Matte', swatch: '#334155' },
];

export const RIM_SPOKE_OPTIONS: readonly RimSpokeCount[] = [5, 7, 10];

export type GarageKitSelection = Record<DetachablePartKey, ModularKitVariant>;

export const DEFAULT_GARAGE_KITS: GarageKitSelection = {
  frontBumper: 'stock',
  rearBumper: 'stock',
  spoiler: 'stock',
  hood: 'stock',
};

function sanitizeKitVariant(v: unknown): ModularKitVariant {
  return typeof v === 'string' && (MODULAR_KIT_VARIANTS as readonly string[]).includes(v)
    ? (v as ModularKitVariant)
    : 'stock';
}

export interface GarageCustomization {
  paintHex: string | null;
  rimFinish: RimFinish;
  rimSpokes: RimSpokeCount;
  hasStripes: boolean;
  kits: GarageKitSelection;
  tuning: VehicleTuning;
}

const STORAGE_KEY = 'metro_rush_99_garage_v1';

export class GarageSettingsService {
  private byVehicle: Record<string, GarageCustomization> = {};

  constructor() {
    this.load();
  }

  public getFor(vehicleId: string): GarageCustomization {
    const existing = this.byVehicle[vehicleId];
    if (!existing) {
      return {
        paintHex: null,
        rimFinish: 'alloy',
        rimSpokes: 5,
        hasStripes: false,
        kits: { ...DEFAULT_GARAGE_KITS },
        tuning: { ...DEFAULT_VEHICLE_TUNING },
      };
    }
    const spokes: RimSpokeCount =
      existing.rimSpokes === 7 || existing.rimSpokes === 10 ? existing.rimSpokes : 5;
    return {
      paintHex: existing.paintHex ?? null,
      rimFinish: existing.rimFinish ?? 'alloy',
      rimSpokes: spokes,
      hasStripes: Boolean(existing.hasStripes),
      kits: {
        frontBumper: sanitizeKitVariant(existing.kits?.frontBumper),
        rearBumper: sanitizeKitVariant(existing.kits?.rearBumper),
        spoiler: sanitizeKitVariant(existing.kits?.spoiler),
        hood: sanitizeKitVariant(existing.kits?.hood),
      },
      tuning: { ...DEFAULT_VEHICLE_TUNING, ...existing.tuning },
    };
  }

  public setPaint(vehicleId: string, paintHex: string | null): GarageCustomization {
    const cur = this.getFor(vehicleId);
    const next: GarageCustomization = { ...cur, paintHex };
    this.byVehicle[vehicleId] = next;
    this.save();
    return next;
  }

  public setRimFinish(vehicleId: string, rimFinish: RimFinish): GarageCustomization {
    const cur = this.getFor(vehicleId);
    const next: GarageCustomization = { ...cur, rimFinish };
    this.byVehicle[vehicleId] = next;
    this.save();
    return next;
  }

  public setRimSpokes(vehicleId: string, rimSpokes: RimSpokeCount): GarageCustomization {
    const cur = this.getFor(vehicleId);
    const next: GarageCustomization = { ...cur, rimSpokes };
    this.byVehicle[vehicleId] = next;
    this.save();
    return next;
  }

  public setHasStripes(vehicleId: string, hasStripes: boolean): GarageCustomization {
    const cur = this.getFor(vehicleId);
    const next: GarageCustomization = { ...cur, hasStripes };
    this.byVehicle[vehicleId] = next;
    this.save();
    return next;
  }

  public setKitPart(vehicleId: string, slot: DetachablePartKey, variant: ModularKitVariant): GarageCustomization {
    const cur = this.getFor(vehicleId);
    const next: GarageCustomization = {
      ...cur,
      kits: { ...cur.kits, [slot]: sanitizeKitVariant(variant) },
    };
    this.byVehicle[vehicleId] = next;
    this.save();
    return next;
  }

  public setTuning(vehicleId: string, patch: Partial<VehicleTuning>): GarageCustomization {
    const cur = this.getFor(vehicleId);
    const next: GarageCustomization = {
      ...cur,
      tuning: { ...cur.tuning, ...patch },
    };
    this.byVehicle[vehicleId] = next;
    this.save();
    return next;
  }

  public resetTuning(vehicleId: string): GarageCustomization {
    const cur = this.getFor(vehicleId);
    const next: GarageCustomization = {
      ...cur,
      tuning: { ...DEFAULT_VEHICLE_TUNING },
    };
    this.byVehicle[vehicleId] = next;
    this.save();
    return next;
  }

  private load(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, GarageCustomization>;
      if (parsed && typeof parsed === 'object') {
        this.byVehicle = parsed;
      }
    } catch {
      // Ignore invalid local storage
    }
  }

  private save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.byVehicle));
    } catch {
      // Ignore storage quota errors
    }
  }
}
