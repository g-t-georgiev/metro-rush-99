import { useEffect, useMemo, useRef, useState } from 'react';
import type { CarClass } from '@metro/content';
import { DEFAULT_VEHICLE_TUNING } from '@metro/sim/engine/physics';
import { CAR_CLASS_LABELS, CAR_CLASS_ORDER, VEHICLE_ROSTER, type VehicleArchetypeSpec } from '@metro/sim/game/vehicles';
import { ChevronLeft, ChevronRight, Lock, Unlock } from 'lucide-react';
import { DEV_TOOLS } from '../../../config/runtime';
import { DEFAULT_GARAGE_KITS, type GarageCustomization } from '../../../game/services/GarageSettings';
import type { ShowroomRenderer } from '../../../game/showroomRenderer';
import { useGameWorld } from '../../../hooks';
import { useTelemetry } from '../../useTelemetry';
import { LockNote } from '../LockNote';
import { carStats, topSpeedKmh } from './carStats';
import { Choice } from './parts';
import { RepairTab } from './RepairTab';
import { ShowroomView } from './ShowroomView';
import { StyleTab } from './StyleTab';
import { TuningTab } from './TuningTab';

type Tab = 'style' | 'tuning' | 'repair';
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'style', label: 'Style' },
  { id: 'tuning', label: 'Tuning' },
  { id: 'repair', label: 'Repair' },
];

