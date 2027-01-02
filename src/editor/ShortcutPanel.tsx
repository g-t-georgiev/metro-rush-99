import { useMemo } from 'react';
import { SHORTCUT_WIDTH_M } from '@metro/content';
import type { CityBake } from '@metro/sim/game/cityBake';
import { shortcutFaults } from '@metro/sim/game/shortcutFaults';
import type { EditResult, LevelDoc } from './levelEdits';
import { curveOf, removeShortcut, setShortcutPoint, shortcutList } from './shortcutEdits';

const field = 'w-16 bg-slate-900 border border-slate-700 px-1';

/** The shortcut chosen: the height and width of each of its points, how long it is, and what keeps cars from driving it. */
export function ShortcutPanel({ doc, bake, index, onCommit, onDelete }: { doc: LevelDoc; bake: CityBake | null; index: number; onCommit: (r: EditResult) => void; onDelete: () => void }) {
  const shortcut = shortcutList(doc)[index];
  const lengthM = useMemo(() => curveOf(bake, shortcut).curve.reduce((sum, p, i, all) => (i === 0 ? 0 : sum + Math.hypot(p.x - all[i - 1].x, p.z - all[i - 1].z)), 0), [bake, shortcut]);
  const fault = useMemo(() => (bake ? shortcutFaults(bake, [shortcut])[0] : null), [bake, shortcut]);
  return (
    <section className="p-3 border-b border-slate-800 space-y-2" aria-labelledby="shortcut-h" data-testid="shortcut-inspector">
      <h2 id="shortcut-h" className="text-xs font-semibold text-amber-400">
        Shortcut {index + 1}, {Math.round(lengthM)} m
      </h2>
      {fault && (
        <p role="alert" className="text-xs text-rose-300">
          Cars cannot drive it: {fault}.
        </p>
      )}
      <table className="w-full text-xs">
        <thead>
          <tr className="text-slate-500">
            {['#', 'x', 'z', 'height', 'width'].map((name) => (
              <th key={name} className="text-left font-normal">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shortcut.points.map((p, k) => (
            <tr key={k}>
              <td className="text-slate-500">{k + 1}</td>
              <td className="font-mono">{p.x}</td>
              <td className="font-mono">{p.z}</td>
              <td>
                <input type="number" min={0} step={0.1} aria-label={`height of point ${k + 1}`} className={field} value={p.y ?? 0} onChange={(e) => onCommit(setShortcutPoint(doc, index, k, 'y', Number(e.target.value) || undefined))} />
              </td>
              <td>
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label={`width at point ${k + 1}`}
                  className={field}
                  value={p.widthM ?? SHORTCUT_WIDTH_M}
                  onChange={(e) => onCommit(setShortcutPoint(doc, index, k, 'widthM', Number(e.target.value) === SHORTCUT_WIDTH_M ? undefined : Number(e.target.value) || undefined))}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-slate-500">Only for racers, race rivals and police on a chase. Nobody sees it in the game, and traffic never takes it.</p>
      <button
        type="button"
        className="text-xs px-2 py-0.5 border border-rose-800 text-rose-300 hover:border-rose-400"
        onClick={() => {
          onCommit(removeShortcut(doc, index));
          onDelete();
        }}
      >
        Delete shortcut
      </button>
    </section>
  );
}
