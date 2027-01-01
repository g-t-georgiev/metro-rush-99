import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Minus, Play, Plus, Repeat, Save, Trash2, Undo2 } from 'lucide-react';
import { RACE_CHOICES } from '@metro/sim/game/content/raceChoices';
import { planOwnRace } from '@metro/sim/game/ownRace';
import type { RaceDraft } from '../../game/services/OwnRaces';
import { useGameEvent, useGameWorld } from '../../hooks';
import { HUD_COLORS } from '../hud/hudPainter';
import { MapCredit } from '../MapCredit';
import { getStage, rectOnStage, toStage, useStage } from '../stage';
import { drawCityMap, fitCanvas } from './cityMapDrawing';
import { CANVAS_PX, mapToWorld, worldToMap } from './mapView';
import { mapPageLayout } from './menuLayout';
import { addStop, faultWords, LONGEST_TITLE, moveStop, newDraft, removeStop, stopAt, stopName } from './raceDraft';
import { MAX_ZOOM, MIN_ZOOM, useMapCamera, ZOOM_STEP } from './useMapCamera';

/** A tap this near a stop means it, and a drag that begins this near takes hold of it, px on screen: a finger covers a lot. */
const REACH_PX = { touch: { tap: 20, hold: 34 }, mouse: { tap: 12, hold: 14 } };
/** Moving less than this is still a tap, px. */
const STILL_PX = { touch: 9, mouse: 3 };
/** A stop is drawn this big, and the ring round one being dragged, which shows beside the finger, px on screen. */
const STOP_PX = 10;
const HELD_RING_PX = 38;

interface Hold {
  pointerId: number;
  /** The stop taken hold of; -1: the map itself. */
  stop: number;
  kind: 'touch' | 'mouse';
  x: number;
  y: number;
  moved: boolean;
}