/** The cars: the chosen one on its turntable, all of them in a row under it, and beside it what can be done to it. */
export function GaragePage() {
  const world = useGameWorld();
  const t = useTelemetry((s) => ({
    wins: s.missionWins,
    unlockAll: s.unlockAll,
    menuLock: s.menuLock,
    vehicleId: s.vehicleId,
    damaged: s.health < 100 || s.engineHealth < 100 || s.deformLevels.some((d) => d > 0.01),
    paintHex: s.garagePaintHex,
    rimFinish: s.garageRimFinish,
    rimSpokes: s.garageRimSpokes,
    hasStripes: s.garageHasStripes,
    kits: s.garageKits,
    tuning: s.garageTuning,
  }));
  const [carClass, setCarClass] = useState<'all' | CarClass>('all');
  const [tab, setTab] = useState<Tab>('style');
  const [previewId, setPreviewId] = useState<string>(t.vehicleId);
  const [, setRevision] = useState(0);
  const redraw = () => setRevision((r) => r + 1);
  const showroom = useRef<ShowroomRenderer | null>(null);
  const bounce = (push: number) => showroom.current?.triggerBounce(push);

  // A class race, say, puts the player in another car.
  useEffect(() => setPreviewId(t.vehicleId), [t.vehicleId]);
  useEffect(() => {
    world?.prewarmVehicle(previewId as VehicleArchetypeSpec['id']);
  }, [world, previewId]);

  const cars = useMemo(() => (carClass === 'all' ? VEHICLE_ROSTER : VEHICLE_ROSTER.filter((v) => v.carClass === carClass)), [carClass]);
  const spec = cars.find((v) => v.id === previewId) ?? cars[0] ?? VEHICLE_ROSTER[0];
  const isUnlocked = (car: VehicleArchetypeSpec) => t.unlockAll || t.wins >= car.unlockWinsRequired;
  const unlocked = isUnlocked(spec);
  const driven = t.vehicleId === spec.id;
  const look: GarageCustomization = driven
    ? t
    : (world?.garage.getFor(spec.id) ?? { paintHex: null, rimFinish: 'alloy', rimSpokes: 5, hasStripes: false, kits: DEFAULT_GARAGE_KITS, tuning: DEFAULT_VEHICLE_TUNING });

  const browse = (by: 1 | -1) => setPreviewId(cars[(cars.findIndex((v) => v.id === spec.id) + by + cars.length) % cars.length].id);
  const missing = spec.unlockWinsRequired - t.wins;

  return (
    <section className="grid grid-cols-1 gap-x-8 gap-y-5 pb-4 font-hud stage-sm:grid-cols-[1.3fr_1fr]">
      <div className="min-w-0 space-y-3">
        <LockNote />
        <div className="relative overflow-hidden rounded-2xl">
          <ShowroomView car={{ spec, look, unlocked }} renderer={showroom} className="aspect-[2/1] max-h-[46cqh] min-h-[180px]" />
          <div className="hud-text pointer-events-none absolute left-4 right-4 top-3">
            <h2 className="truncate text-2xl font-bold stage-md:text-4xl">{spec.name}</h2>
            <p className="truncate text-base stage-md:text-lg">
              {CAR_CLASS_LABELS[spec.carClass]}, {spec.drivetrain}, {topSpeedKmh(spec, look.tuning)} km/h
            </p>
          </div>
          <button type="button" onClick={() => browse(-1)} aria-label="Previous car" className="hud-button hud-text absolute bottom-3 left-3 flex h-11 w-11 items-center justify-center rounded-full">
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button type="button" onClick={() => browse(1)} aria-label="Next car" className="hud-button hud-text absolute bottom-3 right-3 flex h-11 w-11 items-center justify-center rounded-full">
            <ChevronRight className="h-6 w-6" />
          </button>
          <div className="pointer-events-none absolute inset-x-16 bottom-3 flex min-h-11 items-center justify-center text-center">
            {!unlocked ? (
              <span className="hud-text flex items-center gap-2 text-lg font-semibold">
                <Lock className="h-5 w-5" /> Win {missing} more {missing === 1 ? 'event' : 'events'} to unlock
              </span>
            ) : driven ? (
              <span className="hud-text hud-accent text-lg font-semibold">Your car</span>
            ) : (
              <button
                type="button"
                disabled={t.menuLock !== null}
                onClick={() => {
                  world?.selectVehicle(spec.id);
                  bounce(-0.78);
                }}
                className="pointer-events-auto min-h-11 cursor-pointer rounded-full bg-[#ffc02e] px-7 text-lg font-bold text-[#0b0e11] hover:bg-[#ffd15c] disabled:cursor-not-allowed disabled:opacity-40"
              >
                Take this car
              </button>
            )}
          </div>
        </div>
        <p className="text-base text-slate-300">{spec.tagline}</p>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 stage-lg:grid-cols-4">
          {carStats(spec, look.tuning).map(({ label, value }) => (
            <div key={label}>
              <dt className="text-sm text-slate-400">{label}</dt>
              <dd className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/15" aria-label={`${Math.round(value * 100)} of 100`}>
                <div className="h-full rounded-full bg-white transition-all" style={{ width: `${Math.round(value * 100)}%` }} />
              </dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <Choice chosen={carClass === 'all'} onClick={() => setCarClass('all')}>
            All
          </Choice>
          {CAR_CLASS_ORDER.map((c) => (
            <Choice key={c} chosen={carClass === c} onClick={() => setCarClass(c)}>
              {CAR_CLASS_LABELS[c]}
            </Choice>
          ))}
          <span className="ml-auto text-base text-slate-400">
            {t.wins} {t.wins === 1 ? 'win' : 'wins'}
          </span>
          {DEV_TOOLS && (
            <Choice
              chosen={t.unlockAll}
              onClick={() => {
                world?.toggleUnlockAllGarage();
                redraw();
              }}
              className="flex items-center gap-1.5"
            >
              {t.unlockAll ? <Unlock className="h-4 w-4" /> : <Lock className="h-4 w-4" />} Every car (test)
            </Choice>
          )}
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Cars">
          {cars.map((car) => (
            <button
              key={car.id}
              type="button"
              aria-pressed={car.id === spec.id}
              onMouseEnter={() => world?.prewarmVehicle(car.id)}
              onClick={() => setPreviewId(car.id)}
              className={`flex min-h-11 cursor-pointer items-center gap-2 border-b-3 px-3 text-base font-semibold ${
                car.id === spec.id ? 'border-[#ffc02e] text-white' : 'border-transparent hover:text-white ' + (isUnlocked(car) ? 'text-slate-300' : 'text-slate-500')
              }`}
            >
              {isUnlocked(car) ? <span className="h-3 w-3 rounded-full" style={{ backgroundColor: car.accentColor }} /> : <Lock className="h-3.5 w-3.5" />}
              {car.name}
            </button>
          ))}
        </div>
      </div>

      <div className="min-w-0 space-y-4">
        <div className="grid grid-cols-3 border-b border-white/15" role="tablist">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`flex min-h-11 cursor-pointer items-center justify-center gap-2 border-b-3 text-lg font-semibold ${tab === id ? 'border-[#ffc02e] text-white' : 'border-transparent text-slate-400 hover:text-white'}`}
            >
              {label}
              {id === 'repair' && t.damaged && <span className="h-2 w-2 rounded-full bg-[#ffc02e]" role="img" aria-label="Damaged" />}
            </button>
          ))}
        </div>
        {tab === 'style' && <StyleTab spec={spec} look={look} onChanged={redraw} />}
        {tab === 'tuning' && <TuningTab carId={spec.id} tuning={look.tuning} onChanged={redraw} onBounce={bounce} />}
        {tab === 'repair' && <RepairTab onBounce={bounce} />}
      </div>
    </section>
  );
}
