import { useEffect, useMemo, useRef, useState } from 'react';
import { CarClass, MODULAR_KIT_VARIANTS, ModularKitVariant } from '@metro/content';
import { clamp } from '@metro/sim/engine/math';
import { DEFAULT_VEHICLE_TUNING, DetachablePartKey, VehicleTuning } from '@metro/sim/engine/physics';
import {
  CAR_CLASS_LABELS,
  CAR_CLASS_ORDER,
  VEHICLE_ROSTER,
  VehicleArchetypeSpec,
} from '@metro/sim/game/vehicles';
import { Check, ChevronLeft, ChevronRight, Lock, Paintbrush, RotateCcw, Sliders, Unlock, Wrench } from 'lucide-react';
import { DEV_TOOLS } from '../../config/runtime';
import { LockNote } from './LockNote';
import { useGameWorld } from '../../hooks';
import { DEFAULT_GARAGE_KITS, PAINT_SWATCHES, RIM_FINISHES, RIM_SPOKE_OPTIONS } from '../../game/services/GarageSettings';
import { ShowroomRenderer } from '../../game/showroomRenderer';
import { useTelemetry } from '../useTelemetry';
import { getStage, toStage } from '../stage';

type ClassFilter = 'all' | CarClass;
type GarageSubTab = 'style' | 'tuning' | 'damage';
const KIT_SLOTS: ReadonlyArray<{ key: DetachablePartKey; label: string }> = [
  { key: 'frontBumper', label: 'Front Bumper' },
  { key: 'rearBumper', label: 'Rear Bumper' },
  { key: 'spoiler', label: 'Rear Spoiler' },
  { key: 'hood', label: 'Hood & Vent' },
];

function computeStatBars(spec: VehicleArchetypeSpec, tuning: VehicleTuning) {
  const topSpeed = clamp((spec.topSpeedMs * (1 + tuning.gearRatio * 0.48) - 24) / 36, 0.12, 1);
  const accel = clamp(((spec.engineForce * (1 - tuning.gearRatio * 0.42)) / spec.mass) / 15.5, 0.14, 1);
  const handling = clamp(
    ((spec.lateralGrip * (1 + tuning.driftGripBias * 0.65) - 6.5) / 8.5) * 0.65 +
      (spec.drivetrain === 'AWD' ? 0.25 : spec.drivetrain === 'RWD' ? 0.16 : 0.14),
    0.15,
    1,
  );
  const durability = clamp((spec.durability - 0.5) / 2.2, 0.15, 1);
  return { topSpeed, accel, handling, durability };
}

function zoneColor(deform: number, health: number): string {
  if (health <= 0) return '#ef4444';
  if (deform > 0.55) return '#ef4444';
  if (deform > 0.22) return '#f59e0b';
  if (deform > 0.04) return '#facc15';
  return '#10b981';
}

function engineZoneColor(engineHealth: number, engineHeat: number): string {
  if (engineHealth <= 30) return '#ef4444';
  if (engineHealth < 65 || engineHeat >= 0.72) return '#f59e0b';
  if (engineHealth < 96) return '#facc15';
  return '#10b981';
}

