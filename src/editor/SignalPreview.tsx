import { useEffect, useMemo, useState } from 'react';
import { MOUTH_TO_STOP_M } from '@metro/sim/game/junctions';
import { SIGNAL_AMBER_SEC, signalLight, type SignalPlan } from '@metro/sim/game/trafficRules';
import { joinsOf, LAMP_COLORS, roadLine, STEP_M } from './signalDraw';
import type { LightCrossing } from './signalEdits';

const VIEW_M = 48;
const LETTER_M = 42;
const ROW_H = 13;
const BAR_W = 270;
const BAR_X = 18;

const path = (points: readonly { x: number; z: number }[]): string => points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.z.toFixed(1)}`).join('');

/** The crossing from above with its lights running, and who has green when over the whole cycle. The lights come from the same function the game asks. */
export function SignalPreview({ crossing: c, plan }: { crossing: LightCrossing; plan: SignalPlan }) {
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  /** Seconds since the first phase got green. */
  const [t, setT] = useState(0);
  const { cycleSec } = plan;
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function run(now) {
      const by = Math.min(0.25, (now - last) / 1000);
      last = now;
      setT((v) => (v + by) % cycleSec);
      frame = requestAnimationFrame(run);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, cycleSec]);

  const map = useMemo(() => {
    const xs = c.nodes.map((n) => n.x);
    const zs = c.nodes.map((n) => n.z);
    const box = [Math.min(...xs) - VIEW_M, Math.min(...zs) - VIEW_M, Math.max(...xs) - Math.min(...xs) + VIEW_M * 2, Math.max(...zs) - Math.min(...zs) + VIEW_M * 2];
    const legs = c.nodes.flatMap((n) => c.legs.get(n.id)!.filter((r) => !r.joins).map((r) => ({ d: path(roadLine(c, r, VIEW_M * 2.5)), w: r.edge.halfWidth * 2 })));
    const joins = joinsOf(c).map((j) => ({ d: path(j), w: 14 }));
    const lamps = c.ways.map(({ road: r }) => {
      const line = roadLine(c, r, LETTER_M);
      const at = line[Math.min(line.length - 1, Math.round((r.mouthM + MOUTH_TO_STOP_M) / STEP_M))];
      const far = line[line.length - 1];
      // Cars come in on the right of the road, seen from the driver's seat.
      const side = r.edge.oneWay ? 0 : r.edge.halfWidth / 2;
      return { x: at.x + r.uz * side, z: at.z - r.ux * side, lx: far.x, lz: far.z };
    });
    return { box: box.join(' '), scale: Math.max(box[2], box[3]) / 100, roads: [...joins, ...legs], lamps };
  }, [c]);
  const light = (way: number) => {
    const { road } = c.ways[way];
    return signalLight({ ...road.node, signals: plan }, road.to, t - plan.offsetSec);
  };
  const rows = [...c.ways.keys()].sort((a, b) => c.letters[a].localeCompare(c.letters[b]));
  const x = (sec: number): number => BAR_X + (sec / cycleSec) * BAR_W;

  return (
    <div className="space-y-1.5" data-testid="signal-preview">
      <svg viewBox={map.box} className="w-full h-44 bg-slate-950 border border-slate-800" role="img" aria-label="The crossing from above with its lights">
        {map.roads.map((r, i) => (
          <path key={i} d={r.d} stroke="#334155" strokeWidth={r.w} fill="none" strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {map.lamps.map((l, way) => (
          <g key={way}>
            <circle cx={l.x} cy={l.z} r={4.5 * map.scale} fill={LAMP_COLORS[light(way)]} stroke="#0f172a" strokeWidth={map.scale} data-light={light(way)} />
            <text x={l.lx} y={l.lz} fontSize={9 * map.scale} fontWeight={700} fill="#f8fafc" textAnchor="middle" dominantBaseline="central">
              {c.letters[way]}
            </text>
          </g>
        ))}
      </svg>
      <svg viewBox={`0 0 ${BAR_X + BAR_W + 2} ${rows.length * ROW_H + 2}`} className="w-full" aria-hidden>
        {rows.map((way, row) => (
          <g key={way} transform={`translate(0 ${row * ROW_H + 1})`}>
            <text x={2} y={ROW_H / 2} fontSize={10} fontWeight={700} fill="#cbd5e1" dominantBaseline="central">
              {c.letters[way]}
            </text>
            <rect x={BAR_X} y={2} width={BAR_W} height={ROW_H - 4} fill={LAMP_COLORS.red} opacity={0.35} />
            {plan.slots
              .filter((s) => s.phase === plan.phaseOf[c.ways[way].key])
              .map((s) => (
                <g key={s.at}>
                  <rect x={x(s.at)} y={2} width={x(s.greenSec) - BAR_X} height={ROW_H - 4} fill={LAMP_COLORS.green} />
                  <rect x={x(s.at + s.greenSec)} y={2} width={x(SIGNAL_AMBER_SEC) - BAR_X} height={ROW_H - 4} fill={LAMP_COLORS.amber} />
                </g>
              ))}
          </g>
        ))}
        <line x1={x(t)} x2={x(t)} y1={0} y2={rows.length * ROW_H + 2} stroke="#f8fafc" strokeWidth={1.5} />
      </svg>
      <div className="flex items-center gap-2 text-xs">
        <button type="button" className="w-14 py-0.5 border border-slate-700 hover:border-amber-400 cursor-pointer" onClick={() => setPlaying(!playing)}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <input
          type="range"
          min={0}
          max={cycleSec}
          step={0.1}
          value={t}
          aria-label="Time in the cycle"
          className="flex-1 min-w-0 accent-amber-500"
          onChange={(e) => {
            setPlaying(false);
            setT(Number(e.target.value) % cycleSec);
          }}
        />
        <span className="w-20 whitespace-nowrap text-right font-mono text-slate-400">
          {t.toFixed(0)} / {cycleSec} s
        </span>
      </div>
    </div>
  );
}
