import { LodTier, MODULAR_KIT_VARIANTS, ModularKitVariant, VehicleRigSpec } from '@metro/content';
import { findVehicleSpec, VEHICLE_CATALOG, VehicleArchetypeId } from '@metro/sim/game/vehicles';
import { useEffect, useMemo, useRef, useState } from 'react';
import { exportRigAsGltfJson } from '../engine/gltfLoader';
import { buildModularVehicleRig } from '../engine/modularVehicleRig';
import { RimFinish, RimSpokeCount } from '../engine/vehicleMesh';
import { ShowroomRenderer } from '../game/showroomRenderer';

const VEHICLE_LIST = [...VEHICLE_CATALOG].sort((a, b) => a.name.localeCompare(b.name));
const RIM_FINISHES: readonly RimFinish[] = ['alloy', 'chrome', 'gold', 'matte'];
const RIM_SPOKES: readonly RimSpokeCount[] = [5, 7, 10];
const KIT_SLOTS: ReadonlyArray<{ key: keyof NonNullable<VehicleRigSpec['kits']>; label: string }> = [
  { key: 'frontBumper', label: 'Front bumper' },
  { key: 'rearBumper', label: 'Rear bumper' },
  { key: 'spoiler', label: 'Spoiler' },
  { key: 'hood', label: 'Hood' },
];