export function GaragePage() {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({
    missionWins: s.missionWins,
    unlockAll: s.unlockAll,
    menuLock: s.menuLock,
    vehicleId: s.vehicleId,
    health: s.health,
    engineHealth: s.engineHealth,
    engineHeat: s.engineHeat,
    deformLevels: s.deformLevels,
    garagePaintHex: s.garagePaintHex,
    garageRimFinish: s.garageRimFinish,
    garageRimSpokes: s.garageRimSpokes,
    garageHasStripes: s.garageHasStripes,
    garageKits: s.garageKits,
    garageTuning: s.garageTuning,
  }));

  const [classFilter, setClassFilter] = useState<ClassFilter>('all');
  const [subTab, setSubTab] = useState<GarageSubTab>('style');
  const [previewId, setPreviewId] = useState<string>(t.vehicleId);
  const [, setRevision] = useState(0);

  // Keep preview synchronized if external action (like a class race) swaps active vehicle.
  useEffect(() => {
    setPreviewId(t.vehicleId);
  }, [t.vehicleId]);

  useEffect(() => {
    world?.prewarmVehicle(previewId as VehicleArchetypeSpec['id']);
  }, [world, previewId]);

  const filteredCars = useMemo(
    () => (classFilter === 'all' ? VEHICLE_ROSTER : VEHICLE_ROSTER.filter((v) => v.carClass === classFilter)),
    [classFilter],
  );

  const previewSpec = useMemo(
    () => filteredCars.find((v) => v.id === previewId) ?? filteredCars[0] ?? VEHICLE_ROSTER[0],
    [filteredCars, previewId],
  );

  const previewIndex = filteredCars.findIndex((v) => v.id === previewSpec.id);
  const unlocked = t.unlockAll || t.missionWins >= previewSpec.unlockWinsRequired;
  const isActive = t.vehicleId === previewSpec.id;

  const custom = isActive
    ? {
        paintHex: t.garagePaintHex,
        rimFinish: t.garageRimFinish,
        rimSpokes: t.garageRimSpokes,
        hasStripes: t.garageHasStripes,
        kits: t.garageKits,
        tuning: t.garageTuning,
      }
    : (world?.garage.getFor(previewSpec.id) ?? {
        paintHex: null,
        rimFinish: 'alloy' as const,
        rimSpokes: 5 as const,
        hasStripes: false,
        kits: { ...DEFAULT_GARAGE_KITS },
        tuning: { ...DEFAULT_VEHICLE_TUNING },
      });

  const stats = computeStatBars(previewSpec, custom.tuning);
  const needsRepair =
    t.health < 100 ||
    t.engineHealth < 100 ||
    t.deformLevels.some((d) => d > 0.01);

  // 3D WebGL2 Warehouse Showroom Turntable lifecycle
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<ShowroomRenderer | null>(null);
  const stateRef = useRef({ previewSpec, custom, unlocked });
  stateRef.current = { previewSpec, custom, unlocked };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let sr: ShowroomRenderer;
    try {
      sr = new ShowroomRenderer(canvas);
    } catch {
      return;
    }
    rendererRef.current = sr;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const cur = stateRef.current;
      sr.setVehicle(
        cur.previewSpec,
        cur.custom.paintHex,
        cur.custom.rimFinish,
        cur.custom.rimSpokes,
        cur.custom.hasStripes,
        cur.custom.tuning.rideHeightOffset,
        cur.custom.kits,
      );
      sr.render(dt, !cur.unlocked);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      sr.dispose();
      rendererRef.current = null;
    };
  }, []);

  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({ active: false, lastX: 0, lastY: 0 });

  const cycleCar = (dir: -1 | 1) => {
    if (filteredCars.length === 0) return;
    const nextIdx = (previewIndex + dir + filteredCars.length) % filteredCars.length;
    setPreviewId(filteredCars[nextIdx].id);
  };

  const selectPreviewCar = () => {
    if (!unlocked || t.menuLock) return;
    world?.selectVehicle(previewSpec.id);
    rendererRef.current?.triggerBounce(-0.78);
  };

  return (
    <section className="grid grid-cols-1 stage-lg:grid-cols-[1.38fr_1fr] gap-4 stage-lg:h-full">
      {/* Left/Main Warehouse Stage & Vehicle Selector */}
      <div className="flex flex-col gap-3 min-w-0 stage-lg:h-full">
        {/* Top Status, Class Filter & Unlock All */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setClassFilter('all')}
              className={`px-2.5 py-1 border text-[11px] font-semibold cursor-pointer ${
                classFilter === 'all'
                  ? 'bg-cyan-500 border-cyan-400 text-slate-950'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
              }`}
            >
              All ({VEHICLE_ROSTER.length})
            </button>
            {CAR_CLASS_ORDER.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setClassFilter(c)}
                className={`px-2.5 py-1 border text-[11px] font-semibold cursor-pointer ${
                  classFilter === c
                    ? 'bg-cyan-500 border-cyan-400 text-slate-950'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:text-white'
                }`}
              >
                {CAR_CLASS_LABELS[c]}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-400 font-mono-tabular">
              Wins: <strong className="text-white">{t.missionWins}</strong>
            </span>
            {DEV_TOOLS && (
              <button
                type="button"
                onClick={() => {
                  world?.toggleUnlockAllGarage();
                  setRevision((r) => r + 1);
                }}
                className={`flex items-center gap-1 px-2 py-1 border text-[11px] cursor-pointer ${
                  t.unlockAll
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-white/30'
                }`}
              >
                {t.unlockAll ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                <span>{t.unlockAll ? 'All Unlocked' : 'Unlock All'}</span>
              </button>
            )}
          </div>
        </div>

        <LockNote />

        {/* Full Warehouse 3D WebGL2 Turntable Showroom */}
        <div className="relative border border-cyan-500/25 bg-slate-950 overflow-hidden select-none flex flex-col stage-lg:flex-1 stage-lg:min-h-[340px]">
          <canvas
            ref={canvasRef}
            className="block w-full h-[260px] stage-sm:h-[330px] stage-lg:flex-1 stage-lg:min-h-[280px] cursor-grab active:cursor-grabbing touch-none"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              const at = toStage(getStage(), e.clientX, e.clientY);
              dragRef.current = { active: true, lastX: at.x, lastY: at.y };
              if (rendererRef.current) rendererRef.current.autoSpin = false;
            }}
            onPointerMove={(e) => {
              if (!dragRef.current.active || !rendererRef.current) return;
              const at = toStage(getStage(), e.clientX, e.clientY);
              const dx = at.x - dragRef.current.lastX;
              const dy = at.y - dragRef.current.lastY;
              dragRef.current.lastX = at.x;
              dragRef.current.lastY = at.y;
              rendererRef.current.yawRad -= dx * 0.012;
              rendererRef.current.pitchRad = clamp(rendererRef.current.pitchRad + dy * 0.008, 0.06, 0.85);
            }}
            onPointerUp={() => {
              dragRef.current.active = false;
              if (rendererRef.current) rendererRef.current.autoSpin = true;
            }}
          />

          {/* Top-left Car Identity & Class Badge */}
          <div className="pointer-events-none absolute top-3 left-3.5 right-3.5 flex items-start justify-between">
            <div>
              <div className="flex items-center gap-1.5">
                <span className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider bg-cyan-500/20 border border-cyan-400/50 text-cyan-300">
                  {CAR_CLASS_LABELS[previewSpec.carClass]}
                </span>
                <span className="px-1.5 py-0.5 text-[10px] font-mono-tabular bg-slate-900/90 border border-white/15 text-slate-300">
                  {previewSpec.drivetrain}
                </span>
                {previewSpec.policeImmune && (
                  <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-sky-500/20 border border-sky-400/50 text-sky-300">
                    PURSUIT UNIT
                  </span>
                )}
              </div>
              <h3 className="mt-1 text-lg stage-sm:text-xl font-display font-bold text-white drop-shadow">{previewSpec.name}</h3>
            </div>
            <span className="font-mono-tabular text-[11px] text-slate-300 bg-slate-900/85 px-2 py-0.5 border border-white/15">
              {previewIndex + 1} / {filteredCars.length}
            </span>
          </div>

          {/* Left / Right Cycle Controls */}
          <button
            type="button"
            onClick={() => cycleCar(-1)}
            aria-label="Previous car"
            className="absolute left-2.5 top-1/2 -translate-y-1/2 p-2 bg-slate-900/85 hover:bg-cyan-500 hover:text-slate-950 border border-white/15 text-slate-200 cursor-pointer transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => cycleCar(1)}
            aria-label="Next car"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-2 bg-slate-900/85 hover:bg-cyan-500 hover:text-slate-950 border border-white/15 text-slate-200 cursor-pointer transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          {/* Bottom Showroom Select Bar */}
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-900/95 border-t border-white/10">
            <div className="min-w-0">
              <p className="text-xs text-slate-200 truncate">{previewSpec.tagline}</p>
              <p className="text-[11px] font-mono-tabular text-slate-400">
                {Math.round(previewSpec.mass)} kg ·{' '}
                {Math.round(previewSpec.topSpeedMs * (1 + custom.tuning.gearRatio * 0.48) * 3.6)} km/h · Drag to orbit 360°
              </p>
            </div>
            {unlocked ? (
              <button
                type="button"
                onClick={selectPreviewCar}
                disabled={!isActive && t.menuLock !== null}
                className={`shrink-0 flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold border cursor-pointer transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  isActive
                    ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                    : 'bg-cyan-500 border-cyan-400 text-slate-950 hover:bg-cyan-400'
                }`}
              >
                {isActive && <Check className="w-3.5 h-3.5" />}
                <span>{isActive ? 'EQUIPPED' : 'SELECT CAR'}</span>
              </button>
            ) : (
              <div className="shrink-0 flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-950 border border-slate-700 text-slate-400">
                <Lock className="w-3.5 h-3.5" />
                <span>Win {previewSpec.unlockWinsRequired}</span>
              </div>
            )}
          </div>
        </div>

        {/* Vehicle Strip + Normalized Stats */}
        <div className="space-y-2.5">
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {filteredCars.map((spec) => {
              const carUnlocked = t.unlockAll || t.missionWins >= spec.unlockWinsRequired;
              const selected = spec.id === previewSpec.id;
              const active = spec.id === t.vehicleId;
              return (
                <button
                  key={spec.id}
                  type="button"
                  onMouseEnter={() => world?.prewarmVehicle(spec.id)}
                  onClick={() => setPreviewId(spec.id)}
                  className={`shrink-0 px-2.5 py-1.5 text-[11px] border flex items-center gap-1.5 cursor-pointer ${
                    selected
                      ? 'bg-cyan-500/20 border-cyan-400 text-white'
                      : carUnlocked
                        ? 'bg-slate-900/70 border-white/10 text-slate-300 hover:border-white/30'
                        : 'bg-slate-950 border-slate-800 text-slate-500'
                  }`}
                >
                  <span className="w-2.5 h-2.5 inline-block border border-white/20" style={{ backgroundColor: spec.accentColor }} />
                  <span className="truncate max-w-[115px]">{spec.name}</span>
                  {active && <span className="text-[9px] text-emerald-400 font-bold">●</span>}
                  {!carUnlocked && <Lock className="w-2.5 h-2.5" />}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 stage-sm:grid-cols-4 gap-3 p-2.5 bg-slate-900/75 border border-white/10 text-[11px]">
            {[
              { label: 'TOP SPEED', value: stats.topSpeed, color: 'bg-amber-400' },
              { label: 'ACCEL', value: stats.accel, color: 'bg-cyan-400' },
              { label: 'HANDLING', value: stats.handling, color: 'bg-emerald-400' },
              { label: 'DURABILITY', value: stats.durability, color: 'bg-rose-400' },
            ].map((bar) => (
              <div key={bar.label}>
                <div className="flex justify-between font-mono-tabular text-[10px] text-slate-300 mb-1">
                  <span>{bar.label}</span>
                  <span>{Math.round(bar.value * 100)}</span>
                </div>
                <div className="h-1.5 bg-slate-800 overflow-hidden">
                  <div className={`h-full ${bar.color} transition-all`} style={{ width: `${Math.round(bar.value * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Right Workbench Column: Paint & Parts | Tuning Bay | 5-Zone Repair Shop */}
      <div className="flex flex-col gap-3 min-w-0">
        <div className="grid grid-cols-3 border border-white/10 text-xs font-medium">
          {[
            { id: 'style' as const, label: 'Paint & Parts', Icon: Paintbrush, alert: false },
            { id: 'tuning' as const, label: 'Tuning Bay', Icon: Sliders, alert: false },
            { id: 'damage' as const, label: 'Repair Bay', Icon: Wrench, alert: needsRepair },
          ].map(({ id, label, Icon, alert }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`flex items-center justify-center gap-1.5 py-2.5 border-b-2 cursor-pointer ${
                subTab === id
                  ? 'border-cyan-400 text-cyan-300 bg-slate-900'
                  : 'border-transparent text-slate-400 hover:text-white bg-slate-950/60'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
              {alert && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />}
            </button>
          ))}
        </div>

        {subTab === 'style' && (
          <div className="space-y-4 p-3.5 bg-slate-900/65 border border-white/10">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-400 mb-2">
                Body Paint Finish
              </div>
              <div className="grid grid-cols-2 stage-sm:grid-cols-4 stage-lg:grid-cols-2 gap-1.5">
                {PAINT_SWATCHES.map((sw) => {
                  const chosen = custom.paintHex === sw.hex;
                  return (
                    <button
                      key={sw.id}
                      type="button"
                      onClick={() => {
                        world?.setVehiclePaint(sw.hex, previewSpec.id);
                        setRevision((r) => r + 1);
                      }}
                      className={`flex items-center gap-2 px-2.5 py-1.5 border text-xs cursor-pointer ${
                        chosen
                          ? 'border-cyan-400 bg-cyan-500/15 text-white'
                          : 'border-white/10 bg-slate-950 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      <span
                        className="w-3.5 h-3.5 shrink-0 border border-white/30"
                        style={{ backgroundColor: sw.hex ?? previewSpec.accentColor }}
                      />
                      <span className="truncate">{sw.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-400 mb-2">
                Body Livery &amp; Racing Stripes
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { value: false, label: 'Stock Clean' },
                  { value: true, label: 'Twin Racing Stripes' },
                ].map((opt) => {
                  const chosen = custom.hasStripes === opt.value;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => {
                        world?.setVehicleHasStripes(opt.value, previewSpec.id);
                        setRevision((r) => r + 1);
                      }}
                      className={`px-2.5 py-2 border text-xs font-medium cursor-pointer ${
                        chosen
                          ? 'border-cyan-400 bg-cyan-500/15 text-white'
                          : 'border-white/10 bg-slate-950 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-400 mb-2">
                Wheel Spoke Pattern
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {RIM_SPOKE_OPTIONS.map((spokes) => {
                  const chosen = custom.rimSpokes === spokes;
                  return (
                    <button
                      key={spokes}
                      type="button"
                      onClick={() => {
                        world?.setVehicleRimSpokes(spokes, previewSpec.id);
                        setRevision((r) => r + 1);
                      }}
                      className={`px-2 py-2 border text-xs font-mono-tabular cursor-pointer ${
                        chosen
                          ? 'border-cyan-400 bg-cyan-500/15 text-white font-semibold'
                          : 'border-white/10 bg-slate-950 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      {spokes}-Spoke
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-400 mb-2">
                Rim &amp; Caliper Finish
              </div>
              <div className="grid grid-cols-2 stage-sm:grid-cols-4 stage-lg:grid-cols-2 gap-1.5">
                {RIM_FINISHES.map((rim) => {
                  const chosen = custom.rimFinish === rim.id;
                  return (
                    <button
                      key={rim.id}
                      type="button"
                      onClick={() => {
                        world?.setVehicleRimFinish(rim.id, previewSpec.id);
                        setRevision((r) => r + 1);
                      }}
                      className={`flex items-center gap-2 px-2.5 py-1.5 border text-xs cursor-pointer ${
                        chosen
                          ? 'border-cyan-400 bg-cyan-500/15 text-white'
                          : 'border-white/10 bg-slate-950 text-slate-300 hover:border-white/25'
                      }`}
                    >
                      <span className="w-3.5 h-3.5 shrink-0 border border-white/30" style={{ backgroundColor: rim.swatch }} />
                      <span>{rim.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-cyan-400 mb-2">
                Modular Aero &amp; Body Kits
              </div>
              <div className="space-y-2">
                {KIT_SLOTS.map(({ key, label }) => (
                  <div key={key}>
                    <div className="text-[11px] text-slate-400 mb-1">{label}</div>
                    <div className="grid grid-cols-4 gap-1">
                      {MODULAR_KIT_VARIANTS.map((variant: ModularKitVariant) => {
                        const chosen = custom.kits[key] === variant;
                        return (
                          <button
                            key={variant}
                            type="button"
                            onClick={() => {
                              world?.setVehicleKit(key, variant, previewSpec.id);
                              setRevision((r) => r + 1);
                            }}
                            className={`px-1.5 py-1 border text-[11px] capitalize cursor-pointer ${
                              chosen
                                ? 'border-cyan-400 bg-cyan-500/15 text-white font-semibold'
                                : 'border-white/10 bg-slate-950 text-slate-300 hover:border-white/25'
                            }`}
                          >
                            {variant}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {subTab === 'tuning' && (
          <div className="space-y-3 p-3.5 bg-slate-900/65 border border-white/10 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-cyan-400">
                Performance &amp; Chassis Setup
              </span>
              <button
                type="button"
                onClick={() => {
                  world?.resetVehicleTuning(previewSpec.id);
                  rendererRef.current?.triggerBounce(-0.6);
                  setRevision((r) => r + 1);
                }}
                className="flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-700 bg-slate-950 text-slate-300 hover:border-cyan-400 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Stock</span>
              </button>
            </div>
            {[
              {
                key: 'gearRatio' as const,
                label: 'Final Drive Ratio (Accel <-> Top Speed)',
                min: -0.25,
                max: 0.25,
                step: 0.02,
                bounce: false,
                fmt: (v: number) => `${(3.8 - v * 2.4).toFixed(2)}`,
              },
              {
                key: 'suspensionStiffness' as const,
                label: 'Suspension Stiffness',
                min: 0.75,
                max: 1.35,
                step: 0.05,
                bounce: true,
                fmt: (v: number) => `${Math.round(((v - 0.75) / 0.6) * 100)}%`,
              },
              {
                key: 'rideHeightOffset' as const,
                label: 'Ride Height',
                min: -0.08,
                max: 0.1,
                step: 0.01,
                bounce: true,
                fmt: (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 350)} mm`,
              },
              {
                key: 'driftGripBias' as const,
                label: 'Drift <-> Grip Balance',
                min: -0.25,
                max: 0.25,
                step: 0.02,
                bounce: false,
                fmt: (v: number) => `${Math.round(((v + 0.25) / 0.5) * 100)}% ${v < -0.04 ? '(Drift)' : v > 0.04 ? '(Grip)' : '(Balanced)'}`,
              },
              {
                key: 'brakeBalance' as const,
                label: 'Brake Force',
                min: 0.8,
                max: 1.3,
                step: 0.05,
                bounce: false,
                fmt: (v: number) => `${Math.round(v * 100)}%`,
              },
            ].map((s) => (
              <label key={s.key} className="block">
                <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                  <span>{s.label}</span>
                  <span className="font-mono-tabular text-cyan-300">{s.fmt(custom.tuning[s.key])}</span>
                </div>
                <input
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={custom.tuning[s.key]}
                  onChange={(e) => {
                    world?.setVehicleTuning({ [s.key]: Number(e.target.value) }, previewSpec.id);
                    if (s.bounce) rendererRef.current?.triggerBounce(-0.55);
                    setRevision((r) => r + 1);
                  }}
                  className="w-full accent-cyan-400"
                />
              </label>
            ))}
          </div>
        )}

        {subTab === 'damage' && (
          <div className="p-3.5 bg-slate-900/65 border border-white/10 space-y-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold uppercase tracking-wider text-cyan-400">
                5-Zone Inspection &amp; Repair Bay
              </span>
              <span className="font-mono-tabular text-slate-300">
                Overall {Math.min(t.health, t.engineHealth)}%
              </span>
            </div>

            <div className="flex items-center gap-4">
              {/* Top-down 5-Zone SVG Chassis + Engine Schematic */}
              <svg viewBox="0 0 120 168" className="w-28 h-36 shrink-0 bg-slate-950 border border-white/10 p-1">
                {/* 1. Front Bumper / Nose (deformLevels[0]) */}
                <path
                  d="M28,14 Q60,4 92,14 L88,40 L32,40 Z"
                  fill={zoneColor(t.deformLevels[0], t.health)}
                  fillOpacity={0.35}
                  stroke={zoneColor(t.deformLevels[0], t.health)}
                  strokeWidth="2"
                />
                {/* 2. Engine Bay (engineHealth + engineHeat) */}
                <rect
                  x="36"
                  y="42"
                  width="48"
                  height="26"
                  rx="3"
                  fill={engineZoneColor(t.engineHealth, t.engineHeat)}
                  fillOpacity={0.38}
                  stroke={engineZoneColor(t.engineHealth, t.engineHeat)}
                  strokeWidth="2"
                />
                <text x="60" y="59" textAnchor="middle" fill="#e2e8f0" fontSize="9" fontWeight="bold">
                  ENG {t.engineHealth}%
                </text>
                {/* 3. Left Flank (deformLevels[2]) */}
                <rect
                  x="16"
                  y="44"
                  width="17"
                  height="74"
                  rx="3"
                  fill={zoneColor(t.deformLevels[2], t.health)}
                  fillOpacity={0.35}
                  stroke={zoneColor(t.deformLevels[2], t.health)}
                  strokeWidth="2"
                />
                {/* 4. Right Flank (deformLevels[3]) */}
                <rect
                  x="87"
                  y="44"
                  width="17"
                  height="74"
                  rx="3"
                  fill={zoneColor(t.deformLevels[3], t.health)}
                  fillOpacity={0.35}
                  stroke={zoneColor(t.deformLevels[3], t.health)}
                  strokeWidth="2"
                />
                {/* Cabin Frame */}
                <rect
                  x="38"
                  y="72"
                  width="44"
                  height="44"
                  rx="4"
                  fill={zoneColor(0, t.health)}
                  fillOpacity={0.18}
                  stroke={zoneColor(0, t.health)}
                  strokeWidth="1.5"
                />
                <text x="60" y="98" textAnchor="middle" fill="#cbd5e1" fontSize="9" fontWeight="bold">
                  {t.health}%
                </text>
                {/* 5. Rear Bumper / Trunk (deformLevels[1]) */}
                <path
                  d="M32,122 L88,122 L92,150 Q60,158 28,150 Z"
                  fill={zoneColor(t.deformLevels[1], t.health)}
                  fillOpacity={0.35}
                  stroke={zoneColor(t.deformLevels[1], t.health)}
                  strokeWidth="2"
                />
              </svg>

              <div className="flex-1 space-y-2 text-xs">
                {[
                  { label: 'Front', pct: Math.round((1 - t.deformLevels[0]) * 100), col: zoneColor(t.deformLevels[0], t.health) },
                  { label: 'Left', pct: Math.round((1 - t.deformLevels[2]) * 100), col: zoneColor(t.deformLevels[2], t.health) },
                  {
                    label: t.engineHeat > 0.72 ? `Engine (${Math.round(t.engineHeat * 100)}% temp)` : 'Engine',
                    pct: t.engineHealth,
                    col: engineZoneColor(t.engineHealth, t.engineHeat),
                  },
                  { label: 'Right', pct: Math.round((1 - t.deformLevels[3]) * 100), col: zoneColor(t.deformLevels[3], t.health) },
                  { label: 'Rear', pct: Math.round((1 - t.deformLevels[1]) * 100), col: zoneColor(t.deformLevels[1], t.health) },
                ].map((q) => (
                  <div key={q.label} className="flex items-center justify-between font-mono-tabular">
                    <span className="text-slate-300">{q.label}</span>
                    <span style={{ color: q.col }}>{q.pct}%</span>
                  </div>
                ))}
                <button
                  type="button"
                  disabled={t.menuLock !== null}
                  onClick={() => {
                    world?.repairVehicle();
                    rendererRef.current?.triggerBounce(-0.85);
                  }}
                  className="w-full mt-2 py-2.5 px-3 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                >
                  REPAIR ALL DAMAGE
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
