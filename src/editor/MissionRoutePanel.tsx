import type { EditResult, LevelDoc } from './levelEdits';
import { hasRoute, isUnpicked, removeCheckpoint, type RoutePlace, routeOf, shiftCheckpoint } from './routeEdits';

type Steps = NonNullable<NonNullable<LevelDoc['missions']>[number]['steps']>;

/** Chooses the step whose checkpoints are picked; steps that lead nowhere cannot be chosen. */
export function StepPicker({ steps, step, onPick, className }: { steps: Steps; step: number; onPick: (step: number) => void; className: string }) {
  return (
    <select aria-label="Step" className={className} value={step} onChange={(e) => onPick(Number(e.target.value))}>
      {steps.map((s, i) => (
        <option key={s.id} value={i} disabled={!hasRoute(s)}>
          {i + 1}. {s.title}
          {hasRoute(s) ? '' : ' (no places)'}
        </option>
      ))}
    </select>
  );
}

const small = 'px-1 text-slate-500 disabled:opacity-30';

/** The checkpoints of a mission, or of one of its steps: in order, to move and remove, and the button to pick them on the plan. */
export function MissionRoutePanel({
  doc,
  place,
  picking,
  onPick,
  onStep,
  onCommit,
}: {
  doc: LevelDoc;
  place: RoutePlace;
  picking: boolean;
  onPick: () => void;
  onStep: (step: number) => void;
  onCommit: (r: EditResult) => void;
}) {
  const steps = doc.missions?.[place.mission]?.steps;
  const route = routeOf(doc, place);
  return (
    <div className="space-y-1" data-testid="mission-route">
      <div className="flex items-center gap-2">
        <span className="text-xs text-slate-400">Checkpoints</span>
        {steps && <StepPicker steps={steps} step={place.step!} onPick={onStep} className="min-w-0 flex-1 bg-slate-950 border border-slate-700 text-xs" />}
        <button
          type="button"
          aria-pressed={picking}
          disabled={!route}
          onClick={onPick}
          className={`ml-auto text-xs px-2 py-0.5 border disabled:opacity-40 ${picking ? 'border-pink-400 text-pink-200 bg-pink-500/10' : 'border-slate-700 hover:border-pink-400'}`}
        >
          {picking ? 'Done picking' : 'Pick on plan'}
        </button>
      </div>
      {!route && <p className="text-xs text-slate-500">No step here leads anywhere.</p>}
      {picking && route && (
        <p className="text-xs text-pink-200/80">
          Click a marker to add it, or empty ground to add a new marker there.
          {isUnpicked(route) && ' The first one takes the place of the start.'}
        </p>
      )}
      <ol className="space-y-1">
        {route?.stops.map((c, j) => (
          <li key={`${c}-${j}`} className="flex items-center gap-1 text-xs">
            <span className="w-5 text-right text-pink-300 font-semibold">{j + 1}</span>
            <span className="flex-1 font-mono truncate">{c}</span>
            <button type="button" aria-label={`checkpoint ${j + 1} up`} className={`${small} hover:text-amber-300`} onClick={() => onCommit(shiftCheckpoint(doc, place, j, -1))}>
              ↑
            </button>
            <button type="button" aria-label={`checkpoint ${j + 1} down`} className={`${small} hover:text-amber-300`} onClick={() => onCommit(shiftCheckpoint(doc, place, j, 1))}>
              ↓
            </button>
            <button
              type="button"
              aria-label={`remove checkpoint ${j + 1}`}
              title={route.stops.length <= route.least ? 'At least one needed' : 'Remove'}
              disabled={route.stops.length <= route.least}
              className={`${small} hover:text-rose-300`}
              onClick={() => onCommit(removeCheckpoint(doc, place, j))}
            >
              ×
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
