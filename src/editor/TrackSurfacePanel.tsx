import { SURFACE_MATERIAL_IDS, SURFACE_MATERIAL_SPECS, SurfaceMaterialID } from '@metro/content';
import { useState } from 'react';
import { LevelDoc } from './levelEdits';
import { addSurfaceZone, pathList, removeSurfaceZone, surfaceZoneList } from './pathEdits';

export interface TrackSurfacePanelProps {
  doc: LevelDoc;
  cursor: { x: number; z: number } | null;
  selectedPath: number | null;
  flyingPathIndex: number | null;
  showRacingLine?: boolean;
  onToggleRacingLine?: (show: boolean) => void;
  onCommit: (res: { ok: true; doc: LevelDoc } | { ok: false; error: string }) => void;
  onSelectPath: (index: number) => void;
  onFlyPath: (index: number | null) => void;
}

export function TrackSurfacePanel({
  doc,
  cursor,
  selectedPath,
  flyingPathIndex,
  showRacingLine = false,
  onToggleRacingLine,
  onCommit,
  onSelectPath,
  onFlyPath,
}: TrackSurfacePanelProps) {
  const [surfaceId, setSurfaceId] = useState<SurfaceMaterialID>(SurfaceMaterialID.Gravel);
  const [zoneSizeM, setZoneSizeM] = useState(40);
  const [frictionMul, setFrictionMul] = useState(SURFACE_MATERIAL_SPECS[SurfaceMaterialID.Gravel].gripMultiplier);

  const spec = SURFACE_MATERIAL_SPECS[surfaceId];
  const zones = surfaceZoneList(doc);
  const paths = pathList(doc);

  const stampZone = () => {
    const cx = Math.round(cursor?.x ?? 0);
    const cz = Math.round(cursor?.z ?? 0);
    const half = Math.max(4, Math.round(zoneSizeM * 0.5));
    const h = doc.bounds.halfExtent;
    const x0 = Math.max(-h, cx - half);
    const z0 = Math.max(-h, cz - half);
    const x1 = Math.min(h, cx + half);
    const z1 = Math.min(h, cz + half);
    if (x0 >= x1 || z0 >= z1) return;
    onCommit(
      addSurfaceZone(doc, {
        id: `zone-${zones.length + 1}`,
        surfaceId,
        frictionMul,
        rollingResistance: spec.rollingResistance,
        rect: [x0, z0, x1, z1],
      }),
    );
  };

  return (
    <section className="p-3 border-b border-slate-800 space-y-3" aria-labelledby="surface-h" data-testid="track-surface-panel">
      <h2 id="surface-h" className="text-xs font-semibold text-amber-400">
        Track &amp; Surface Authoring
      </h2>

      <div className="space-y-1.5 text-xs">
        <label className="block text-slate-400">
          Material Tag
          <select
            className="mt-0.5 w-full bg-slate-900 border border-slate-700 px-1.5 py-1 text-slate-200"
            value={surfaceId}
            onChange={(e) => {
              const id = e.target.value as SurfaceMaterialID;
              setSurfaceId(id);
              setFrictionMul(SURFACE_MATERIAL_SPECS[id].gripMultiplier);
            }}
          >
            {SURFACE_MATERIAL_IDS.map((id) => (
              <option key={id} value={id}>
                {SURFACE_MATERIAL_SPECS[id].label} ({id})
              </option>
            ))}
          </select>
        </label>

        <div className="bg-slate-950/70 border border-slate-800 p-2 font-mono text-[11px] text-slate-300 space-y-0.5">
          <div>
            Grip ×{spec.gripMultiplier.toFixed(2)} · Drag {spec.rollingResistance.toFixed(3)} · Bump{' '}
            {(spec.bumpAmplitudeM * 1000).toFixed(0)} mm
          </div>
          <div className="text-slate-400">
            Audio: {spec.audioLayer} · VFX: {spec.vfxLayer}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="text-slate-400">
            Zone Size (m)
            <input
              type="number"
              min={8}
              max={240}
              step={4}
              value={zoneSizeM}
              onChange={(e) => setZoneSizeM(Math.max(8, Number(e.target.value) || 40))}
              className="mt-0.5 w-full bg-slate-900 border border-slate-700 px-1.5 py-0.5 text-slate-200"
            />
          </label>
          <label className="text-slate-400">
            Friction Override
            <input
              type="number"
              min={0.1}
              max={2.0}
              step={0.05}
              value={frictionMul}
              onChange={(e) => setFrictionMul(Math.max(0.1, Number(e.target.value) || 1))}
              className="mt-0.5 w-full bg-slate-900 border border-slate-700 px-1.5 py-0.5 text-slate-200"
            />
          </label>
        </div>

        <button
          type="button"
          onClick={stampZone}
          className="w-full text-xs px-2 py-1 border border-amber-500/70 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
        >
          Place Surface Zone at {cursor ? `(${Math.round(cursor.x)}, ${Math.round(cursor.z)})` : '(0, 0)'}
        </button>
      </div>

      {zones.length > 0 && (
        <div className="space-y-1 text-xs border-t border-slate-800 pt-2">
          <div className="text-slate-400 font-semibold">Authored Surface Zones ({zones.length})</div>
          <ul className="space-y-1 max-h-36 overflow-y-auto">
            {zones.map((z, i) => (
              <li key={`${z.id ?? 'zone'}-${i}`} className="flex items-center gap-1 bg-slate-900/70 border border-slate-800 px-2 py-1">
                <span className="font-mono text-[11px] text-amber-200 truncate flex-1">
                  {z.surfaceId} · ×{(z.frictionMul ?? 1).toFixed(2)}
                </span>
                <button
                  type="button"
                  aria-label={`remove surface zone ${i + 1}`}
                  className="text-slate-500 hover:text-rose-300 px-1 cursor-pointer"
                  onClick={() => onCommit(removeSurfaceZone(doc, i))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1.5 text-xs border-t border-slate-800 pt-2">
        <div className="text-slate-400 font-semibold">200 mph Sightline Test ({paths.length} roads)</div>
        {paths.length === 0 ? (
          <p className="text-slate-500">Draw a spline road with Roads (P) to test high-speed camera sightlines in 3D/Split view.</p>
        ) : (
          <ul className="space-y-1 max-h-36 overflow-y-auto">
            {paths.map((p, i) => {
              const flying = flyingPathIndex === i;
              return (
                <li key={`${p.id ?? 'path'}-${i}`} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectPath(i)}
                    className={`flex-1 text-left px-2 py-0.5 border truncate cursor-pointer ${
                      selectedPath === i ? 'border-amber-400 text-amber-200' : 'border-slate-800 text-slate-300'
                    }`}
                  >
                    {p.id ?? `road-${i + 1}`} ({p.bankDeg ? `${p.bankDeg}° bank` : `${p.points.length} pts`})
                  </button>
                  <button
                    type="button"
                    onClick={() => onFlyPath(flying ? null : i)}
                    className={`px-2 py-0.5 border cursor-pointer ${
                      flying ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200' : 'border-slate-700 text-slate-300 hover:border-amber-400'
                    }`}
                  >
                    {flying ? 'Stop' : 'Fly'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="space-y-1.5 text-xs border-t border-slate-800 pt-2">
        <div className="text-slate-400 font-semibold">AI Racing Line &amp; Corridors</div>
        <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={showRacingLine}
            onChange={(e) => onToggleRacingLine?.(e.target.checked)}
            className="accent-emerald-500"
          />
          Show TrackRibbon &amp; Braking Zones
        </label>
        <p className="text-slate-500 text-[11px]">
          Green = full throttle · Amber = corner apex · Red = backward braking zone · Cyan dashed = road corridor walls.
        </p>
      </div>
    </section>
  );
}
