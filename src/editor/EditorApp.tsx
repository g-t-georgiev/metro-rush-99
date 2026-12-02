import { ContentFormat } from '@metro/content';
import { useMemo, useRef, useState } from 'react';
import { DEFAULT_LEVEL_ID, listLevels } from '../game/content/levels';
import { DEFAULT_THEME_ID, listThemes, themeMapColors } from '../game/content/themes';
import { ALL_LAYERS, PlanLayers, PlanScene } from './planDraw';
import { PlanCanvas } from './PlanCanvas';
import { OpenedLevel, openBundledLevel, openLevelText } from './levelSource';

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
  'bg-slate-900 border border-slate-700 text-slate-200 text-sm px-3 py-1.5 hover:border-amber-400 hover:text-amber-300 cursor-pointer';

/** The level editor (roadmap phase 2). 2.1: open a level, validate it, and look at its plan. */
export function EditorApp() {
  const [opened, setOpened] = useState<OpenedLevel>(() => openBundledLevel(DEFAULT_LEVEL_ID));
  const [themeId, setThemeId] = useState(() => opened.level?.theme ?? DEFAULT_THEME_ID);
  const [missionId, setMissionId] = useState<string | null>(() => opened.level?.missions[0]?.id ?? null);
  const [layers, setLayers] = useState<PlanLayers>(ALL_LAYERS);
  const [fitKey, setFitKey] = useState(0);
  const [cursor, setCursor] = useState<{ x: number; z: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const fileRef = useRef<HTMLInputElement>(null);

  const open = (next: OpenedLevel) => {
    setOpened(next);
    if (next.level) {
      if (THEMES.some((t) => t.id === next.level!.theme)) setThemeId(next.level.theme);
      setMissionId(next.level.missions[0]?.id ?? null);
    }
    setFitKey((k) => k + 1);
  };
  const openFile = async (file: File) => open(openLevelText(await file.text(), file.name));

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
  const bundledId = LEVELS.some((l) => l.id === level?.id && opened.source.startsWith('levels/')) ? level!.id : '';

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
          onChange={(e) => e.target.value && open(openBundledLevel(e.target.value))}
        >
          {bundledId === '' && <option value="">{opened.source}</option>}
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
        <a href="../" className="ml-auto text-sm text-slate-400 hover:text-amber-300">
          Back to the game
        </a>
      </header>

      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <main className="relative flex-1 min-h-[50vh] md:min-h-0">
          <PlanCanvas
            scene={scene}
            fitKey={fitKey}
            onFile={(f) => void openFile(f)}
            onCursor={(w, pxPerM) => {
              setCursor(w);
              setZoom(pxPerM);
            }}
          />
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
              Drag to pan, scroll or pinch to zoom. Drop a level file on the plan to open it.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
