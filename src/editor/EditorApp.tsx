import { ContentFormat } from '@metro/content';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ROAD_HALF_WIDTH_M } from '../game/cityBake';
import { GAME_CONTENT } from '../game/content/catalog';
import { DEFAULT_LEVEL_ID, listLevels } from '../game/content/levels';
import { DEFAULT_THEME_ID, listThemes, themeMapColors } from '../game/content/themes';
import { ALL_LAYERS, PlanLayers, PlanScene } from './planDraw';
import { PlanCanvas, PlanTool } from './PlanCanvas';
import {
  addRoad,
  blockAt,
  blockCells,
  BlockFill,
  EditResult,
  LevelDoc,
  moveRoad,
  paintBlock,
  removeRoad,
  RoadAxis,
  roadAt,
  roadList,
  snapRoad,
} from './levelEdits';
import { bundledLevelFile, openLevelData } from './levelSource';
import { PlanView, worldToScreen } from './viewport';

const LEVELS = listLevels();
const THEMES = listThemes();
const LAYER_NAMES: Array<[keyof PlanLayers, string]> = [
  ['grid', 'Grid'],
  ['ground', 'Ground'],
  ['roads', 'Roads'],
  ['structures', 'Structures'],
  ['props', 'Props'],
  ['markers', 'Markers'],
  ['zones', 'Zones'],
  ['transit', 'Transit'],
];

const selectClass = 'bg-slate-900 border border-slate-700 text-slate-200 text-sm px-2 py-1.5 rounded-none';
const buttonClass =
  'bg-slate-900 border border-slate-700 text-slate-200 text-sm px-3 py-1.5 hover:border-amber-400 hover:text-amber-300 cursor-pointer disabled:opacity-40 disabled:cursor-default disabled:hover:border-slate-700 disabled:hover:text-slate-200';