export function VehicleAssemblyPanel() {
  const [vehicleId, setVehicleId] = useState<VehicleArchetypeId>(VEHICLE_LIST[0]?.id ?? 'kestrel_gt');
  const [kits, setKits] = useState<NonNullable<VehicleRigSpec['kits']>>({
    frontBumper: 'stock',
    rearBumper: 'stock',
    spoiler: 'stock',
    hood: 'stock',
  });
  const [camberDeg, setCamberDeg] = useState(-1.5);
  const [toeDeg, setToeDeg] = useState(0.1);
  const [rimFinish, setRimFinish] = useState<RimFinish>('alloy');
  const [rimSpokes, setRimSpokes] = useState<RimSpokeCount>(5);
  const [showWireStats, setShowWireStats] = useState(true);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const showroomRef = useRef<ShowroomRenderer | null>(null);

  const baseSpec = findVehicleSpec(vehicleId) ?? VEHICLE_LIST[0];
  const tunedSpec = useMemo(
    () => ({
      ...baseSpec,
      rig: {
        ...baseSpec.rig,
        camberDeg: { front: camberDeg, rear: camberDeg * 0.8 },
        toeDeg: { front: toeDeg, rear: toeDeg },
        kits,
      },
    }),
    [baseSpec, camberDeg, toeDeg, kits],
  );

  const rig = useMemo(
    () =>
      buildModularVehicleRig(tunedSpec, {
        rimFinish,
        rimSpokes,
        kitOverrides: kits,
      }),
    [tunedSpec, rimFinish, rimSpokes, kits],
  );

  // Sync showroom preview if WebGL2 is available in the browser.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    try {
      const sr = new ShowroomRenderer(canvas);
      showroomRef.current = sr;
      let last = performance.now();
      const loop = (now: number) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        sr.render(dt, false);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    } catch {
      // Headless/non-WebGL environments still render full rig specs & glTF export.
    }
    return () => {
      cancelAnimationFrame(raf);
      showroomRef.current?.dispose();
      showroomRef.current = null;
    };
  }, []);

  useEffect(() => {
    showroomRef.current?.setVehicle(tunedSpec, null, rimFinish, rimSpokes, true, 0, kits);
  }, [tunedSpec, rimFinish, rimSpokes, kits]);

  // Wheel-arch clearance & track check: ensure tire outer sidewall stays inside fender envelope without suspension clip.
  const camberRad = (Math.abs(camberDeg) * Math.PI) / 180;
  const wheelOuterX = tunedSpec.wheelTrackX + tunedSpec.wheelWidth * 0.5 + Math.sin(camberRad) * tunedSpec.wheelRadius;
  const fenderClearanceM = tunedSpec.halfWidth - wheelOuterX;
  const clearanceOk = fenderClearanceM >= -0.08;

  const exportGltf = () => {
    const gltf = exportRigAsGltfJson(rig);
    const blob = new Blob([JSON.stringify(gltf, null, 2)], { type: 'model/gltf+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${rig.vehicleId}.gltf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="p-3 border-b border-slate-800 space-y-3" aria-labelledby="assembly-h" data-testid="vehicle-assembly-panel">
      <div className="flex items-center gap-2">
        <h2 id="assembly-h" className="text-xs font-semibold text-amber-400">
          Vehicle Rig &amp; Assembly
        </h2>
        <button
          type="button"
          className="ml-auto text-xs px-2 py-0.5 border border-slate-700 hover:border-amber-400 text-slate-200 cursor-pointer"
          onClick={exportGltf}
        >
          Export glTF
        </button>
      </div>

      <select
        aria-label="Vehicle prefab"
        className="w-full bg-slate-900 border border-slate-700 text-slate-200 text-xs px-2 py-1"
        value={vehicleId}
        onChange={(e) => setVehicleId(e.target.value)}
      >
        {VEHICLE_LIST.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name} ({v.bodyStyle} · {v.roles.join(', ')})
          </option>
        ))}
      </select>

      <div className="relative w-full h-36 border border-slate-800 bg-slate-950 overflow-hidden">
        <canvas ref={canvasRef} className="w-full h-full block" />
        <div className="absolute left-1.5 bottom-1 text-[10px] font-mono text-slate-400 pointer-events-none">
          {rig.wheels.length} wheels · {rig.lightEmitters.length} emitters
        </div>
      </div>

      <div className="space-y-1.5 text-xs">
        <div className="text-slate-400 font-semibold">Modular Kit Slots</div>
        <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 items-center">
          {KIT_SLOTS.map((slot) => (
            <div key={slot.key} className="contents">
              <label htmlFor={`kit-${slot.key}`} className="text-slate-400">
                {slot.label}
              </label>
              <select
                id={`kit-${slot.key}`}
                className="bg-slate-900 border border-slate-700 px-1.5 py-0.5 text-slate-200 capitalize"
                value={kits[slot.key] ?? 'stock'}
                onChange={(e) => setKits({ ...kits, [slot.key]: e.target.value as ModularKitVariant })}
              >
                {MODULAR_KIT_VARIANTS.map((variant) => (
                  <option key={variant} value={variant}>
                    {variant}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <label className="space-y-0.5 text-slate-400">
          <span>Camber ({camberDeg.toFixed(1)}°)</span>
          <input
            type="range"
            min={-8}
            max={4}
            step={0.5}
            value={camberDeg}
            onChange={(e) => setCamberDeg(Number(e.target.value))}
            className="w-full accent-amber-500"
          />
        </label>
        <label className="space-y-0.5 text-slate-400">
          <span>Toe ({toeDeg.toFixed(1)}°)</span>
          <input
            type="range"
            min={-3}
            max={3}
            step={0.2}
            value={toeDeg}
            onChange={(e) => setToeDeg(Number(e.target.value))}
            className="w-full accent-amber-500"
          />
        </label>
        <label className="space-y-0.5 text-slate-400">
          <span>Rim finish</span>
          <select
            className="w-full bg-slate-900 border border-slate-700 px-1 py-0.5 text-slate-200 capitalize"
            value={rimFinish}
            onChange={(e) => setRimFinish(e.target.value as RimFinish)}
          >
            {RIM_FINISHES.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-0.5 text-slate-400">
          <span>Spokes</span>
          <select
            className="w-full bg-slate-900 border border-slate-700 px-1 py-0.5 text-slate-200"
            value={rimSpokes}
            onChange={(e) => setRimSpokes(Number(e.target.value) as RimSpokeCount)}
          >
            {RIM_SPOKES.map((s) => (
              <option key={s} value={s}>
                {s}-spoke
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="border-t border-slate-800 pt-2 space-y-1 text-xs">
        <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={showWireStats}
            onChange={(e) => setShowWireStats(e.target.checked)}
            className="accent-amber-500"
          />
          LOD Chain &amp; Collision Hull Diagnostics
        </label>
        {showWireStats && (
          <div className="bg-slate-950/70 border border-slate-800 p-2 font-mono text-[11px] space-y-1">
            <div className={clearanceOk ? 'text-emerald-400' : 'text-rose-300'}>
              Arch clearance: {fenderClearanceM >= 0 ? '+' : ''}
              {(fenderClearanceM * 100).toFixed(1)} cm ({clearanceOk ? 'PASS' : 'CLIP RISK'})
            </div>
            <div className="text-slate-300">
              LOD0: {Math.floor(rig.lods[LodTier.Lod0].indices.length / 3)} tris · LOD1:{' '}
              {Math.floor(rig.lods[LodTier.Lod1].indices.length / 3)} · LOD2:{' '}
              {Math.floor(rig.lods[LodTier.Lod2].indices.length / 3)} · LOD3:{' '}
              {Math.floor(rig.lods[LodTier.Lod3].indices.length / 3)}
            </div>
            <div className="text-slate-400">
              Collider hull: {Math.floor(rig.simplifiedCollider.hullIndices.length / 3)} tris · half [
              {rig.simplifiedCollider.halfExtents.map((v) => v.toFixed(2)).join(', ')}]
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