/** Draws a race on the city's map: a start, checkpoints and a finish on street corners, with the road between them worked out. */
export function RaceMaker({ editId, onClose, onDrive }: { editId: string | null; onClose: (saved: string | null) => void; onDrive: () => void }) {
  const world = useGameWorld();
  const mapLayout = useGameEvent('WORLD_READY')?.mapLayout ?? world?.getMapLayout() ?? null;
  const stage = useStage();
  const page = mapPageLayout(stage);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const holdRef = useRef<Hold | null>(null);
  const [draft, setDraft] = useState<RaceDraft>(() => {
    const races = world?.ownRaces;
    if (races?.draft && races.draft.id === editId) return races.draft;
    return races?.list().find((r) => r.id === editId) ?? newDraft();
  });
  /** What it was before each change. */
  const [before, setBefore] = useState<readonly RaceDraft[]>([]);
  const [picked, setPicked] = useState(-1);
  const [held, setHeld] = useState(-1);
  const [note, setNote] = useState('');

  const graph = world?.city.roadGraph;
  const { stops, loop, laps, title } = draft;
  const plan = useMemo(() => (graph ? planOwnRace({ title: '', stops, loop, laps }, graph) : null), [graph, stops, loop, laps]);
  const { view, viewPx, zoomBy, panByPixels, pinching } = useMapCamera(canvasRef, mapLayout?.halfExtent ?? 500, () => {
    letGo();
  });

  // Closing the menu loses nothing: the next time goes on from here.
  useEffect(() => {
    if (world) world.ownRaces.draft = draft;
  }, [world, draft]);

  const change = (next: RaceDraft) => {
    setBefore((all) => [...all, draft]);
    setDraft(next);
    setNote('');
  };
  const undo = () => {
    const last = before.at(-1);
    if (!last) return;
    // The name is typed, not drawn.
    setDraft({ ...last, title });
    setBefore(before.slice(0, -1));
    setPicked(-1);
    setNote('');
  };
  const remove = (i: number) => {
    change(removeStop(draft, i));
    setPicked(-1);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !mapLayout) return;
    fitCanvas(canvas, ctx, viewPx);
    drawCityMap(ctx, mapLayout, view);
    const way = plan?.way ?? [];
    if (way.length > 1) {
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath();
      way.forEach((p, i) => {
        const { x, y } = worldToMap(view, p.x, p.z);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = '#0d131d';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = HUD_COLORS.accent;
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }
    const px = CANVAS_PX / viewPx;
    const bad = plan?.fault && 'stop' in plan.fault ? plan.fault.stop : -1;
    // The start last: it is on top where a loop comes back to it.
    for (let i = stops.length - 1; i >= 0; i--) {
      const { x, y } = worldToMap(view, stops[i].x, stops[i].z);
      const finish = i === stops.length - 1 && i > 0 && !loop;
      ctx.beginPath();
      ctx.arc(x, y, STOP_PX * px, 0, Math.PI * 2);
      ctx.fillStyle = i === bad ? '#f87171' : i === 0 ? '#4ade80' : finish ? '#ffffff' : HUD_COLORS.accent;
      ctx.fill();
      ctx.strokeStyle = i === picked ? '#22d3ee' : '#0b0e11';
      ctx.lineWidth = (i === picked ? 3.5 : 2) * px;
      ctx.stroke();
      ctx.fillStyle = '#0b0e11';
      ctx.font = `bold ${13 * px}px "Archivo Narrow", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(i === 0 ? 'S' : finish ? 'F' : String(i), x, y + 0.5);
      if (i !== held) continue;
      ctx.beginPath();
      ctx.arc(x, y, HELD_RING_PX * px, 0, Math.PI * 2);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 2.5 * px;
      ctx.stroke();
    }
  }, [mapLayout, view, viewPx, plan, stops, loop, picked, held]);

  /** Where on the map a point of the window is, as shares of its side. */
  const onMap = (clientX: number, clientY: number) => {
    const rect = rectOnStage(getStage(), canvasRef.current!.getBoundingClientRect());
    const at = toStage(getStage(), clientX, clientY);
    return { x: (at.x - rect.x) / Math.max(1, rect.w), y: (at.y - rect.y) / Math.max(1, rect.h) };
  };

  const letGo = () => {
    holdRef.current = null;
    setHeld(-1);
  };

  const tap = (at: { x: number; y: number }, kind: Hold['kind']) => {
    if (!graph) return;
    const stop = stopAt(view, viewPx, stops, at, REACH_PX[kind].tap);
    if (stop === 0 && stops.length > 1 && !loop && picked !== 0) {
      change({ ...draft, loop: true });
      setPicked(-1);
    } else if (stop >= 0) setPicked(stop === picked ? -1 : stop);
    else {
      const next = addStop(draft, graph, mapToWorld(view, at.x, at.y));
      setPicked(-1);
      if (next) change(next);
      else setNote(stops.length >= RACE_CHOICES.own.stops ? `That is as many stops as a race can have: ${RACE_CHOICES.own.stops}.` : 'No street corner there. Raised roads have none to stop at.');
    }
  };

  const ready = !!plan?.mission;
  const full = !!world?.ownRaces.full && !world.ownRaces.list().some((r) => r.id === draft.id);
  const save = (drive: boolean) => {
    if (!world || !ready || full) return;
    const { id } = world.ownRaces.save({ ...draft, title: title.trim() || 'My race' });
    world.ownRaces.draft = null;
    onClose(id);
    if (!drive) return;
    world.startMission(id);
    onDrive();
  };

  const status = note || (plan?.fault ? faultWords(plan.fault, draft) : full ? `You have ${RACE_CHOICES.own.kept} races in this city. Delete one first.` : '');
  const checkpoints = Math.max(0, stops.length - (loop ? 1 : 2));

  return (
    <div className={`flex h-full gap-3 ${page.beside ? '' : 'flex-col'}`} style={{ padding: page.pad }} data-testid="race-maker">
      <div className="relative shrink-0 touch-none select-none self-center overflow-hidden bg-[#0c131d]" style={{ width: page.mapPx, height: page.mapPx }}>
        <canvas
          ref={canvasRef}
          className="block h-full w-full cursor-crosshair"
          onPointerDown={(e) => {
            if ((e.button !== 0 && e.pointerType === 'mouse') || pinching()) return;
            const kind = e.pointerType === 'mouse' ? 'mouse' : 'touch';
            const at = toStage(getStage(), e.clientX, e.clientY);
            holdRef.current = { pointerId: e.pointerId, kind, x: at.x, y: at.y, moved: false, stop: stopAt(view, viewPx, stops, onMap(e.clientX, e.clientY), REACH_PX[kind].hold) };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const hold = holdRef.current;
            if (!hold || hold.pointerId !== e.pointerId || pinching()) return;
            const at = toStage(getStage(), e.clientX, e.clientY);
            const [dx, dy] = [at.x - hold.x, at.y - hold.y];
            if (!hold.moved) {
              if (Math.hypot(dx, dy) < STILL_PX[hold.kind]) return;
              hold.moved = true;
              if (hold.stop >= 0) {
                change(draft);
                setHeld(hold.stop);
                setPicked(-1);
              }
            }
            hold.x = at.x;
            hold.y = at.y;
            if (hold.stop < 0) panByPixels(dx, dy);
            else if (graph) {
              const to = onMap(e.clientX, e.clientY);
              const place = mapToWorld(view, to.x, to.y);
              setDraft((now) => moveStop(now, graph, hold.stop, place));
            }
          }}
          onPointerUp={(e) => {
            const hold = holdRef.current;
            letGo();
            if (hold && hold.pointerId === e.pointerId && !hold.moved) tap(onMap(e.clientX, e.clientY), hold.kind);
          }}
          onPointerCancel={letGo}
        />
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain" style={{ touchAction: 'pan-y' }}>
        <div className="flex items-center gap-2">
          <Action icon={<ArrowLeft className="h-4 w-4" />} label="Back" onClick={() => {
            if (world) world.ownRaces.draft = null;
            onClose(null);
          }} />
          <input
            type="text"
            aria-label="Name of the race"
            value={title}
            maxLength={LONGEST_TITLE}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            className="h-11 min-w-0 flex-1 border border-slate-700 bg-slate-900 px-2.5 text-sm font-semibold text-white focus:border-amber-400 focus:outline-none"
          />
        </div>

        <p role="status" className={`min-h-10 text-sm leading-snug ${status ? 'text-amber-300' : 'text-slate-200'}`}>
          {status || (picked >= 0 ? `You picked ${stopName(draft, picked)}. Drag it to another corner, or remove it.` : `${((plan?.lengthM ?? 0) / 1000).toFixed(1)} km${loop ? ` over ${laps} laps` : ''}, ${checkpoints} ${checkpoints === 1 ? 'checkpoint' : 'checkpoints'}${loop ? '' : '. Tap the start to make it a loop'}.`)}
        </p>

        <div className="flex flex-wrap gap-1.5">
          <Action icon={<Undo2 className="h-4 w-4" />} label="Undo" disabled={before.length === 0} onClick={undo} />
          <Action icon={<Trash2 className="h-4 w-4" />} label={picked >= 0 ? 'Remove it' : 'Remove last'} disabled={stops.length === 0} onClick={() => remove(picked >= 0 ? picked : stops.length - 1)} />
          <Action icon={<Repeat className="h-4 w-4" />} label="Loop" pressed={loop} disabled={stops.length < 2} onClick={() => change({ ...draft, loop: !loop })} />
          <Action icon={<Minus className="h-4 w-4" />} name="Zoom out" disabled={view.zoom <= MIN_ZOOM + 0.01} onClick={() => zoomBy(1 / ZOOM_STEP)} />
          <Action icon={<Plus className="h-4 w-4" />} name="Zoom in" disabled={view.zoom >= MAX_ZOOM - 0.01} onClick={() => zoomBy(ZOOM_STEP)} />
        </div>

        {loop && (
          <div role="group" aria-label="Laps" className="flex items-center gap-1.5">
            <span className="w-12 shrink-0 text-sm text-slate-300">Laps</span>
            {[...new Set([...RACE_CHOICES.laps, laps])].sort((a, b) => a - b).map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={n === laps}
                onClick={() => n !== laps && change({ ...draft, laps: n })}
                className={`h-11 flex-1 cursor-pointer border text-sm font-semibold ${n === laps ? 'border-amber-400 bg-amber-500 text-slate-950' : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'}`}
              >
                {n}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          <Action icon={<Save className="h-4 w-4" />} label="Save" disabled={!ready || full} onClick={() => save(false)} />
          <button
            type="button"
            disabled={!ready || full || !world?.canDriveOwnRaces}
            onClick={() => save(true)}
            className="flex h-11 cursor-pointer items-center gap-1.5 bg-amber-500 px-3.5 text-sm font-bold text-slate-950 hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Play className="h-4 w-4 fill-current" />
            Save and drive
          </button>
        </div>
        <p className="text-xs leading-snug text-slate-400">
          Your races are kept on this device. They count toward nothing in the garage and have no small goals or leaderboard, only your own best time. Two fingers or the wheel zoom the map.
        </p>
        <MapCredit text={mapLayout?.attribution} className="mt-auto text-[10px] text-slate-400" />
      </div>
    </div>
  );
}

function Action({ icon, label, name, pressed, disabled, onClick }: { icon: ReactNode; label?: string; name?: string; pressed?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 border px-2.5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-35 ${pressed ? 'border-amber-400 bg-amber-500 text-slate-950' : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-400'}`}
    >
      {icon}
      {label}
    </button>
  );
}
