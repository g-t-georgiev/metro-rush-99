import { useEffect, useMemo, useState } from 'react';
import { STREET_RULES } from '@metro/sim/game/content/streetRules';
import { SIGNAL_AMBER_SEC, SIGNAL_CYCLE_SEC } from '@metro/sim/game/trafficRules';
import type { EditResult, LevelDoc } from './levelEdits';
import { SignalPreview } from './SignalPreview';
import { clearLights, type LightCrossing, lightPlan, type LightTurn, moveRoad, moveTurn, sameRoads, setGreen, setLights, sideOf, turnsNow } from './signalEdits';

const small = 'px-1 text-slate-400 hover:text-amber-300 disabled:opacity-30 cursor-pointer disabled:cursor-default';
const button = 'px-2 py-0.5 border border-slate-700 hover:border-amber-400 disabled:opacity-40 cursor-pointer disabled:cursor-default';
const one = (sec: number): string => String(Math.round(sec * 10) / 10);

/** Seconds of green: what the user set, else in gray what comes of the others. Shown as typed, kept on Enter or on leaving the field. */
function GreenField({ turn, label, set, sec, onType, onDone }: { turn: number; label: string; set?: number; sec?: number; onType: (sec: number | undefined) => void; onDone: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const done = () => {
    if (text !== null) onDone();
    setText(null);
  };
  return (
    <input
      type="number"
      min={STREET_RULES.signals.plan.minGreenSec}
      step={1}
      aria-label={label}
      data-testid={`green-${turn}`}
      title={set === undefined ? 'Worked out from the others' : 'Set by hand: waiting cars never cut it short. Empty it to have it worked out'}
      className={`w-14 bg-slate-950 border border-slate-700 px-1 ${set === undefined && text === null ? 'text-slate-400 italic' : 'text-emerald-300 font-semibold'}`}
      value={text ?? (set !== undefined ? one(set) : sec !== undefined ? one(sec) : '')}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        onType(e.target.value === '' || !(n > 0) ? undefined : n);
      }}
      onBlur={done}
      onKeyDown={(e) => e.key === 'Enter' && done()}
    />
  );
}

/**
 * The traffic lights of one crossing: its phases in order, the roads and
 * seconds of each, and what is wrong with them as they are changed. A change
 * that holds goes into the level at once; one that does not stays here, with
 * the reason beside the phase, until it does.
 */
