import { ContentFormat, formatContentJson } from '@metro/content';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ROAD_HALF_WIDTH_M } from '../game/cityBake';
import { GAME_CONTENT } from '../game/content/catalog';
import { DEFAULT_LEVEL_ID, listLevels } from '../game/content/levels';
import { writePlaytest } from '../game/content/playtest';
import { DEFAULT_THEME_ID, listThemes, themeMapColors } from '../game/content/themes';
import { ALL_LAYERS, PlanLayers, PlanScene } from './planDraw';
import { PlanCanvas, PlanTool } from './PlanCanvas';
import { entityOutlines, EntityShape, pickEntity } from './entityPick';
import { Inspector } from './Inspector';
import { SchemaForm } from './SchemaForm';
import { levelFields, missionFields, populationFields } from './schemaFields';
import { errorTarget, levelWarnings } from './levelWarnings';
import {
  addCheckpoint,
  addMission,
  addRoad,
  duplicateEntity,
  removeCheckpoint,
  removeMission,
  setLevelField,
  setMissionField,
  setPopulationField,
  shiftCheckpoint,
  shiftMission,
  entityAnchor,
  hasYaw,
  moveEntityTo,
  placeEntity,
  removeEntity,
  rotateEntityTo,
  setEntityField,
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
import { probeDevSave, saveToRepo } from './devSave';
import { Preview3D, PreviewSelection } from './Preview3D';

const LEVELS = listLevels();
const PREFABS = GAME_CONTENT.all(ContentFormat.Structure)
  .map((s) => ({ id: s.id, name: s.name ?? s.id, kind: s.kind }))
  .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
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
  ['walkers', 'Walker paths'],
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
  const [selected, setSelected] = useState<number | null>(null);
  const [tab, setTab] = useState<SideTab>('edit');
  const [placing, setPlacing] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode());
  /** The drag in progress with the select tool: moving (grab offset) or turning a selected entity. */
  const grab = useRef<{ mode: 'move' | 'rotate'; index: number; dx: number; dz: number; pushed: boolean } | null>(null);
  const painted = useRef(new Set<string>());
  const fileRef = useRef<HTMLInputElement>(null);

  // The level as written in its file, while it is valid enough to edit.
  const doc = opened.level ? (current.data as LevelDoc) : null;
  const dirty = history.index !== history.savedIndex;

  const open = (next: DocState) => {
    setHistory(fresh(next));
    setDragRoad(null);
    setSelected(null);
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
  /** Applies an edit; `replace` folds it into the last step (one undo step per drag). */
  const commit = (r: EditResult, replace = false) => {
    if (!r.ok) {
      setNotice(r.error);
      return;
    }
    if (r.doc === current.data) return;
    setNotice(null);
    setHistory((h) => {
      if (replace && h.index > 0) {
        const stack = [...h.stack.slice(0, h.index), { source: h.stack[h.index].source, data: r.doc }];
        return { stack, index: h.index, savedIndex: h.savedIndex === h.index ? -1 : h.savedIndex };
      }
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
    const blob = new Blob([formatContentJson(doc)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${String(doc.id)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setHistory((h) => ({ ...h, savedIndex: h.index }));
  };

  const [canSave, setCanSave] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    void probeDevSave().then((ok) => live && setCanSave(ok));
    return () => {
      live = false;
    };
  }, []);
  const save = async () => {
    if (!doc || saving) return;
    const at = history.index;
    setSaving(true);
    const result = await saveToRepo(doc);
    setSaving(false);
    if (!result.ok) {
      setNotice(`Not saved: ${result.errors[0] ?? 'unknown error'}`);
      return;
    }
    rememberSaved(doc);
    setHistory((h) => ({ ...h, savedIndex: h.index === at ? at : h.savedIndex }));
    setNotice(result.created ? `Saved ${result.file} (new level: reload the game to see it in its level list)` : `Saved ${result.file}`);
  };

  // Play-test: the game tab opened from here follows every valid edit.
  const [playtesting, setPlaytesting] = useState(false);
  const lastSent = useRef<LevelDoc | null>(null);
  const playtest = () => {
    if (!doc) return;
    if (!sendPlaytest(opened.source, doc)) {
      setNotice('Play-test needs local storage, which this browser has turned off');
      return;
    }
    lastSent.current = doc;
    setPlaytesting(true);
    window.open(`${import.meta.env.BASE_URL}?playtest=1`, 'metro-rush-playtest');
  };
  const validDoc = opened.errors.length === 0 ? doc : null;
  useEffect(() => {
    if (!playtesting || !validDoc || validDoc === lastSent.current) return;
    const t = setTimeout(() => {
      lastSent.current = validDoc;
      sendPlaytest(opened.source, validDoc);
    }, 400);
    return () => clearTimeout(t);
  }, [playtesting, validDoc, opened.source]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (canSave) void save();
      else download();
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
    const sel = doc && selected !== null && doc.entities?.[selected] ? selected : null;
    if (sel !== null && doc) {
      const e0 = doc.entities![sel];
      const a = entityAnchor(e0);
      const step = e.shiftKey ? 10 : 1;
      const nudge: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const r = removeEntity(doc, sel);
        commit(r);
        if (r.ok) setSelected(null);
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const r = duplicateEntity(doc, sel);
        commit(r);
        if (r.ok) setSelected(r.doc.entities!.length - 1);
        return;
      }
      if (!mod && nudge[e.key]) {
        e.preventDefault();
        commit(moveEntityTo(doc, sel, a.x + nudge[e.key][0], a.z + nudge[e.key][1]));
        return;
      }
      if (!mod && (e.key === 'q' || e.key === 'e') && hasYaw(e0)) {
        const yaw = (e0 as { yawRad?: number }).yawRad ?? 0;
        commit(rotateEntityTo(doc, sel, yaw + ((e.key === 'e' ? 1 : -1) * Math.PI) / 12));
        return;
      }
    }
    if (e.key === 'Escape') {
      setSelected(null);
      setPlacing(null);
    }
    window.dispatchEvent(new CustomEvent('editor-key', { detail: e }));
  };

  useEffect(() => {
    const onRaw = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener('keydown', onRaw);
    return () => window.removeEventListener('keydown', onRaw);
  }, []);

  useEffect(() => {
    const onKey = (ev: Event) => {
      const e = (ev as CustomEvent<KeyboardEvent>).detail;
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
    window.addEventListener('editor-key', onKey);
    return () => window.removeEventListener('editor-key', onKey);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const cells = useMemo(() => (doc ? blockCells(doc) : []), [doc]);
  const along = (w: { x: number; z: number }) => (axis === 'avenue' ? w.x : w.z);

  const outlines = useMemo(() => (doc ? entityOutlines(doc, opened.catalog) : []), [doc, opened.catalog]);
  const previewSelection = useMemo<PreviewSelection | null>(() => {
    const e0 = doc && selected !== null ? doc.entities?.[selected] : undefined;
    if (!e0 || selected === null) return null;
    const a = entityAnchor(e0);
    return { index: selected, x: a.x, z: a.z, canRotate: hasYaw(e0) };
  }, [doc, selected]);
  /** A gizmo drag in the 3D preview: one undo step from its first change to its last. */
  const dragged3d = useRef(false);
  const drag3d = (first: boolean, r: EditResult) => {
    if (first) dragged3d.current = false;
    if (r.ok && r.doc === doc) return;
    commit(r, dragged3d.current);
    dragged3d.current = dragged3d.current || r.ok;
  };
  const warnings = useMemo(() => (doc && opened.bake ? levelWarnings(doc, opened.catalog, opened.bake) : []), [doc, opened]);
  const missionIndex = doc?.missions?.findIndex((m) => m.id === missionId) ?? -1;
  const markerIds = useMemo(
    () => (doc?.entities ?? []).flatMap((e) => (e.kind === 'marker' ? [e.id] : [])),
    [doc],
  );
  const goTo = (t: { entity?: number; mission?: number }) => {
    if (t.entity !== undefined) {
      setSelected(t.entity);
      setTab('edit');
      setToolName('select');
    } else if (t.mission !== undefined && doc?.missions?.[t.mission]) {
      setMissionId(doc.missions[t.mission].id);
      setTab('missions');
    }
  };

  const tool = useMemo<PlanTool | null>(() => {
    if (!doc || toolName === 'pan') return null;
    if (toolName === 'select') {
      const sel = selected !== null && doc.entities?.[selected] ? selected : null;
      const handle = (pxPerM: number) => (sel !== null ? rotateHandle(doc.entities![sel], outlines[sel].shapes[0], pxPerM) : null);
      return {
        cursor: 'cursor-default',
        down: (w, button, pxPerM) => {
          if (button !== 0) return false;
          const hnd = handle(pxPerM);
          if (sel !== null && hnd && Math.hypot(w.x - hnd.x, w.z - hnd.z) <= HANDLE_PX / pxPerM) {
            grab.current = { mode: 'rotate', index: sel, dx: 0, dz: 0, pushed: false };
            return true;
          }
          const hit = pickEntity(outlines, w.x, w.z, pxPerM);
          setSelected(hit);
          if (hit === null) return false; // empty ground: pan
          const a = entityAnchor(doc.entities![hit]);
          grab.current = { mode: 'move', index: hit, dx: a.x - w.x, dz: a.z - w.z, pushed: false };
          return true;
        },
        move: (w) => {
          const g = grab.current;
          if (!g) return;
          const e0 = doc.entities?.[g.index];
          if (!e0) return;
          let r: EditResult;
          if (g.mode === 'move') r = moveEntityTo(doc, g.index, w.x + g.dx, w.z + g.dz);
          else {
            const c = outlines[g.index].shapes[0];
            const raw = facingYaw(e0, w.x - c.x, w.z - c.z);
            r = rotateEntityTo(doc, g.index, Math.round(raw / ROTATE_SNAP) * ROTATE_SNAP);
          }
          if (r.ok && r.doc === doc) return;
          commit(r, g.pushed);
          g.pushed = g.pushed || r.ok;
        },
        up: () => {
          grab.current = null;
        },
        overlay: (ctx, view) => {
          const hover = cursor ? pickEntity(outlines, cursor.x, cursor.z, view.pxPerM) : null;
          if (hover !== null && hover !== sel) {
            ctx.strokeStyle = 'rgba(226,232,240,0.7)';
            ctx.lineWidth = 1.5;
            for (const sh of outlines[hover].shapes) strokeShape(ctx, view, sh);
          }
          if (sel === null) return;
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2;
          for (const sh of outlines[sel].shapes) strokeShape(ctx, view, sh);
          const hnd = handle(view.pxPerM);
          if (hnd) {
            const c = worldToScreen(view, outlines[sel].shapes[0].x, outlines[sel].shapes[0].z);
            const h = worldToScreen(view, hnd.x, hnd.z);
            ctx.beginPath();
            ctx.moveTo(c.x, c.y);
            ctx.lineTo(h.x, h.y);
            ctx.stroke();
            ctx.fillStyle = '#f59e0b';
            ctx.beginPath();
            ctx.arc(h.x, h.y, HANDLE_PX * 0.6, 0, Math.PI * 2);
            ctx.fill();
          }
        },
      };
    }
    if (toolName === 'checkpoint') {
      const markersOnly = new Set(['marker']);
      return {
        cursor: 'cursor-crosshair',
        down: (w, button, pxPerM) => {
          if (button !== 0) return false;
          if (missionIndex < 0) {
            setNotice('pick a mission first');
            return true;
          }
          const hit = pickEntity(outlines, w.x, w.z, pxPerM, markersOnly);
          if (hit !== null) {
            commit(addCheckpoint(doc, missionIndex, doc.entities![hit].id!));
            return true;
          }
          // Empty ground: a new marker there becomes the next checkpoint.
          const placed = placeEntity(doc, opened.catalog, null, w.x, w.z);
          if (!placed.ok) {
            commit(placed);
            return true;
          }
          const id = placed.doc.entities!.at(-1)!.id!;
          commit(addCheckpoint(placed.doc, missionIndex, id));
          return true;
        },
        overlay: (ctx, view) => {
          const hover = cursor ? pickEntity(outlines, cursor.x, cursor.z, view.pxPerM, markersOnly) : null;
          ctx.strokeStyle = '#f472b6';
          ctx.fillStyle = 'rgba(244,114,182,0.2)';
          ctx.lineWidth = 2;
          if (hover !== null) strokeShape(ctx, view, outlines[hover].shapes[0], true);
          else if (cursor) strokeShape(ctx, view, { type: 'circle', x: Math.round(cursor.x), z: Math.round(cursor.z), r: 0 }, false);
        },
      };
    }
    if (toolName === 'place') {
      const ghost = placing === MARKER_ITEM ? null : opened.catalog.get(ContentFormat.Structure, placing ?? '');
      return {
        cursor: 'cursor-copy',
        down: (w, button) => {
          if (button !== 0 || !placing) return false;
          const r = placeEntity(doc, opened.catalog, placing === MARKER_ITEM ? null : placing, w.x, w.z);
          commit(r);
          if (r.ok) setSelected(r.doc.entities!.length - 1);
          return true;
        },
        overlay: (ctx, view) => {
          if (!cursor || !placing) return;
          ctx.strokeStyle = '#4ade80';
          ctx.fillStyle = 'rgba(74,222,128,0.2)';
          ctx.lineWidth = 2;
          const x = Math.round(cursor.x);
          const z = Math.round(cursor.z);
          const sh: EntityShape = ghost
            ? { type: 'box', x, z, w: (ghost.size ?? [4, 4, 4])[0], d: (ghost.size ?? [4, 4, 4])[2], yawRad: 0 }
            : { type: 'circle', x, z, r: 0 };
          strokeShape(ctx, view, sh, true);
        },
      };
    }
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
  }, [doc, toolName, axis, fill, dragRoad, cursor, cells, opened.catalog, outlines, selected, placing, missionIndex]);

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
          className={`${selectClass} max-w-56`}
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
        <div className="flex border border-slate-700" role="group" aria-label="View">
          {VIEW_MODES.map(([m, label]) => (
            <button
              key={m}
              type="button"
              aria-pressed={viewMode === m}
              onClick={() => {
                setViewMode(m);
                saveViewMode(m);
              }}
              className={`px-2.5 py-1.5 text-sm cursor-pointer ${viewMode === m ? 'bg-amber-500 text-slate-950 font-semibold' : 'bg-slate-900 text-slate-300 hover:text-amber-300'}`}
            >
              {label}
            </button>
          ))}
        </div>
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
          Download{dirty && !canSave ? ' •' : ''}
        </button>
        {canSave && (
          <button
            type="button"
            className={buttonClass}
            onClick={() => void save()}
            disabled={!doc || saving}
            title={doc ? `Write content/levels/${String(doc.id)}/level.json (Ctrl+S)` : undefined}
          >
            {saving ? 'Saving…' : `Save to repo${dirty ? ' •' : ''}`}
          </button>
        )}
        <button
          type="button"
          className={buttonClass}
          onClick={playtest}
          disabled={!validDoc}
          title={validDoc ? 'Drive this level in the game; the game reloads it as you edit' : 'Fix the errors to play-test'}
        >
          Play-test{playtesting ? ' ●' : ''}
        </button>
        <a href="../" className="ml-auto text-sm text-slate-400 hover:text-amber-300">
          Back to the game
        </a>
      </header>

      <div className="flex-1 min-h-0 flex flex-col md:flex-row">
        <main className="relative flex-1 min-h-[50vh] md:min-h-0 flex flex-col lg:flex-row">
          <div className={`relative flex-1 min-h-0 min-w-0 ${viewMode === '3d' ? 'hidden' : ''}`} data-testid="plan-pane">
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
            {!scene && (
              <div className="absolute inset-0 flex items-center justify-center text-slate-400 text-sm pointer-events-none">
                Fix the problems listed to see the plan.
              </div>
            )}
            <div className="absolute left-2 bottom-2 bg-slate-950/85 border border-slate-800 px-2 py-1 font-mono text-xs text-slate-300">
              {cursor ? `x ${cursor.x.toFixed(1)}  z ${cursor.z.toFixed(1)}` : 'x –  z –'} · {zoom.toFixed(2)} px/m
            </div>
          </div>
          {viewMode !== 'plan' && (
            <div className="relative flex-1 min-h-[40vh] lg:min-h-0 min-w-0 border-t lg:border-t-0 lg:border-l border-slate-800">
              <Preview3D
                bake={opened.bake}
                themeId={themeId}
                outlines={outlines}
                selection={previewSelection}
                fitKey={fitKey}
                onSelect={(i) => {
                  setSelected(i);
                  if (i !== null) {
                    setTab('edit');
                    setToolName('select');
                  }
                }}
                onMove={(i, x, z, first) => {
                  if (doc) drag3d(first, moveEntityTo(doc, i, x, z));
                }}
                onTurn={(i, dx, dz, first) => {
                  const e0 = doc?.entities?.[i];
                  if (doc && e0) drag3d(first, rotateEntityTo(doc, i, Math.round(facingYaw(e0, dx, dz) / ROTATE_SNAP) * ROTATE_SNAP));
                }}
              />
            </div>
          )}
          {notice && (
            <div
              role="status"
              className={`absolute left-1/2 -translate-x-1/2 bottom-10 border text-sm px-3 py-1.5 ${
                notice.startsWith('Saved ') ? 'bg-emerald-950/95 border-emerald-500 text-emerald-100' : 'bg-rose-950/95 border-rose-500 text-rose-100'
              }`}
            >
              {notice}
            </div>
          )}
        </main>

        <aside className="md:w-80 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 bg-slate-900/60 overflow-y-auto max-h-[45vh] md:max-h-none text-sm">
          <section className="p-3 border-b border-slate-800" aria-labelledby="problems-h">
            <h2 id="problems-h" className="text-xs font-semibold text-amber-400 mb-1.5">
              Validation
            </h2>
            {opened.errors.length === 0 && warnings.length === 0 ? (
              <p className="text-emerald-400" data-testid="valid">
                No problems found.
              </p>
            ) : (
              <ul className="space-y-1" data-testid="problems">
                {opened.errors.map((e, i) => (
                  <li key={`e${i}`}>
                    <button type="button" onClick={() => goTo(errorTarget(e))} className="text-left font-mono text-xs text-rose-300 break-words hover:underline">
                      {e}
                    </button>
                  </li>
                ))}
                {warnings.map((w, i) => (
                  <li key={`w${i}`}>
                    <button type="button" onClick={() => goTo(w)} className="text-left text-xs text-amber-300 break-words hover:underline" data-testid="warning">
                      ⚠ {w.message}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div role="tablist" aria-label="Panels" className="flex border-b border-slate-800 text-xs">
            {SIDE_TABS.map(([t, label]) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`flex-1 py-2 cursor-pointer ${tab === t ? 'text-amber-300 border-b-2 border-amber-400' : 'text-slate-400 hover:text-slate-200'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'edit' && doc && selected !== null && doc.entities?.[selected] && (
            <section className="p-3 border-b border-slate-800" aria-labelledby="inspector-h">
              <h2 id="inspector-h" className="text-xs font-semibold text-amber-400 mb-1.5">
                Selected
              </h2>
              <Inspector
                entity={doc.entities[selected]}
                index={selected}
                catalog={opened.catalog}
                errors={opened.errors.filter((e) => new RegExp(`: entities\\[${selected}\\][.:]`).test(e))}
                onSet={(key, value) => commit(setEntityField(doc, selected, key, value))}
                onDelete={() => {
                  const r = removeEntity(doc, selected);
                  commit(r);
                  if (r.ok) setSelected(null);
                }}
                onDuplicate={() => {
                  const r = duplicateEntity(doc, selected);
                  commit(r);
                  if (r.ok) setSelected(r.doc.entities!.length - 1);
                }}
              />
            </section>
          )}

          {tab === 'edit' && doc && (
            <section className="p-3 border-b border-slate-800" aria-labelledby="palette-h">
              <h2 id="palette-h" className="text-xs font-semibold text-amber-400 mb-1.5">
                Place
              </h2>
              <div className="flex flex-wrap gap-1" role="listbox" aria-label="Prefabs">
                {[[MARKER_ITEM, 'Marker', 'marker'] as const, ...PREFABS.map((p) => [p.id, p.name, p.kind] as const)].map(([id, name, kind]) => (
                  <button
                    key={id}
                    type="button"
                    role="option"
                    aria-selected={toolName === 'place' && placing === id}
                    title={`${name} (${kind})`}
                    onClick={() => {
                      setPlacing(id);
                      setToolName('place');
                    }}
                    className={`text-xs px-2 py-1 border cursor-pointer ${
                      toolName === 'place' && placing === id
                        ? 'border-emerald-400 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-700 text-slate-300 hover:border-amber-400'
                    }`}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </section>
          )}

          {tab === 'level' && level && doc && (
            <section className="p-3 border-b border-slate-800 space-y-3" aria-labelledby="level-h">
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
                  {level.roads.grid?.avenuesX.length ?? 0} avenues, {level.roads.grid?.streetsZ.length ?? 0} streets, {level.roads.paths?.length ?? 0} paths
                </dd>
                {counts.map(([kind, n]) => (
                  <div key={kind} className="contents">
                    <dt className="text-slate-400 capitalize">{kind}</dt>
                    <dd>{n}</dd>
                  </div>
                ))}
              </dl>
              <SchemaForm
                fields={levelFields()}
                value={doc as Record<string, unknown>}
                labelPrefix="level "
                choicesFor={(path) => (path === 'theme' ? THEMES.map((t) => t.id) : undefined)}
                onSet={(key, value) => commit(setLevelField(doc, key, value))}
              />
            </section>
          )}

          {tab === 'population' && doc && (
            <section className="p-3 border-b border-slate-800 space-y-2" aria-labelledby="population-h">
              <h2 id="population-h" className="text-xs font-semibold text-amber-400">
                Population
              </h2>
              <p className="text-xs text-slate-500">
                Who fills the city. The level seed picks each car and walker from the weighted pools. Walker paths are drawn on the plan.
              </p>
              <SchemaForm
                fields={populationFields()}
                value={(doc.population ?? {}) as Record<string, unknown>}
                labelPrefix="population "
                choicesFor={(path) => (path === 'police.prefab' ? POLICE_CARS : undefined)}
                onSet={(key, value) => commit(setPopulationField(doc, key, value))}
              />
            </section>
          )}

          {tab === 'missions' && doc && (
            <section className="p-3 border-b border-slate-800 space-y-2" aria-labelledby="missions-h">
              <div className="flex items-center">
                <h2 id="missions-h" className="text-xs font-semibold text-amber-400">
                  Missions
                </h2>
                <button
                  type="button"
                  className="ml-auto text-xs px-2 py-0.5 border border-slate-700 hover:border-amber-400"
                  onClick={() => {
                    const r = addMission(doc);
                    commit(r);
                    if (r.ok) setMissionId(r.doc.missions!.at(-1)!.id);
                  }}
                >
                  + New mission
                </button>
              </div>
              <ul className="space-y-1">
                {(doc.missions ?? []).map((m, i) => (
                  <li key={`${m.id}-${i}`} className="flex items-stretch gap-1">
                    <button
                      type="button"
                      onClick={() => setMissionId(missionId === m.id ? null : m.id)}
                      className={`flex-1 min-w-0 text-left px-2 py-1 border cursor-pointer ${
                        missionId === m.id ? 'border-pink-400 bg-pink-500/10 text-pink-200' : 'border-slate-800 text-slate-300'
                      }`}
                    >
                      <span className="font-semibold">{m.title}</span>
                      <span className="text-slate-500 text-xs"> · {m.kind} · {(m.checkpoints ?? []).length} checkpoints</span>
                    </button>
                    <button type="button" aria-label={`move ${m.id} up`} className="px-1 text-slate-500 hover:text-amber-300" onClick={() => commit(shiftMission(doc, i, -1))}>
                      ↑
                    </button>
                    <button type="button" aria-label={`move ${m.id} down`} className="px-1 text-slate-500 hover:text-amber-300" onClick={() => commit(shiftMission(doc, i, 1))}>
                      ↓
                    </button>
                  </li>
                ))}
              </ul>
              {missionIndex >= 0 && (() => {
                const m = doc.missions![missionIndex];
                return (
                  <div className="space-y-2 pt-2 border-t border-slate-800" data-testid="mission-form">
                    <SchemaForm
                      fields={missionFields().filter((f) => f.key !== 'checkpoints')}
                      value={m as Record<string, unknown>}
                      labelPrefix="mission "
                      choicesFor={(path) => (path === 'start' ? markerIds : undefined)}
                      onSet={(key, value) => {
                        commit(setMissionField(doc, missionIndex, key, value));
                        if (key === 'id' && typeof value === 'string') setMissionId(value);
                      }}
                    />
                    <div className="flex items-center">
                      <span className="text-xs text-slate-400">Checkpoints</span>
                      <button
                        type="button"
                        aria-pressed={toolName === 'checkpoint'}
                        onClick={() => setToolName(toolName === 'checkpoint' ? 'select' : 'checkpoint')}
                        className={`ml-auto text-xs px-2 py-0.5 border ${toolName === 'checkpoint' ? 'border-pink-400 text-pink-200 bg-pink-500/10' : 'border-slate-700 hover:border-pink-400'}`}
                      >
                        {toolName === 'checkpoint' ? 'Done picking' : 'Pick on plan'}
                      </button>
                    </div>
                    {toolName === 'checkpoint' && (
                      <p className="text-xs text-pink-200/80">Click a marker to add it, or empty ground to add a new marker there.</p>
                    )}
                    <ol className="space-y-1">
                      {(m.checkpoints ?? []).map((c, j) => (
                        <li key={`${c}-${j}`} className="flex items-center gap-1 text-xs">
                          <span className="w-5 text-right text-pink-300 font-semibold">{j + 1}</span>
                          <span className="flex-1 font-mono truncate">{c}</span>
                          <button type="button" aria-label={`checkpoint ${j + 1} up`} className="px-1 text-slate-500 hover:text-amber-300" onClick={() => commit(shiftCheckpoint(doc, missionIndex, j, -1))}>
                            ↑
                          </button>
                          <button type="button" aria-label={`checkpoint ${j + 1} down`} className="px-1 text-slate-500 hover:text-amber-300" onClick={() => commit(shiftCheckpoint(doc, missionIndex, j, 1))}>
                            ↓
                          </button>
                          <button type="button" aria-label={`remove checkpoint ${j + 1}`} className="px-1 text-slate-500 hover:text-rose-300" onClick={() => commit(removeCheckpoint(doc, missionIndex, j))}>
                            ×
                          </button>
                        </li>
                      ))}
                    </ol>
                    <button
                      type="button"
                      className="text-xs px-2 py-0.5 border border-rose-800 text-rose-300 hover:border-rose-400"
                      onClick={() => {
                        const r = removeMission(doc, missionIndex);
                        commit(r);
                        if (r.ok) setMissionId(null);
                      }}
                    >
                      Delete mission
                    </button>
                  </div>
                );
              })()}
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
              Drag to pan (middle-drag while a tool is on), scroll or pinch to zoom. Keys: V pan, S select, R roads, B blocks, Ctrl+Z undo. With a selection: drag to move, the handle or Q/E to turn, arrows to nudge, Del to delete, Ctrl+D to duplicate. Drop a level file on the plan to open it.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}

type ToolName = 'pan' | 'select' | 'place' | 'road' | 'paint' | 'checkpoint';
type SideTab = 'edit' | 'missions' | 'population' | 'level';
const SIDE_TABS: Array<[SideTab, string]> = [
  ['edit', 'Entities'],
  ['missions', 'Missions'],
  ['population', 'Population'],
  ['level', 'Level'],
];
const POLICE_CARS = GAME_CONTENT.all(ContentFormat.Vehicle)
  .filter((v) => v.roles.includes('police'))
  .map((v) => v.id)
  .sort();
const TOOLS: Array<[ToolName, string, string]> = [
  ['pan', 'Pan', 'v'],
  ['select', 'Select', 's'],
  ['road', 'Roads', 'r'],
  ['paint', 'Blocks', 'b'],
];
const TOOL_KEYS: Record<string, ToolName> = { v: 'pan', escape: 'select', s: 'select', r: 'road', b: 'paint' };
/** The palette item that places a marker rather than a structure. */
const MARKER_ITEM = '__marker';
/** Rotate handle size and distance beyond the outline, in screen pixels. */
const HANDLE_PX = 9;
const HANDLE_GAP_PX = 22;
/** Dragging the rotate handle turns in 5° steps; Q and E turn 15°. */
const ROTATE_SNAP = Math.PI / 36;

/**
 * Yaw that points an entity's front along (dx, dz). A marker faces
 * (sin y, -cos y), as a car's heading does; a structure's front, drawn
 * rotated by -yaw, is (-sin y, -cos y).
 */
function facingYaw(e: { kind: string }, dx: number, dz: number): number {
  return e.kind === 'marker' ? Math.atan2(dx, -dz) : Math.atan2(-dx, -dz);
}

/** Where the rotate handle sits for an entity that turns, in world metres. */
function rotateHandle(e: NonNullable<LevelDoc['entities']>[number], shape: EntityShape, pxPerM: number): { x: number; z: number } | null {
  if (!hasYaw(e)) return null;
  const yaw = (e as { yawRad?: number }).yawRad ?? 0;
  const reach = (shape.type === 'box' ? Math.max(shape.w, shape.d) / 2 : 0) + HANDLE_GAP_PX / pxPerM;
  const fx = e.kind === 'marker' ? Math.sin(yaw) : -Math.sin(yaw);
  return { x: shape.x + fx * reach, z: shape.z - Math.cos(yaw) * reach };
}

function strokeShape(ctx: CanvasRenderingContext2D, view: PlanView, sh: EntityShape, fill = false): void {
  const c = worldToScreen(view, sh.x, sh.z);
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.beginPath();
  if (sh.type === 'circle') ctx.arc(0, 0, Math.max(sh.r * view.pxPerM, 8), 0, Math.PI * 2);
  else if (sh.type === 'polygon') {
    sh.points.forEach(([x, z], i) => {
      const px = (x - sh.x) * view.pxPerM;
      const py = (z - sh.z) * view.pxPerM;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
  } else {
    ctx.rotate(-sh.yawRad);
    ctx.rect((-sh.w / 2) * view.pxPerM, (-sh.d / 2) * view.pxPerM, sh.w * view.pxPerM, sh.d * view.pxPerM);
  }
  if (fill) ctx.fill();
  ctx.stroke();
  ctx.restore();
}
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

type ViewMode = 'plan' | 'split' | '3d';
const VIEW_MODES: Array<[ViewMode, string]> = [
  ['plan', 'Plan'],
  ['split', 'Split'],
  ['3d', '3D'],
];
const VIEW_MODE_KEY = 'metro_rush_99_editor_view_v1';
function readViewMode(): ViewMode {
  try {
    const v = window.localStorage.getItem(VIEW_MODE_KEY);
    return v === 'split' || v === '3d' ? v : 'plan';
  } catch {
    return 'plan';
  }
}
function saveViewMode(m: ViewMode): void {
  try {
    window.localStorage.setItem(VIEW_MODE_KEY, m);
  } catch {
    // The choice lasts for this page only.
  }
}

/** Levels saved to the repo in this session; the page's bundled copies are from when it loaded. */
const savedThisSession = new Map<string, LevelDoc>();
function rememberSaved(doc: LevelDoc): void {
  if (typeof doc.id === 'string') savedThisSession.set(doc.id, structuredClone(doc));
}

/** Hands the level to the play-test tab; false when local storage is unavailable. */
function sendPlaytest(source: string, doc: LevelDoc): boolean {
  try {
    writePlaytest(window.localStorage, source, doc);
    return true;
  } catch {
    return false;
  }
}

function bundledDoc(id: string): DocState {
  const file = bundledLevelFile(id);
  const saved = savedThisSession.get(id);
  if (saved) return { source: `levels/${id}/level.json`, data: structuredClone(saved) };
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
