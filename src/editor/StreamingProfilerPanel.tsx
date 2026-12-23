import { CityBake } from '@metro/sim/game/cityBake';
import { useMemo } from 'react';

export interface StreamingProfilerPanelProps {
  bake: CityBake | null;
  showCells: boolean;
  onToggleCells: (show: boolean) => void;
}

const CELL_SIZE_M = 160;
const CELL_STRUCTURE_BUDGET = 45;

export function StreamingProfilerPanel({ bake, showCells, onToggleCells }: StreamingProfilerPanelProps) {
  const stats = useMemo(() => {
    if (!bake) return null;
    const cellStructures = new Map<string, number>();
    const cellProps = new Map<string, number>();

    for (const p of bake.pieces) {
      const k = `${Math.floor(p.x / CELL_SIZE_M)},${Math.floor(p.z / CELL_SIZE_M)}`;
      cellStructures.set(k, (cellStructures.get(k) ?? 0) + 1);
    }
    for (const pr of bake.props) {
      const k = `${Math.floor(pr.x / CELL_SIZE_M)},${Math.floor(pr.z / CELL_SIZE_M)}`;
      cellProps.set(k, (cellProps.get(k) ?? 0) + 1);
    }

    const hotspots: Array<{ cell: string; structures: number; props: number }> = [];
    let peakStructures = 0;
    let peakProps = 0;
    const allCells = new Set([...cellStructures.keys(), ...cellProps.keys()]);
    for (const cell of allCells) {
      const structures = cellStructures.get(cell) ?? 0;
      const props = cellProps.get(cell) ?? 0;
      if (structures > peakStructures) peakStructures = structures;
      if (props > peakProps) peakProps = props;
      hotspots.push({ cell, structures, props });
    }
    hotspots.sort((a, b) => b.structures + b.props - (a.structures + a.props));

    const overBudgetCells = hotspots.filter((h) => h.structures > CELL_STRUCTURE_BUDGET).length;
    const roadEdges = bake.roadGraph.edges?.length ?? 0;
    const estimatedDrawCalls = Math.min(allCells.size, 9) * 14 + 18;
    const estimatedTris = bake.pieces.length * 14 + roadEdges * 4 + bake.trackSweeps.length * 160;

    return {
      activeCells: allCells.size,
      peakStructures,
      peakProps,
      overBudgetCells,
      roadEdges,
      trackSweeps: bake.trackSweeps.length,
      estimatedDrawCalls,
      estimatedTris,
      topHotspots: hotspots.slice(0, 6),
    };
  }, [bake]);

  return (
    <section className="p-3 border-b border-slate-800 space-y-3" aria-labelledby="profiler-h" data-testid="streaming-profiler-panel">
      <div className="flex items-center">
        <h2 id="profiler-h" className="text-xs font-semibold text-amber-400">
          Streaming &amp; LOD Profiler
        </h2>
      </div>

      <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
        <input
          type="checkbox"
          checked={showCells}
          onChange={(e) => onToggleCells(e.target.checked)}
          className="accent-cyan-400"
        />
        Show 160 m Streaming Cell Grid on Plan
      </label>

      {!stats ? (
        <p className="text-xs text-slate-500">Fix level validation errors to inspect cell budgets.</p>
      ) : (
        <div className="space-y-2 text-xs">
          <dl className="grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 bg-slate-950/70 border border-slate-800 p-2 font-mono text-[11px]">
            <dt className="text-slate-400">Active 160 m sectors</dt>
            <dd className="text-slate-200">{stats.activeCells}</dd>
            <dt className="text-slate-400">Peak structures / sector</dt>
            <dd className={stats.overBudgetCells > 0 ? 'text-amber-300' : 'text-emerald-400'}>
              {stats.peakStructures} / {CELL_STRUCTURE_BUDGET}
            </dd>
            <dt className="text-slate-400">Peak props / sector</dt>
            <dd className="text-slate-200">{stats.peakProps}</dd>
            <dt className="text-slate-400">Road edges / Sweeps</dt>
            <dd className="text-slate-200">
              {stats.roadEdges} / {stats.trackSweeps}
            </dd>
            <dt className="text-slate-400">Est. city tris / bubble calls</dt>
            <dd className="text-slate-200">
              {(stats.estimatedTris / 1000).toFixed(1)}k / ~{stats.estimatedDrawCalls}
            </dd>
          </dl>

          {stats.overBudgetCells > 0 && (
            <p className="text-amber-300 text-[11px]">
              ⚠ {stats.overBudgetCells} sector(s) exceed {CELL_STRUCTURE_BUDGET} structures; HLOD merging recommended at runtime.
            </p>
          )}

          <div className="space-y-1">
            <div className="text-slate-400 font-semibold">Densest Sectors</div>
            <ul className="space-y-0.5 font-mono text-[11px]">
              {stats.topHotspots.map((h) => (
                <li key={h.cell} className="flex justify-between text-slate-300 border-b border-slate-800/70 py-0.5">
                  <span>cell ({h.cell})</span>
                  <span>
                    {h.structures} bldg · {h.props} props
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