export function SignalPanel({ doc, crossing: c, onCommit, onLit }: { doc: LevelDoc; crossing: LightCrossing; onCommit: (r: EditResult) => void; onLit: (roads: readonly number[]) => void }) {
  const saved = useMemo(() => turnsNow(c), [c]);
  const [draft, setDraft] = useState<LightTurn[] | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  useEffect(() => setDraft(null), [c]);
  // Nothing stays lit once the panel is gone.
  useEffect(() => () => onLit([]), [c]);
  const turns = draft ?? saved;
  const { plan, faults, automatic } = useMemo(() => lightPlan(c, turns), [c, turns]);

  const apply = (next: LightTurn[]): void => {
    onLit([]);
    if (lightPlan(c, next).faults.length > 0) {
      setDraft(next);
      return;
    }
    setDraft(null);
    onCommit(setLights(doc, c, next));
  };
  /** The number of the first turn these roads have. */
  const firstOf = (t: LightTurn): number => turns.findIndex((o) => sameRoads(o, t));
  const elsewhere = faults.filter((f) => f.turn === undefined || !turns[f.turn]);

  return (
    <section className="p-3 border-b border-slate-800 space-y-2 text-xs" aria-labelledby="lights-h" data-testid="signal-panel">
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <h2 id="lights-h" className="font-semibold text-amber-400">
          Traffic lights
        </h2>
        <span className={`px-1 border ${automatic ? 'border-slate-700 text-slate-400' : 'border-amber-600 text-amber-300'}`} data-testid="signal-state">
          {automatic ? 'Automatic' : 'Set by hand'}
        </span>
        <button
          type="button"
          className={`${button} ml-auto`}
          disabled={!c.own && !draft}
          onClick={() => {
            setDraft(null);
            onCommit(clearLights(doc, c));
          }}
        >
          Back to automatic
        </button>
      </div>
      <p className="text-slate-400">
        {c.nodes.length === 1 ? 'One crossing' : `${c.nodes.length} crossings share these lights, as few cars have room to wait between them`}:{' '}
        <span className="font-mono">{c.nodes.map((n) => `(${Math.round(n.x)}, ${Math.round(n.z)})`).join(' ')}</span>
      </p>

      <ol className="space-y-1.5">
        {turns.map((t, i) => {
          const wrong = faults.filter((f) => f.turn === i);
          const first = firstOf(t);
          const slot = plan?.slots[i];
          const next = plan?.slots[(i + 1) % plan.slots.length];
          return (
            <li
              key={i}
              data-testid="signal-phase"
              className={`border p-1.5 space-y-1 ${wrong.length > 0 ? 'border-rose-500' : 'border-slate-700 hover:border-emerald-500'} ${dragged === i ? 'opacity-50' : ''}`}
              onMouseEnter={() => onLit(t.roads)}
              onMouseLeave={() => onLit([])}
              onDragOver={(e) => dragged !== null && e.preventDefault()}
              onDrop={(e) => {
                if (dragged === null) return;
                e.preventDefault();
                e.stopPropagation();
                apply(moveTurn(turns, dragged, i));
                setDragged(null);
              }}
            >
              <div className="flex items-center gap-1">
                <span
                  draggable
                  aria-hidden
                  title="Drag to change the order"
                  className="px-1 cursor-grab text-slate-500 hover:text-amber-300"
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(i));
                    setDragged(i);
                  }}
                  onDragEnd={() => setDragged(null)}
                >
                  ⠿
                </span>
                <span className="font-semibold text-slate-200">Phase {i + 1}</span>
                {first < i && <span className="text-slate-400">same roads as {first + 1}</span>}
                <button type="button" aria-label={`phase ${i + 1} earlier`} disabled={i === 0} className={`${small} ml-auto`} onClick={() => apply(moveTurn(turns, i, i - 1))}>
                  ↑
                </button>
                <button type="button" aria-label={`phase ${i + 1} later`} disabled={i === turns.length - 1} className={small} onClick={() => apply(moveTurn(turns, i, i + 1))}>
                  ↓
                </button>
              </div>
              {[...t.roads]
                .sort((a, b) => c.letters[a].localeCompare(c.letters[b]))
                .map((road) => (
                  <div key={road} className="flex items-center gap-1.5 pl-1">
                    <span className="w-5 text-center font-bold bg-slate-800 text-slate-100">{c.letters[road]}</span>
                    <span className="flex-1 truncate text-slate-300">from the {sideOf(c.ways[road])}</span>
                    {c.ways.length > 1 && (
                      <select
                        aria-label={`Move road ${c.letters[road]}`}
                        className="w-20 bg-slate-950 border border-slate-700 text-slate-400"
                        value=""
                        onChange={(e) => apply(moveRoad(c, turns, road, e.target.value === 'own' ? null : Number(e.target.value)))}
                      >
                        <option value="">Move to…</option>
                        {turns.map((o, k) => (firstOf(o) === k && !sameRoads(o, t) ? <option key={k} value={k}>{`Phase ${k + 1}`}</option> : null))}
                        {t.roads.length > 1 && <option value="own">A phase of its own</option>}
                      </select>
                    )}
                  </div>
                ))}
              <div className="flex items-center gap-2 pl-1 text-slate-400">
                <label className="flex items-center gap-1">
                  Green
                  <GreenField turn={i} label={`Green of phase ${i + 1}, seconds`} set={t.greenSec} sec={slot?.greenSec} onType={(sec) => setDraft(setGreen(turns, i, sec))} onDone={() => apply(turns)} />s
                </label>
                <span title="The same everywhere in the game">amber {one(SIGNAL_AMBER_SEC)} s</span>
                {slot && next && turns.length > 1 && <span title="Everything stays red until the last car is out of the way">all red {one(plan!.clearSec[slot.phase][next.phase])} s</span>}
              </div>
              {[...new Set(wrong.map((f) => f.text))].map((text) => (
                <p key={text} role="alert" className="text-rose-300 first-letter:uppercase" data-testid="signal-fault">
                  {text}.
                </p>
              ))}
            </li>
          );
        })}
      </ol>
      {elsewhere.map((f) => (
        <p key={f.text} role="alert" className="text-rose-300 first-letter:uppercase" data-testid="signal-fault">
          {f.text}.
        </p>
      ))}
      {faults.length > 0 && (
        <p className="flex items-center gap-2 text-amber-300">
          <span className="flex-1">{draft ? 'Not saved yet: change what is marked.' : 'The game cannot use this and runs its own plan here.'}</span>
          {draft && (
            <button type="button" className={button} onClick={() => setDraft(null)}>
              Put back
            </button>
          )}
        </p>
      )}
      {plan && (
        <p className="text-slate-400" data-testid="signal-cycle">
          Whole cycle: <span className="text-slate-200">{plan.cycleSec} s</span>
          {plan.cycleSec > SIGNAL_CYCLE_SEC && `, ${plan.cycleSec / SIGNAL_CYCLE_SEC} times the city's ${SIGNAL_CYCLE_SEC} s`}. Seconds in gray are worked out: they take what the others leave. In the game, cars that wait get green sooner when nobody comes the other way: seconds you set are never cut short for them, and the order of a plan set by hand stays. Police in a chase get green at once.
        </p>
      )}
      {plan && faults.length === 0 && <SignalPreview crossing={c} plan={plan} />}
    </section>
  );
}