/** The level editor (roadmap phase 2): open and validate a level, lay out its roads and paint its blocks. */
export function EditorApp() {
  const [history, setHistory] = useState<History>(() => fresh(bundledDoc(DEFAULT_LEVEL_ID)));
  const current = history.stack[history.index];
  const opened = useMemo(
    () =>
      current.parseErrors
        ? { source: current.source, level: null, bake: null, catalog: GAME_CONTENT, errors: current.parseErrors }
        : openLevelData(current.data, current.source),
    [current],
  );
  const [themeId, setThemeId] = useState(() => opened.level?.theme ?? DEFAULT_THEME_ID);
  const [missionId, setMissionId] = useState<string | null>(() => opened.level?.missions[0]?.id ?? null);
  const [layers, setLayers] = useState<PlanLayers>(ALL_LAYERS);
  const [fitKey, setFitKey] = useState(0);
  const [cursor, setCursor] = useState<{ x: number; z: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [toolName, setToolName] = useState<ToolName>('pan');
  const [axis, setAxis] = useState<RoadAxis>('avenue');
  const [fill, setFill] = useState<BlockFill>('buildings');
  const [dragRoad, setDragRoad] = useState<{ index: number; pos: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const painted = useRef(new Set<string>());
  const fileRef = useRef<HTMLInputElement>(null);

  // The level as written in its file, while it is valid enough to edit.
  const doc = opened.level ? (current.data as LevelDoc) : null;
  const dirty = history.index !== history.savedIndex;

  const open = (next: DocState) => {
    setHistory(fresh(next));
    setDragRoad(null);
    const level = next.parseErrors ? null : openLevelData(next.data, next.source).level;
    if (level) {
      if (THEMES.some((t) => t.id === level.theme)) setThemeId(level.theme);
      setMissionId(level.missions[0]?.id ?? null);
    }
    setFitKey((k) => k + 1);
  };
  const openFile = async (file: File) => {
    if (dirty && !window.confirm('Discard your unsaved changes?')) return;
    open(parseDoc(await file.text(), file.name));
  };
  const commit = (r: EditResult) => {
    if (!r.ok) {
      setNotice(r.error);
      return;
    }
    if (r.doc === current.data) return;
    setNotice(null);
    setHistory((h) => {
      const stack = [...h.stack.slice(0, h.index + 1), { source: h.stack[h.index].source, data: r.doc }].slice(-MAX_UNDO);
      // A saved version past the undo point is gone once a new edit branches off.
      const saved = h.savedIndex > h.index ? -1 : h.savedIndex - (h.index + 2 - stack.length);
      return { stack, index: stack.length - 1, savedIndex: saved };
    });
  };
  const undo = () => setHistory((h) => (h.index > 0 ? { ...h, index: h.index - 1 } : h));
  const redo = () => setHistory((h) => (h.index < h.stack.length - 1 ? { ...h, index: h.index + 1 } : h));
  const download = () => {
    if (!doc) return;
    const blob = new Blob([JSON.stringify(doc, null, 2) + '\n'], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${String(doc.id)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setHistory((h) => ({ ...h, savedIndex: h.index }));
  };

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if (!mod && !e.altKey) {
        const next = TOOL_KEYS[e.key.toLowerCase()];
        if (next) setToolName(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const cells = useMemo(() => (doc ? blockCells(doc) : []), [doc]);
  const along = (w: { x: number; z: number }) => (axis === 'avenue' ? w.x : w.z);

  const tool = useMemo<PlanTool | null>(() => {
    if (!doc || toolName === 'pan') return null;
    if (toolName === 'road') {
      return {
        cursor: 'cursor-crosshair',
        down: (w, button) => {
          const idx = roadAt(doc, axis, w.x, w.z);
          if (button === 2) {
            if (idx !== null) commit(removeRoad(doc, axis, idx));
            return true;
          }
          if (idx !== null) setDragRoad({ index: idx, pos: roadList(doc, axis)[idx] });
          else commit(addRoad(doc, axis, along(w)));
          return true;
        },
        move: (w) => setDragRoad((d) => (d ? { ...d, pos: snapRoad(along(w)) } : d)),
        up: (w) => {
          if (dragRoad) commit(moveRoad(doc, axis, dragRoad.index, along(w)));
          setDragRoad(null);
        },
        overlay: (ctx, view) => {
          const h = doc.bounds.halfExtent;
          if (dragRoad) return drawRoadBand(ctx, view, axis, dragRoad.pos, h, '#f59e0b', 0.35);
          if (!cursor) return;
          const idx = roadAt(doc, axis, cursor.x, cursor.z);
          if (idx !== null) return drawRoadBand(ctx, view, axis, roadList(doc, axis)[idx], h, '#f59e0b', 0.25);
          const ok = addRoad(doc, axis, along(cursor)).ok;
          drawRoadBand(ctx, view, axis, snapRoad(along(cursor)), h, ok ? '#4ade80' : '#f43f5e', 0.2);
        },
      };
    }
    const paintAt = (w: { x: number; z: number }) => {
      const cell = blockAt(cells, w.x, w.z);
      if (!cell || painted.current.has(cell.key)) return;
      painted.current.add(cell.key);
      commit(paintBlock(doc, cell, fill, opened.catalog));
    };
    return {
      cursor: 'cursor-cell',
      down: (w, button) => {
        if (button !== 0) return false;
        painted.current = new Set();
        paintAt(w);
        return true;
      },
      move: paintAt,
      overlay: (ctx, view) => {
        ctx.strokeStyle = 'rgba(148,163,184,0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        for (const c of cells) strokeCell(ctx, view, c);
        ctx.setLineDash([]);
        const hover = cursor ? blockAt(cells, cursor.x, cursor.z) : null;
        if (hover) {
          ctx.fillStyle = `${FILL_COLORS[fill]}33`;
          ctx.strokeStyle = FILL_COLORS[fill];
          ctx.lineWidth = 2;
          const a = worldToScreen(view, hover.x0, hover.z0);
          const b = worldToScreen(view, hover.x1, hover.z1);
          ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
          ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
        }
      },
    };
  }, [doc, toolName, axis, fill, dragRoad, cursor, cells, opened.catalog]);

  const scene = useMemo<PlanScene | null>(() => {
    if (!opened.level || !opened.bake) return null;
    const theme = opened.catalog.get(ContentFormat.Theme, themeId);
    if (!theme) return null;
    return { level: opened.level, bake: opened.bake, mapColors: themeMapColors(theme, opened.catalog), layers, missionId };
  }, [opened, themeId, layers, missionId]);

  const level = opened.level;
  const counts = useMemo(() => {
    const out = new Map<string, number>();
    for (const e of level?.entities ?? []) out.set(e.kind, (out.get(e.kind) ?? 0) + 1);
    return [...out.entries()].sort((a, b) => b[1] - a[1]);
  }, [level]);
  const bundledId =
    !dirty && LEVELS.some((l) => l.id === level?.id && opened.source.startsWith('levels/')) ? level!.id : '';

  return (
    <div className="h-dvh w-full flex flex-col bg-slate-950 text-slate-100">
      <header className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-slate-800 bg-slate-900/80">
        <h1 className="font-[family-name:var(--font-display)] text-amber-400 text-lg font-bold mr-2 tracking-wide">
          Level editor
        </h1>
        <label className="sr-only" htmlFor="level-select">
          Level
        </label>
        <select
          id="level-select"
          className={selectClass}
          value={bundledId}
          onChange={(e) => {
            if (!e.target.value || (dirty && !window.confirm('Discard your unsaved changes?'))) return;
            open(bundledDoc(e.target.value));
          }}
        >
          {bundledId === '' && <option value="">{dirty ? `${opened.source} (edited)` : opened.source}</option>}
          {LEVELS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <button type="button" className={buttonClass} onClick={() => fileRef.current?.click()}>
          Open JSON…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openFile(f);
            e.target.value = '';
          }}
        />
        <label className="sr-only" htmlFor="theme-select">
          Theme
        </label>
        <select id="theme-select" className={selectClass} value={themeId} onChange={(e) => setThemeId(e.target.value)}>
          {THEMES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <button type="button" className={buttonClass} onClick={() => setFitKey((k) => k + 1)}>
          Fit
        </button>
        <span className="w-px h-6 bg-slate-700 mx-1" aria-hidden />
        <button type="button" className={buttonClass} onClick={undo} disabled={history.index === 0} title="Undo (Ctrl+Z)">
          Undo
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={redo}
          disabled={history.index >= history.stack.length - 1}
          title="Redo (Ctrl+Shift+Z)"
        >
          Redo
        </button>
        <button type="button" className={buttonClass} onClick={download} disabled={!doc} title="Download the level as JSON">
          Download{dirty ? ' •' : ''}
        </button>
        <a href="../" className="ml-auto text-sm text-slate-400 hover:text-amber-300">
          Back to the game
        </a>
      </header>

      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <main className="relative flex-1 min-h-[50vh] md:min-h-0">
          <PlanCanvas
            scene={scene}
            tool={tool}
            fitKey={fitKey}
            onFile={(f) => void openFile(f)}
            onCursor={(w, pxPerM) => {
              setCursor(w);
              setZoom(pxPerM);
            }}
          />
          <div className="absolute left-2 top-2 flex flex-col gap-1.5 items-start" role="toolbar" aria-label="Tools">
            <div className="flex bg-slate-950/90 border border-slate-700">
              {TOOLS.map(([name, label, key]) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={toolName === name}
                  title={`${label} (${key.toUpperCase()})`}
                  onClick={() => setToolName(name)}
                  className={`px-3 py-1.5 text-sm cursor-pointer ${
                    toolName === name ? 'bg-amber-500 text-slate-950 font-semibold' : 'text-slate-300 hover:text-amber-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {toolName === 'road' && (
              <div className="flex items-center gap-2 bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-300">
                {(['avenue', 'street'] as const).map((a) => (
                  <label key={a} className="flex items-center gap-1 cursor-pointer capitalize">
                    <input type="radio" name="axis" checked={axis === a} onChange={() => setAxis(a)} className="accent-amber-500" />
                    {a === 'avenue' ? 'Avenue (north–south)' : 'Street (east–west)'}
                  </label>
                ))}
                <span className="text-slate-500">Click to add, drag to move, right-click to remove</span>
              </div>
            )}
            {toolName === 'paint' && (
              <div className="flex items-center gap-2 bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-300">
                {FILLS.map(([f, label]) => (
                  <label key={f} className="flex items-center gap-1 cursor-pointer">
                    <input type="radio" name="fill" checked={fill === f} onChange={() => setFill(f)} className="accent-amber-500" />
                    <span className="inline-block w-2.5 h-2.5" style={{ background: FILL_COLORS[f] }} />
                    {label}
                  </label>
                ))}
                <span className="text-slate-500">Click or drag over blocks</span>
              </div>
            )}
          </div>
          {notice && (
            <div
              role="status"
              className="absolute left-1/2 -translate-x-1/2 bottom-10 bg-rose-950/95 border border-rose-500 text-rose-100 text-sm px-3 py-1.5"
            >
              {notice}
            </div>
          )}
          {!scene && (
            <div className="absolute inset-0 flex items-center justify-center text-slate-400 text-sm pointer-events-none">
              Fix the problems listed to see the plan.
            </div>
          )}
          <div className="absolute left-2 bottom-2 bg-slate-950/85 border border-slate-800 px-2 py-1 font-mono text-xs text-slate-300">
            {cursor ? `x ${cursor.x.toFixed(1)}  z ${cursor.z.toFixed(1)}` : 'x –  z –'} · {zoom.toFixed(2)} px/m
          </div>
        </main>

        <aside className="md:w-80 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 bg-slate-900/60 overflow-y-auto max-h-[45vh] md:max-h-none text-sm">
          <section className="p-3 border-b border-slate-800" aria-labelledby="problems-h">
            <h2 id="problems-h" className="text-xs font-semibold text-amber-400 mb-1.5">
              Validation
            </h2>
            {opened.errors.length === 0 ? (
              <p className="text-emerald-400" data-testid="valid">
                No problems found.
              </p>
            ) : (
              <ul className="space-y-1.5" data-testid="problems">
                {opened.errors.map((e, i) => (
                  <li key={i} className="font-mono text-xs text-rose-300 break-words">
                    {e}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {level && (
            <section className="p-3 border-b border-slate-800" aria-labelledby="level-h">
              <h2 id="level-h" className="text-xs font-semibold text-amber-400 mb-1.5">
                {level.name}
              </h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                <dt className="text-slate-400">File</dt>
                <dd className="font-mono truncate" title={opened.source}>
                  {opened.source}
                </dd>
                <dt className="text-slate-400">Size</dt>
                <dd>
                  {level.bounds.halfExtent * 2} × {level.bounds.halfExtent * 2} m
                </dd>
                <dt className="text-slate-400">Roads</dt>
                <dd>
                  {level.roads.grid.avenuesX.length} avenues, {level.roads.grid.streetsZ.length} streets
                </dd>
                {counts.map(([kind, n]) => (
                  <div key={kind} className="contents">
                    <dt className="text-slate-400 capitalize">{kind}</dt>
                    <dd>{n}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          {level && level.missions.length > 0 && (
            <section className="p-3 border-b border-slate-800" aria-labelledby="missions-h">
              <h2 id="missions-h" className="text-xs font-semibold text-amber-400 mb-1.5">
                Missions
              </h2>
              <ul className="space-y-1">
                {level.missions.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => setMissionId(missionId === m.id ? null : m.id)}
                      className={`w-full text-left px-2 py-1 border cursor-pointer ${
                        missionId === m.id ? 'border-pink-400 bg-pink-500/10 text-pink-200' : 'border-slate-800 text-slate-300'
                      }`}
                    >
                      <span className="font-semibold">{m.title}</span>
                      <span className="text-slate-500 text-xs"> · {m.checkpoints.length} checkpoints</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="p-3" aria-labelledby="layers-h">
            <h2 id="layers-h" className="text-xs font-semibold text-amber-400 mb-1.5">
              Layers
            </h2>
            <div className="grid grid-cols-2 gap-1">
              {LAYER_NAMES.map(([key, name]) => (
                <label key={key} className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={layers[key]}
                    onChange={(e) => setLayers({ ...layers, [key]: e.target.checked })}
                    className="accent-amber-500"
                  />
                  {name}
                </label>
              ))}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              Drag to pan (middle-drag while a tool is on), scroll or pinch to zoom. Keys: V pan, R roads, B blocks, Ctrl+Z undo. Drop a level file on the plan to open it.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}

type ToolName = 'pan' | 'road' | 'paint';
const TOOLS: Array<[ToolName, string, string]> = [
  ['pan', 'Pan', 'v'],
  ['road', 'Roads', 'r'],
  ['paint', 'Blocks', 'b'],
];
const TOOL_KEYS: Record<string, ToolName> = { v: 'pan', escape: 'pan', r: 'road', b: 'paint' };
const FILLS: Array<[BlockFill, string]> = [
  ['buildings', 'Buildings'],
  ['park', 'Park'],
  ['plaza', 'Plaza'],
  ['empty', 'Clear'],
];
const FILL_COLORS: Record<BlockFill, string> = { buildings: '#f59e0b', park: '#4ade80', plaza: '#94a3b8', empty: '#f43f5e' };
const MAX_UNDO = 200;

/** One version of the open file: its data as written, or why it could not be read. */
interface DocState {
  source: string;
  data: unknown;
  parseErrors?: string[];
}
interface History {
  stack: DocState[];
  index: number;
  /** The version last opened or downloaded; -1 when it fell off the undo stack. */
  savedIndex: number;
}

const fresh = (doc: DocState): History => ({ stack: [doc], index: 0, savedIndex: 0 });

function bundledDoc(id: string): DocState {
  const file = bundledLevelFile(id);
  return file ? { source: file.source, data: file.data } : { source: `levels/${id}`, data: null, parseErrors: [`no bundled level "${id}"`] };
}

function parseDoc(text: string, source: string): DocState {
  try {
    return { source, data: JSON.parse(text) };
  } catch (err) {
    return { source, data: null, parseErrors: [`${source}: (root): invalid JSON: ${(err as Error).message}`] };
  }
}

/** A road's 20 m band across the map, in screen pixels. */
function drawRoadBand(
  ctx: CanvasRenderingContext2D,
  view: PlanView,
  axis: RoadAxis,
  pos: number,
  h: number,
  color: string,
  alpha: number,
): void {
  const a = axis === 'avenue' ? worldToScreen(view, pos - ROAD_HALF_WIDTH_M, -h) : worldToScreen(view, -h, pos - ROAD_HALF_WIDTH_M);
  const b = axis === 'avenue' ? worldToScreen(view, pos + ROAD_HALF_WIDTH_M, h) : worldToScreen(view, h, pos + ROAD_HALF_WIDTH_M);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  ctx.fillStyle = color;
  ctx.font = '700 12px "JetBrains Mono", monospace';
  const label = `${axis === 'avenue' ? 'x' : 'z'} = ${pos} m`;
  if (axis === 'avenue') ctx.fillText(label, b.x + 6, Math.max(a.y, 0) + 70);
  else ctx.fillText(label, Math.max(a.x, 0) + 110, a.y - 6);
}

function strokeCell(ctx: CanvasRenderingContext2D, view: PlanView, c: { x0: number; z0: number; x1: number; z1: number }) {
  const a = worldToScreen(view, c.x0, c.z0);
  const b = worldToScreen(view, c.x1, c.z1);
  ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
}
