import { ContentFormat, formatContentJson, type GoalType, ONE_STEP_FIELDS, SURFACE_MATERIAL_IDS } from '@metro/content';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { groundHeightAt, ROAD_HALF_WIDTH_M } from '@metro/sim/game/cityBake';
import { DEFAULT_CHECKPOINT_RADIUS_M } from '@metro/sim/game/missions';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { DEFAULT_LEVEL_ID, listLevels } from '@metro/sim/game/content/levels';
import { writePlaytest } from '../game/content/playtest';
import { DEFAULT_THEME_ID, listThemes, themeMapColors } from '@metro/sim/game/content/themes';
import { ALL_LAYERS, PlanLayers, PlanScene } from './planDraw';
import { CLICK_SLOP_PX, PlanCanvas, PlanTool } from './PlanCanvas';
import { entityOutline, entityOutlines, EntityShape, pickEntity } from './entityPick';
import { describeEdit, entityName, namesOf } from './editNames';
import { canTurn, duplicateEntities, entitiesInBox, groupCentre, moveEntities, removeEntities, turnEntities } from './groupEdits';
import { outlineBounds, placeBar, SelectionBar } from './SelectionBar';
import { ShortcutList } from './ShortcutList';
import { crossingOnRay, crossingOutlines, drawCrossings } from './signalDraw';
import { crossingAt, type LightCrossing, lightCrossings } from './signalEdits';
import { SignalPanel } from './SignalPanel';
import { gateHandles, gateMission, gateWith, missionExtras, missionGates, PlanGate, resetGate, setGateYaw, turnGate, widenGate } from './gateEdits';
import { Inspector } from './Inspector';
import { missionChoices, populationChoices } from './fieldChoices';
import { MissionBlocks } from './MissionBlocks';
import { appendRouteCheckpoint, clearCheckpoints, hasRoute, lastWaypoint, removeCheckpoint, removeCheckpointByMarker, routeOf, type RoutePlace } from './routeEdits';
import { MissionRoutePanel, StepPicker } from './MissionRoutePanel';
import { addStep, nextStep, splitIntoSteps, STEP_KINDS, whyOneStep } from './stepEdits';
import { SchemaForm } from './SchemaForm';
import { levelFields, missionFields, populationFields } from './schemaFields';
import { errorTarget, levelWarnings, missionFault } from './levelWarnings';
import {
  addMission,
  addRoad,
  removeMission,
  setLevelField,
  setMissionField,
  setPopulationField,
  shiftMission,
  hasYaw,
  placeEntity,
  rotateEntityTo,
  setEntityField,
  waypointYawFromTo,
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
import { bundledLevelFile, checkedEdit, openLevelData } from './levelSource';
import {
  addArea,
  addPath,
  AreaKind,
  channelPreview,
  insertOutlinePoint,
  insertPathPoint,
  isClosedOutline,
  moveOutlinePoint,
  movePathPoint,
  outlinePoints,
  PATH_SNAP_M,
  pathAt,
  pathList,
  pathPoint,
  PathStyle,
  pointHandles,
  removeOutlinePoint,
  removePath,
  removePathPoint,
  setPathField,
  setPathPointHeight,
  snapPathPoint,
} from './pathEdits';
import { DOUBLE_CLICK_MS, drawHandles, HANDLE_PX, handleAt, strokePath } from './planHandles';
import { addShortcut, curveOf, removeShortcut, shortcutList } from './shortcutEdits';
import { ShortcutPanel } from './ShortcutPanel';
import { type ShortcutDesk, shortcutTool } from './shortcutTool';
import { PlanView, worldToScreen } from './viewport';
import { probeDevSave, saveToRepo } from './devSave';
import { Preview3D, PreviewSelection } from './Preview3D';
import { MapCredit } from '../ui/MapCredit';
import { OsmImportDialog } from './OsmImportDialog';
import { VehicleAssemblyPanel } from './VehicleAssemblyPanel';
import { TrackSurfacePanel } from './TrackSurfacePanel';
import { StreamingProfilerPanel } from './StreamingProfilerPanel';

const LEVELS = listLevels(undefined, true);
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
  const [stepIndex, setStepIndex] = useState(0);
  const [layers, setLayers] = useState<PlanLayers>(ALL_LAYERS);
  const [fitKey, setFitKey] = useState(0);
  const [cursor, setCursor] = useState<{ x: number; z: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [toolName, setToolName] = useState<ToolName>('select');
  const [axis, setAxis] = useState<RoadAxis>('avenue');
  const [fill, setFill] = useState<BlockFill>('buildings');
  const [dragRoad, setDragRoad] = useState<{ index: number; pos: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showOsm, setShowOsm] = useState(false);
  const [picks, setPicked] = useState<readonly number[]>([]);
  const setSelected = (index: number | null) => setPicked(index === null ? [] : [index]);
  /**
   * The level as it would be if the drag in progress ended here. Only what is
   * being moved is drawn from it; it is checked and the city rebuilt once, when
   * the drag ends and it becomes the open level.
   */
  const [pending, setPendingState] = useState<{ doc: LevelDoc; indices: readonly number[] } | null>(null);
  const pendingNow = useRef<{ doc: LevelDoc; indices: readonly number[] } | null>(null);
  const setPending = (next: { doc: LevelDoc; indices: readonly number[] } | null) => {
    pendingNow.current = next;
    setPendingState(next);
  };
  /** The selection picked up with Move or Copy: it follows the pointer until a click puts it down. */
  const [carry, setCarry] = useState<{ base: LevelDoc; indices: readonly number[]; label?: string; before: readonly number[] } | null>(null);
  /** Two corners of the box being drawn to select what is in it. */
  const [box, setBox] = useState<{ a: { x: number; z: number }; b: { x: number; z: number } } | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  /** The road at any angle picked with the roads-at-any-angle tool. */
  const [selectedPath, setSelectedPath] = useState<number | null>(null);
  const [selectedShortcut, setSelectedShortcut] = useState<number | null>(null);
  const shortcutHeld = useRef<ShortcutDesk['held']>({ click: null, drag: null });
  /** Points of a road or outline being drawn, in order, with the tool drawing them (another tool drops them). */
  const [drafted, setDrafted] = useState<{ tool: ToolName; points: Array<[number, number]> } | null>(null);
  const draft = drafted && drafted.tool === toolName ? drafted.points : null;
  const setDraft = (points: Array<[number, number]> | null) => setDrafted(points ? { tool: toolName, points } : null);
  const [pathStyle, setPathStyle] = useState<PathStyle>({ widthM: 16, kind: 'street', curveRadiusM: 0 });
  /** Height of the points a new road is drawn with (0: on the ground). */
  const [pathHeight, setPathHeight] = useState(0);
  const [areaKind, setAreaKind] = useState<AreaKind>('water');
  const [channelWidth, setChannelWidth] = useState(30);
  const [checkpointRadius, setCheckpointRadius] = useState(DEFAULT_CHECKPOINT_RADIUS_M);
  const [checkpointAutoOrient, setCheckpointAutoOrient] = useState(true);
  /** A point handle being dragged: of a road (`path`) or of an entity's outline. */
  const pointDrag = useRef<{ target: 'path' | 'outline'; base: LevelDoc; index: number; k: number } | null>(null);
  /** When and where the last draft point went down, to finish a draft on a double click. */
  const lastDraftClick = useRef<{ t: number; x: number; z: number } | null>(null);
  const [tab, setTab] = useState<SideTab>('edit');
  const [placing, setPlacing] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode());
  const [showStreamingCells, setShowStreamingCells] = useState(false);
  const [showRacingLine, setShowRacingLine] = useState(false);
  const [flyingPathIndex, setFlyingPathIndex] = useState<number | null>(null);
  /** Where the crossing is whose traffic lights are shown, and which of its roads (`LightCrossing.ways`) to show with green. */
  const [lightsAt, setLightsAt] = useState<{ x: number; z: number } | null>(null);
  const [pointedRoads, setLitRoads] = useState<readonly number[]>([]);
  /** The drag in progress with the select tool: moving the selection (from where), or turning it. */
  const grab = useRef<{ mode: 'move' | 'rotate' | 'gate-way' | 'gate-width'; x: number; z: number; moved: boolean } | null>(null);
  const painted = useRef(new Set<string>());
  const fileRef = useRef<HTMLInputElement>(null);

  // The level as written in its file, while it is valid enough to edit.
  const doc = opened.level ? (current.data as LevelDoc) : null;
  const dirty = history.index !== history.savedIndex;
  /** The open level, or during a drag what it would become. */
  const live = pending?.doc ?? doc;
  const picked = useMemo(() => picks.filter((i) => live?.entities?.[i]), [picks, live]);
  const selected = picked.length === 1 ? picked[0] : null;

  const open = (next: DocState) => {
    setHistory(fresh(next));
    setDragRoad(null);
    setSelected(null);
    setPending(null);
    setCarry(null);
    setSelectedPath(null);
    setSelectedShortcut(null);
    setLightsAt(null);
    setDraft(null);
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
  /** Makes an edit the open level, as one step to undo; `label` names it when comparing the two would not. */
  const commit = (r: EditResult, label?: string) => {
    setPending(null);
    setCarry(null);
    if (!r.ok) {
      setNotice(r.error);
      return;
    }
    if (r.doc === current.data) return;
    setNotice(null);
    setHistory((h) => {
      const from = h.stack[h.index];
      const edit = label ?? describeEdit(from.data as LevelDoc, r.doc, opened.catalog);
      const stack = [...h.stack.slice(0, h.index + 1), { source: from.source, data: r.doc, edit }].slice(-MAX_UNDO);
      // A saved version past the undo point is gone once a new edit branches off.
      const saved = h.savedIndex > h.index ? -1 : h.savedIndex - (h.index + 2 - stack.length);
      return { stack, index: stack.length - 1, savedIndex: saved };
    });
  };
  const step = (by: -1 | 1) => {
    // While something is held, undo only puts it back.
    if (pendingNow.current || carry) {
      letGo();
      return;
    }
    const to = history.stack[history.index + by];
    if (!to) return;
    // Entities are known by their place in the list: once that shifts, the selection would mean others.
    const count = (d: unknown) => (d as LevelDoc | null)?.entities?.length ?? 0;
    if (count(to.data) !== count(current.data)) setPicked([]);
    setHistory({ ...history, index: history.index + by });
  };
  const undo = () => step(-1);
  const redo = () => step(1);

  /** Shows an edit without making it the open level yet. */
  const preview = (r: EditResult, indices: readonly number[]) => {
    if (!r.ok) setNotice(r.error);
    else setPending({ doc: r.doc, indices });
  };
  /** Ends a drag: what it shows becomes the open level. */
  const drop = () => {
    const p = pendingNow.current;
    if (p) commit({ ok: true, doc: p.doc }, carry?.label);
    else setCarry(null);
  };
  /** Puts back whatever is being dragged or carried. */
  const letGo = () => {
    grab.current = null;
    pointDrag.current = null;
    shortcutHeld.current.drag = null;
    setPending(null);
    setBox(null);
    if (carry) setPicked(carry.before);
    setCarry(null);
  };
  /** Brings the middle of the selection (or of what is carried) to a spot. */
  const bringTo = (x: number, z: number) => {
    const base = carry?.base ?? doc;
    const indices = carry?.indices ?? picked;
    if (!base || indices.length === 0) return;
    const c = groupCentre(base, indices);
    preview(moveEntities(base, indices, x - c.x, z - c.z), indices);
  };
  const moveSelection = () => {
    if (!doc || picked.length === 0) return;
    setToolName('select');
    setPending(null);
    setCarry({ base: doc, indices: picked, before: picked });
  };
  const copySelection = () => {
    if (!doc || picked.length === 0) return;
    const r = duplicateEntities(doc, picked);
    if (!r.ok) {
      setNotice(r.error);
      return;
    }
    const n = r.doc.entities!.length;
    const copies = picked.map((_, i) => n - picked.length + i);
    setToolName('select');
    setCarry({ base: r.doc, indices: copies, before: picked, label: `copy ${namesOf(picked.map((i) => doc.entities![i]), opened.catalog)}` });
    setPicked(copies);
    setPending({ doc: r.doc, indices: copies });
  };
  const turnSelection = (way: 1 | -1) => {
    if (!doc || picked.length === 0) return;
    const by = (way * Math.PI) / 12;
    if (gate && !turnsItself && selected !== null) commit(setGateYaw(doc, selected, Math.atan2(-gate.nx, -gate.nz) + by));
    else commit(turnEntities(doc, picked, by));
  };
  const deleteSelection = () => {
    if (!doc || picked.length === 0) return;
    const r = removeEntities(doc, picked);
    commit(r);
    if (r.ok) setPicked([]);
  };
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

  /** Turns the points drawn so far into a road or an area. */
  const finishDraft = () => {
    const pts = draft;
    setDraft(null);
    lastDraftClick.current = null;
    if (!doc || !pts) return;
    if (toolName === 'path') {
      const r = addPath(doc, pts.map(([x, z]) => pathPoint(x, z, pathHeight)), pathStyle);
      commit(r);
      if (r.ok) {
        setSelectedPath(pathList(r.doc).length - 1);
        setSelected(null);
      }
    } else if (toolName === 'shortcut') {
      const r = addShortcut(doc, pts);
      commit(r);
      if (r.ok) setSelectedShortcut(shortcutList(r.doc).length - 1);
    } else if (toolName === 'area') {
      const r = addArea(doc, areaKind, pts, channelWidth);
      commit(r);
      if (r.ok) {
        setSelected(r.doc.entities!.length - 1);
        setTab('edit');
        setToolName('select');
      }
    }
  };

  const endNudge = useRef(() => {});
  endNudge.current = () => {
    if (pendingNow.current && !carry && !grab.current && !pointDrag.current && !shortcutHeld.current.drag) drop();
  };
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
    // Nothing else while something is held, but Esc and undo put it back.
    const held = carry || grab.current || pointDrag.current || shortcutHeld.current.drag || box;
    if (held && !mod) {
      if (e.key === 'Escape') letGo();
      return;
    }
    if (draft) {
      if (e.key === 'Enter') {
        e.preventDefault();
        finishDraft();
        return;
      }
      if (e.key === 'Escape') {
        setDraft(null);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        setDraft(draft.length > 1 ? draft.slice(0, -1) : null);
        return;
      }
    }
    if (toolName === 'path' && selectedPath !== null && doc) {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const r = removePath(doc, selectedPath);
        commit(r);
        if (r.ok) setSelectedPath(null);
        return;
      }
      if (e.key === 'Escape') {
        setSelectedPath(null);
        return;
      }
    }
    if (toolName === 'shortcut' && selectedShortcut !== null && doc) {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        commit(removeShortcut(doc, selectedShortcut));
        setSelectedShortcut(null);
        return;
      }
      if (e.key === 'Escape') {
        setSelectedShortcut(null);
        return;
      }
    }
    if (e.key === '?') {
      setShowKeys((v) => !v);
      return;
    }
    if (doc && picked.length > 0 && !held) {
      const by = e.shiftKey ? 10 : 1;
      const nudge: Record<string, [number, number]> = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] };
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        copySelection();
        return;
      }
      if (!mod && nudge[e.key]) {
        // A held key keeps nudging; letting go of it ends the move.
        e.preventDefault();
        preview(moveEntities(pendingNow.current?.doc ?? doc, picked, ...nudge[e.key]), picked);
        return;
      }
      const key = e.key.toLowerCase();
      if (!mod && key === 'm') {
        moveSelection();
        return;
      }
      if (!mod && (key === 'q' || key === 'e') && canTurn(doc, picked)) {
        turnSelection(key === 'q' ? 1 : -1);
        return;
      }
    }
    if (e.key === 'Escape') {
      if (showKeys) setShowKeys(false);
      else {
        setSelected(null);
        setPlacing(null);
        if (toolName === 'place') setToolName('select');
      }
    }
    window.dispatchEvent(new CustomEvent('editor-key', { detail: e }));
  };

  useEffect(() => {
    const onRaw = (e: KeyboardEvent) => keyHandler.current(e);
    // Nudging with the arrows ends when the key is let go, or the window left with it down.
    const onUp = (e: KeyboardEvent) => e.key.startsWith('Arrow') && endNudge.current();
    const onBlur = () => endNudge.current();
    window.addEventListener('keydown', onRaw);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onRaw);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const steps = useRef({ undo, redo });
  steps.current = { undo, redo };
  useEffect(() => {
    const onKey = (ev: Event) => {
      const e = (ev as CustomEvent<KeyboardEvent>).detail;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) steps.current.redo();
        else steps.current.undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        steps.current.redo();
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
  /** Outlines of the selection, where a drag has it now. */
  const pickedOutlines = useMemo(() => (live ? picked.map((i) => entityOutline(live, opened.catalog, i)) : []), [live, picked, opened.catalog]);
  const previewSelection = useMemo<PreviewSelection | null>(() => {
    if (!live || picked.length === 0) return null;
    return { indices: picked, ...groupCentre(live, picked), canRotate: picked.length === 1 && hasYaw(live.entities![picked[0]]) };
  }, [live, picked]);
  /** The race gate of the checkpoint selected, as the game has it, and where a drag has it now. */
  const openGate = useMemo(() => {
    const e = doc && selected !== null ? doc.entities?.[selected] : undefined;
    if (!doc || !opened.level || !opened.bake || e?.kind !== 'marker') return null;
    const mission = gateMission(doc, e.id, missionId);
    return (mission && missionGates(opened.level, opened.bake, mission).find((g) => g.id === e.id)) || null;
  }, [doc, opened, selected, missionId]);
  const gateMarker = live && selected !== null ? live.entities![selected] : null;
  const gate = openGate && gateMarker?.kind === 'marker' ? gateWith(openGate, gateMarker) : null;
  /** A checkpoint's own facing means nothing in a race, unless one starts there too. */
  const turnsItself = !gate || !!doc?.missions?.some((m) => m.start === gate.id);
  /** Turns the one thing selected to face (dx, dz) from its middle. */
  const turnTo = (dx: number, dz: number) => {
    if (!doc || selected === null) return;
    if (gate && !turnsItself) preview(turnGate(doc, selected, gate.x + dx, gate.z + dz), picked);
    else preview(rotateEntityTo(doc, selected, Math.round(facingYaw(dx, dz) / ROTATE_SNAP) * ROTATE_SNAP), picked);
  };
  const select = (hit: number | null, add: boolean) => {
    if (!add) setSelected(hit);
    else if (hit !== null) setPicked(picked.includes(hit) ? picked.filter((i) => i !== hit) : [...picked, hit]);
    if (hit !== null) setTab('edit');
  };
  const warnings = useMemo(() => (doc && opened.bake ? levelWarnings(doc, opened.catalog, opened.bake) : []), [doc, opened]);
  const missionIndex = doc?.missions?.findIndex((m) => m.id === missionId) ?? -1;
  /** Whose checkpoints the plan shows and the tool picks: the mission's, or those of one of its steps. */
  const missionSteps = doc?.missions?.[missionIndex]?.steps;
  const pickedStep = missionSteps && (missionSteps[stepIndex] && hasRoute(missionSteps[stepIndex]) ? stepIndex : Math.max(0, missionSteps.findIndex(hasRoute)));
  const place: RoutePlace = { mission: missionIndex, step: pickedStep };
  const route = doc ? routeOf(doc, place) : null;
  const markerIds = useMemo(
    () => (doc?.entities ?? []).flatMap((e) => (e.kind === 'marker' ? [e.id] : [])),
    [doc],
  );
  const goTo = (t: { entity?: number; mission?: number; shortcut?: number }) => {
    if (t.shortcut !== undefined) {
      setToolName('shortcut');
      setSelectedShortcut(t.shortcut);
      setTab('edit');
      return;
    }
    if (t.entity !== undefined) {
      setSelected(t.entity);
      setTab('edit');
      setToolName('select');
    } else if (t.mission !== undefined && doc?.missions?.[t.mission]) {
      setMissionId(doc.missions[t.mission].id);
      setTab('missions');
    }
  };

  /** As they are dragged, for the 3D view. */
  const shortcutCurves = useMemo(() => (live ? shortcutList(live).map((s) => curveOf(opened.bake, s).curve) : []), [live?.roads.shortcuts, opened.bake]);
  const crossings = useMemo(() => (toolName === 'lights' && doc && opened.bake ? lightCrossings(doc, opened.bake) : []), [toolName, doc, opened.bake]);
  const crossing = useMemo(() => lightsAt && crossingAt(crossings, lightsAt.x, lightsAt.z, SAME_CROSSING_M), [crossings, lightsAt]);
  const litRoads = useMemo(() => (crossing ? pointedRoads.filter((w) => crossing.ways[w]) : []), [crossing, pointedRoads]);
  const pickCrossing = (c: LightCrossing | null) => {
    setSelected(null);
    setLightsAt(c && { x: c.nodes[0].x, z: c.nodes[0].z });
    setLitRoads([]);
    if (c) setTab('edit');
  };
  const crossingMarks = useMemo(() => (crossing ? crossingOutlines(crossing, litRoads) : []), [crossing, litRoads]);

  const overPicked = toolName === 'select' && !!cursor && pickEntity(pickedOutlines, cursor.x, cursor.z, zoom) !== null;
  const tool = useMemo<PlanTool | null>(() => {
    if (!doc || toolName === 'pan') return null;
    if (toolName === 'select') {
      const sel = selected;
      const handle = (pxPerM: number) => (sel !== null && !carry && turnsItself ? rotateHandle(live!.entities![sel], pickedOutlines[0].shapes[0], pxPerM) : null);
      const selPoints = sel !== null ? outlinePoints(live!.entities![sel]) : null;
      const selHandles = sel !== null && selPoints && !carry ? pointHandles(selPoints, isClosedOutline(live!.entities![sel])) : null;
      return {
        cursor: carry ? 'cursor-crosshair' : overPicked ? 'cursor-move' : 'cursor-default',
        down: (w, button, pxPerM, shift) => {
          if (carry) {
            if (button === 1) return false;
            if (button !== 0) letGo();
            else {
              bringTo(w.x, w.z);
              drop();
            }
            return true;
          }
          // An outline's points: drag one, right-click to take it out, drag a side's middle to add one.
          if (sel !== null && selHandles) {
            const hit = handleAt(selHandles, w, pxPerM);
            if (hit) {
              if (hit.mid && button === 0) {
                const r = insertOutlinePoint(doc, sel, hit.k, w.x, w.z);
                preview(r, picked);
                if (r.ok) pointDrag.current = { target: 'outline', base: r.doc, index: sel, k: hit.k + 1 };
              } else if (!hit.mid && button === 2) commit(removeOutlinePoint(doc, sel, hit.k));
              else if (!hit.mid && button === 0) pointDrag.current = { target: 'outline', base: doc, index: sel, k: hit.k };
              return true;
            }
          }
          if (button !== 0) return false;
          if (shift) {
            setBox({ a: w, b: w });
            return true;
          }
          if (gate && !carry) {
            const near = (p: { x: number; z: number }) => Math.hypot(w.x - p.x, w.z - p.z) <= HANDLE_PX / pxPerM;
            const h = gateHandles(gate, GATE_GAP_PX / pxPerM);
            const mode = near(h.way) ? 'gate-way' : h.ends.some(near) ? 'gate-width' : null;
            if (mode) {
              grab.current = { mode, x: w.x, z: w.z, moved: true };
              return true;
            }
          }
          const hnd = handle(pxPerM);
          if (hnd && Math.hypot(w.x - hnd.x, w.z - hnd.z) <= HANDLE_PX / pxPerM) {
            grab.current = { mode: 'rotate', x: w.x, z: w.z, moved: true };
            return true;
          }
          // Only what is selected is dragged; anywhere else a drag pans and a click selects.
          if (pickEntity(pickedOutlines, w.x, w.z, pxPerM) === null) return false;
          grab.current = { mode: 'move', x: w.x, z: w.z, moved: false };
          return true;
        },
        tap: (w, pxPerM) => select(pickEntity(outlines, w.x, w.z, pxPerM), false),
        hover: (w) => {
          if (carry) bringTo(w.x, w.z);
        },
        move: (w, pxPerM) => {
          if (box) {
            setBox({ a: box.a, b: w });
            return;
          }
          const pd = pointDrag.current;
          if (pd) {
            preview(moveOutlinePoint(pd.base, pd.index, pd.k, w.x, w.z), picked);
            return;
          }
          const g = grab.current;
          if (!g) return;
          if (g.mode === 'gate-way' || g.mode === 'gate-width') {
            if (sel !== null && gate) preview(g.mode === 'gate-way' ? turnGate(doc, sel, w.x, w.z) : widenGate(doc, sel, gate, w.x, w.z), picked);
            return;
          }
          if (g.mode === 'rotate') {
            const c = pickedOutlines[0].shapes[0];
            turnTo(w.x - c.x, w.z - c.z);
            return;
          }
          if (!g.moved && Math.hypot(w.x - g.x, w.z - g.z) * pxPerM < CLICK_SLOP_PX) return;
          g.moved = true;
          preview(moveEntities(doc, picked, w.x - g.x, w.z - g.z), picked);
        },
        up: (w, pxPerM) => {
          if (box) {
            setBox(null);
            const drawn = Math.hypot(w.x - box.a.x, w.z - box.a.z) * pxPerM >= CLICK_SLOP_PX;
            if (!drawn) select(pickEntity(outlines, w.x, w.z, pxPerM), true);
            else setPicked([...new Set([...picked, ...entitiesInBox(outlines, box.a, w)])]);
            return;
          }
          const g = grab.current;
          grab.current = null;
          pointDrag.current = null;
          if (g && !g.moved) select(pickEntity(outlines, w.x, w.z, pxPerM), false);
          else if (!carry) drop();
        },
        cancel: letGo,
        overlay: (ctx, view) => {
          const hover = cursor && !carry && !pending && !box ? pickEntity(outlines, cursor.x, cursor.z, view.pxPerM) : null;
          if (hover !== null && !picked.includes(hover)) {
            ctx.strokeStyle = '#f8fafc';
            ctx.fillStyle = 'rgba(248,250,252,0.18)';
            ctx.lineWidth = 2;
            for (const sh of outlines[hover].shapes) strokeShape(ctx, view, sh, true);
          }
          ctx.strokeStyle = '#f59e0b';
          ctx.fillStyle = 'rgba(245,158,11,0.3)';
          ctx.lineWidth = 3;
          for (const o of pickedOutlines) for (const sh of o.shapes) strokeShape(ctx, view, sh, true);
          if (box) {
            const a = worldToScreen(view, box.a.x, box.a.z);
            const b = worldToScreen(view, box.b.x, box.b.z);
            ctx.fillStyle = 'rgba(245,158,11,0.12)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([6, 4]);
            ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
            ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
            ctx.setLineDash([]);
          }
          if (selHandles) drawHandles(ctx, view, selHandles);
          if (gate && !carry) drawGate(ctx, view, gate);
          const hnd = handle(view.pxPerM);
          if (hnd) {
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 2;
            const c = worldToScreen(view, pickedOutlines[0].shapes[0].x, pickedOutlines[0].shapes[0].z);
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
    if (toolName === 'lights') {
      const near = (w: { x: number; z: number }, pxPerM: number) => crossingAt(crossings, w.x, w.z, Math.max(CROSSING_REACH_M, CROSSING_REACH_PX / pxPerM));
      const hovered = cursor && near(cursor, zoom);
      return {
        cursor: hovered ? 'cursor-pointer' : 'cursor-default',
        // Drags pan the plan, a click picks.
        down: () => false,
        tap: (w, pxPerM) => pickCrossing(near(w, pxPerM)),
        overlay: (ctx, view) => drawCrossings(ctx, view, crossings, crossing, hovered, litRoads),
      };
    }
    if (toolName === 'checkpoint') {
      const markersOnly = new Set(['marker']);
      const snapElevation = (wx: number, wz: number) =>
        opened.bake ? Math.round(groundHeightAt(opened.bake, wx, wz, 100) * 10) / 10 : 0;
      return {
        cursor: 'cursor-crosshair',
        down: (w, button, pxPerM) => {
          const hit = pickEntity(outlines, w.x, w.z, pxPerM, markersOnly);
          if (button === 2) {
            if (missionIndex < 0) return false;
            if (hit !== null) {
              const id = doc.entities![hit].id!;
              const r = removeCheckpointByMarker(doc, place, id);
              if (r.ok) {
                commit(r);
                return true;
              }
            }
            if (!route || route.stops.length === 0) return false;
            commit(removeCheckpoint(doc, place, route.stops.length - 1));
            return true;
          }
          if (button !== 0) return false;
          let targetDoc = doc;
          let target = place;
          if (missionIndex < 0) {
            const firstRaceIdx = (doc.missions ?? []).findIndex((m) => m.kind !== 'cruise' && !m.steps);
            if (firstRaceIdx >= 0) {
              target = { mission: firstRaceIdx };
              setMissionId(doc.missions![firstRaceIdx].id);
            } else {
              const created = addMission(doc);
              if (!created.ok) {
                commit(created);
                return true;
              }
              targetDoc = created.doc;
              target = { mission: targetDoc.missions!.length - 1 };
              setMissionId(targetDoc.missions![target.mission].id);
            }
          }
          if (hit !== null) {
            commit(
              appendRouteCheckpoint(targetDoc, opened.catalog, target, {
                x: w.x,
                z: w.z,
                existingMarkerId: doc.entities![hit].id!,
              }),
            );
            return true;
          }
          const sx = Math.round(w.x);
          const sz = Math.round(w.z);
          const y = snapElevation(sx, sz);
          commit(
            appendRouteCheckpoint(targetDoc, opened.catalog, target, {
              x: sx,
              z: sz,
              y,
              radius: checkpointRadius,
              autoOrient: checkpointAutoOrient,
            }),
          );
          return true;
        },
        overlay: (ctx, view) => {
          const hover = cursor ? pickEntity(outlines, cursor.x, cursor.z, view.pxPerM, markersOnly) : null;
          ctx.strokeStyle = '#f472b6';
          ctx.fillStyle = 'rgba(244,114,182,0.2)';
          ctx.lineWidth = 2;
          if (hover !== null) {
            strokeShape(ctx, view, outlines[hover].shapes[0], true);
            return;
          }
          if (!cursor) return;
          const sx = Math.round(cursor.x);
          const sz = Math.round(cursor.z);
          const prev = lastWaypoint(doc, place);
          const c = worldToScreen(view, sx, sz);
          if (prev) {
            const p0 = worldToScreen(view, prev.x, prev.z);
            ctx.save();
            ctx.setLineDash([6, 4]);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(c.x, c.y);
            const activeM = doc.missions![missionIndex];
            if (activeM?.kind === 'circuit') {
              const startE = (doc.entities ?? []).find((e) => e.kind === 'marker' && e.id === activeM.start);
              if (startE && startE.kind === 'marker') {
                const ps = worldToScreen(view, startE.at[0], startE.at[2]);
                ctx.lineTo(ps.x, ps.y);
              }
            }
            ctx.stroke();
            ctx.restore();
          }
          const rPx = Math.max(checkpointRadius * view.pxPerM, 8);
          ctx.beginPath();
          ctx.arc(c.x, c.y, rPx, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          if (checkpointAutoOrient && prev && Math.hypot(sx - prev.x, sz - prev.z) >= 1) {
            const yaw = waypointYawFromTo(prev.x, prev.z, sx, sz);
            const fx = -Math.sin(yaw);
            const fz = -Math.cos(yaw);
            const rx = Math.cos(yaw);
            const rz = -Math.sin(yaw);
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(c.x - rx * rPx, c.y - rz * rPx);
            ctx.lineTo(c.x + rx * rPx, c.y + rz * rPx);
            ctx.stroke();
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(c.x, c.y);
            ctx.lineTo(c.x + fx * Math.max(rPx * 0.85, 14), c.y + fz * Math.max(rPx * 0.85, 14));
            ctx.stroke();
          }
          const sy = snapElevation(sx, sz);
          if (sy >= 0.5) {
            ctx.font = '700 11px "JetBrains Mono", monospace';
            ctx.fillStyle = '#fcd34d';
            ctx.fillText(`+${sy.toFixed(1)}m deck`, c.x + rPx + 6, c.y);
          }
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
    if (toolName === 'shortcut') {
      return shortcutTool({
        doc,
        live: live!,
        bake: opened.bake,
        selected: selectedShortcut,
        select: (index) => {
          setSelectedShortcut(index);
          setSelected(null);
          if (index !== null) setTab('edit');
        },
        draft,
        setDraft,
        finishDraft,
        held: shortcutHeld.current,
        commit,
        preview: (r) => preview(r, []),
        drop,
        letGo,
        cursor,
      });
    }
    if (toolName === 'path' || toolName === 'area') {
      const isPath = toolName === 'path';
      const sp = isPath && selectedPath !== null && pathList(doc)[selectedPath] ? selectedPath : null;
      const shown = pathList(live!);
      const spHandles = sp !== null ? pointHandles(shown[sp].points, false) : null;
      const landing = (w: { x: number; z: number }, pxPerM: number) =>
        isPath ? snapPathPoint(doc, opened.bake, w.x, w.z, Math.max(PATH_SNAP_M, 8 / pxPerM), pathHeight) : { x: Math.round(w.x), z: Math.round(w.z), snapped: false };
      return {
        cursor: 'cursor-crosshair',
        down: (w, button, pxPerM) => {
          if (draft) {
            if (button === 2) {
              finishDraft();
              return true;
            }
            if (button !== 0) return false;
            const p = landing(w, pxPerM);
            const last = lastDraftClick.current;
            const now = performance.now();
            // A second click on the same spot finishes, as a double click does.
            if (last && now - last.t < DOUBLE_CLICK_MS && Math.hypot(last.x - w.x, last.z - w.z) * pxPerM < HANDLE_PX) {
              finishDraft();
              return true;
            }
            lastDraftClick.current = { t: now, x: w.x, z: w.z };
            const prev = draft[draft.length - 1];
            if (prev[0] !== p.x || prev[1] !== p.z) setDraft([...draft, [p.x, p.z]]);
            return true;
          }
          if (sp !== null && spHandles) {
            const hit = handleAt(spHandles, w, pxPerM);
            if (hit) {
              if (hit.mid && button === 0) {
                const r = insertPathPoint(doc, sp, hit.k, w.x, w.z);
                preview(r, []);
                if (r.ok) pointDrag.current = { target: 'path', base: r.doc, index: sp, k: hit.k + 1 };
              } else if (!hit.mid && button === 2) commit(removePathPoint(doc, sp, hit.k));
              else if (!hit.mid && button === 0) pointDrag.current = { target: 'path', base: doc, index: sp, k: hit.k };
              return true;
            }
          }
          if (button !== 0) return false;
          if (isPath) {
            const hit = pathAt(doc, w.x, w.z);
            if (hit !== null) {
              setSelectedPath(hit);
              setSelected(null);
              return true;
            }
            setSelectedPath(null);
          }
          const p = landing(w, pxPerM);
          setDraft([[p.x, p.z]]);
          lastDraftClick.current = { t: performance.now(), x: w.x, z: w.z };
          return true;
        },
        move: (w) => {
          const pd = pointDrag.current;
          if (!pd) return;
          preview(movePathPoint(pd.base, pd.index, pd.k, w.x, w.z), []);
        },
        up: () => {
          pointDrag.current = null;
          drop();
        },
        cancel: letGo,
        overlay: (ctx, view) => {
          if (isPath && draft === null && cursor && sp === null) {
            const hover = pathAt(doc, cursor.x, cursor.z);
            if (hover !== null) strokePath(ctx, view, pathList(doc)[hover], 'rgba(226,232,240,0.7)');
          }
          if (sp !== null && spHandles) {
            strokePath(ctx, view, shown[sp], '#f59e0b');
            drawHandles(ctx, view, spHandles, shown[sp].points.map((q) => q[2] ?? 0));
          }
          const at = cursor ? landing(cursor, view.pxPerM) : null;
          const pts: Array<[number, number]> = [...(draft ?? []), ...(at ? [[at.x, at.z] as [number, number]] : [])];
          const color = isPath ? '#4ade80' : AREA_COLORS[areaKind];
          if (draft && pts.length >= 2) {
            if (isPath) strokePath(ctx, view, { points: pts, widthM: pathStyle.widthM }, color, 0.25);
            else if (areaKind === 'channel') for (const poly of channelPreview(pts, channelWidth)) fillOutline(ctx, view, poly, color, 0.25, true);
            else fillOutline(ctx, view, pts, color, 0.25, pts.length >= 3);
          }
          if (draft) drawHandles(ctx, view, { corners: draft, mids: [] });
          if (at) {
            const c = worldToScreen(view, at.x, at.z);
            ctx.strokeStyle = at.snapped ? '#22d3ee' : color;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(c.x, c.y, at.snapped ? HANDLE_PX : HANDLE_PX * 0.6, 0, Math.PI * 2);
            ctx.stroke();
          }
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
  }, [doc, live, pending, carry, box, picked, pickedOutlines, overPicked, gate, turnsItself, toolName, axis, fill, dragRoad, cursor, cells, opened.catalog, opened.bake, outlines, selected, placing, missionIndex, draft, selectedPath, selectedShortcut, pathStyle, pathHeight, areaKind, channelWidth, checkpointRadius, checkpointAutoOrient, crossings, crossing, litRoads, zoom]);


  const scene = useMemo<PlanScene | null>(() => {
    if (!opened.level || !opened.bake) return null;
    const theme = opened.catalog.get(ContentFormat.Theme, themeId);
    if (!theme) return null;
    return {
      level: opened.level,
      bake: opened.bake,
      mapColors: themeMapColors(theme, opened.catalog),
      layers,
      missionId,
      step: toolName === 'checkpoint' ? pickedStep : undefined,
      gates: missionId ? missionGates(opened.level, opened.bake, missionId) : [],
      extras: missionId ? missionExtras(opened.level, missionId) : undefined,
      showStreamingCells,
      showRacingLine,
    };
  }, [opened, themeId, layers, missionId, pickedStep, toolName, showStreamingCells, showRacingLine]);

  const undoes = history.index > 0 ? (current.edit ?? 'the last change') : null;
  const redoes = history.stack[history.index + 1] ? (history.stack[history.index + 1].edit ?? 'the next change') : null;
  /** The buttons by the selection; out of the way while it is moving. */
  const bar: ReactNode =
    live && picked.length > 0 && !pending && !carry && !box ? (
      <SelectionBar
        name={picked.length === 1 ? entityName(live.entities![picked[0]], opened.catalog) : `${picked.length} selected`}
        canTurn={canTurn(live, picked)}
        onMove={moveSelection}
        onTurn={turnSelection}
        onCopy={copySelection}
        onDelete={deleteSelection}
        gate={gate && doc && selected !== null ? { widthM: gate.halfM * 2, set: gateMarker?.kind === 'marker' && (gateMarker.gate?.yawRad ?? gateMarker.gate?.widthM) !== undefined, onReset: () => commit(resetGate(doc, selected)) } : undefined}
      />
    ) : null;
  const barOverPlan = (view: PlanView): ReactNode => {
    const b = toolName === 'select' && bar ? outlineBounds(pickedOutlines) : null;
    if (!b) return null;
    if (gate) {
      // Clear of the gate's handles too.
      const h = gateHandles(gate, GATE_GAP_PX / view.pxPerM);
      for (const e of [h.way, ...h.ends]) {
        b.x0 = Math.min(b.x0, e.x);
        b.x1 = Math.max(b.x1, e.x);
        b.z0 = Math.min(b.z0, e.z);
        b.z1 = Math.max(b.z1, e.z);
      }
    }
    const p = worldToScreen(view, b.x0, b.z0);
    const q = worldToScreen(view, b.x1, b.z1);
    // On the side its turning handle does not point to.
    const one = selected !== null ? live!.entities![selected] : null;
    const down = !!one && hasYaw(one) && Math.cos((one as { yawRad?: number }).yawRad ?? 0) < 0;
    const at = placeBar({ x0: p.x, y0: p.y, x1: q.x, y1: q.y }, view.width, view.height, down);
    return at && (
      <div className="absolute left-0 top-0" style={{ transform: `translate(${at.x}px, ${at.y}px)` }}>
        {bar}
      </div>
    );
  };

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
        <button type="button" className={buttonClass} onClick={() => setShowOsm(true)}>
          Import / Expand OSM…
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
        <button type="button" className={buttonClass} onClick={undo} disabled={!undoes} title={undoes ? `Undo ${undoes} (Ctrl+Z)` : 'Nothing to undo'} data-testid="undo">
          <span className="block w-40 truncate text-left">Undo{undoes && ` ${undoes}`}</span>
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={redo}
          disabled={!redoes}
          title={redoes ? `Redo ${redoes} (Ctrl+Shift+Z)` : 'Nothing to redo'}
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
              over={barOverPlan}
            />
            <MapCredit text={doc?.attribution} className="pointer-events-none absolute bottom-3 right-14 bg-slate-950/80 px-1.5 text-[11px] text-slate-400" />
            <div className="absolute left-2 right-2 top-2 flex flex-col gap-1.5 items-start pointer-events-none [&>*]:pointer-events-auto" role="toolbar" aria-label="Tools">
              <div className="flex flex-wrap bg-slate-950/90 border border-slate-700">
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
              {toolName === 'select' && (
                <p className="bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-300" data-testid="select-hint">
                  {carry
                    ? 'Click where it should go · Esc puts it back'
                    : gate
                      ? 'Drag the pink arrow to turn the race gate, its ends to widen it'
                      : picked.length > 0
                      ? 'Drag it to move it · Shift-click to select more'
                      : 'Click a building, prop or marker to change it · drag to look around'}
                </p>
              )}
              {toolName === 'lights' && (
                <p className="bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-300" data-testid="lights-hint">
                  {crossing ? 'Point at a phase to see its roads · click another crossing to change it' : 'Click a crossing to see and change its traffic lights'} · orange ones are set by hand
                </p>
              )}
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
              {toolName === 'path' && (
                <div className="flex flex-wrap items-center gap-2 bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-300 max-w-[42rem]" data-testid="path-options">
                  <label className="flex items-center gap-1">
                    Width
                    <select className="bg-slate-900 border border-slate-700 px-1" value={pathStyle.widthM} onChange={(e) => setPathStyle({ ...pathStyle, widthM: Number(e.target.value) })}>
                      {PATH_WIDTHS.map((w) => (
                        <option key={w} value={w}>
                          {w} m
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-1">
                    Kind
                    <select className="bg-slate-900 border border-slate-700 px-1" value={pathStyle.kind} onChange={(e) => setPathStyle({ ...pathStyle, kind: e.target.value as PathStyle['kind'] })}>
                      {PATH_KINDS.map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-1">
                    Curves
                    <input type="number" min={0} step={5} className="w-14 bg-slate-900 border border-slate-700 px-1" value={pathStyle.curveRadiusM} onChange={(e) => setPathStyle({ ...pathStyle, curveRadiusM: Math.max(0, Number(e.target.value) || 0) })} />
                    m
                  </label>
                  <label className="flex items-center gap-1" title="Draw the new road this high: 0 on the ground, 6 m or more to pass over other roads">
                    Height
                    <input type="number" min={0} step={1} className="w-12 bg-slate-900 border border-slate-700 px-1" value={pathHeight} onChange={(e) => setPathHeight(Math.max(0, Number(e.target.value) || 0))} />
                    m
                  </label>
                  <span className="text-slate-500 w-full">
                    {draft ? 'Click to add points; double-click, Enter or right-click to finish; Backspace undoes a point, Esc cancels' : 'Click empty ground to start a road, click a road to edit its points (drag, right-click to remove, drag a middle dot to add)'}
                  </span>
                </div>
              )}
              {toolName === 'shortcut' && (
                <p className="bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-500 max-w-[42rem]" data-testid="shortcut-options">
                  {draft
                    ? 'Click to add points, the last one on a road; double-click, Enter or right-click to finish; Backspace undoes a point, Esc cancels'
                    : 'Click a road at ground level to start a shortcut across open ground, click one to edit its points (drag, right-click to remove, drag a middle dot to add)'}
                </p>
              )}
              {toolName === 'area' && (
                <div className="flex flex-wrap items-center gap-2 bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-300 max-w-[42rem]" data-testid="area-options">
                  {AREA_KINDS.map(([k, label]) => (
                    <label key={k} className="flex items-center gap-1 cursor-pointer">
                      <input type="radio" name="area-kind" checked={areaKind === k} onChange={() => setAreaKind(k)} className="accent-amber-500" />
                      <span className="inline-block w-2.5 h-2.5" style={{ background: AREA_COLORS[k] }} />
                      {label}
                    </label>
                  ))}
                  {areaKind === 'channel' && (
                    <label className="flex items-center gap-1">
                      Width
                      <input type="number" min={4} step={2} className="w-14 bg-slate-900 border border-slate-700 px-1" value={channelWidth} onChange={(e) => setChannelWidth(Math.max(4, Number(e.target.value) || 4))} />
                      m
                    </label>
                  )}
                  <span className="text-slate-500 w-full">
                    {areaKind === 'channel' ? 'Click along the river' : 'Click round the outline'}; double-click, Enter or right-click to finish. Select it afterwards to drag its points.
                  </span>
                </div>
              )}
              {toolName === 'checkpoint' && doc && (
                <div className="flex flex-wrap items-center gap-2 bg-slate-950/90 border border-slate-700 px-2 py-1 text-xs text-slate-300 max-w-[44rem]" data-testid="checkpoint-options">
                  <label className="flex items-center gap-1">
                    Mission
                    <select
                      className="bg-slate-900 border border-slate-700 px-1 max-w-44"
                      value={missionId ?? ''}
                      onChange={(e) => setMissionId(e.target.value || null)}
                    >
                      <option value="">(pick or click to start)</option>
                      {(doc.missions ?? []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.title} ({m.steps ? `${m.steps.length} steps` : `${m.kind}, ${(m.checkpoints ?? []).length}`})
                        </option>
                      ))}
                    </select>
                  </label>
                  {missionSteps && <StepPicker steps={missionSteps} step={pickedStep!} onPick={setStepIndex} className="bg-slate-900 border border-slate-700 px-1 max-w-44" />}
                  <button
                    type="button"
                    className="px-1.5 py-0.5 border border-slate-700 hover:border-pink-400 text-pink-200 cursor-pointer"
                    onClick={() => {
                      const r = addMission(doc);
                      commit(r);
                      if (r.ok) setMissionId(r.doc.missions!.at(-1)!.id);
                    }}
                  >
                    + New race
                  </button>
                  <label className="flex items-center gap-1" title="Gate trigger half-width / radius in metres">
                    Radius
                    <input
                      type="number"
                      min={4}
                      max={60}
                      step={2}
                      className="w-12 bg-slate-900 border border-slate-700 px-1"
                      value={checkpointRadius}
                      onChange={(e) => setCheckpointRadius(Math.max(4, Math.min(60, Number(e.target.value) || DEFAULT_CHECKPOINT_RADIUS_M)))}
                    />
                    m
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer" title="Turn the new marker along the route; its race gate follows the road">
                    <input
                      type="checkbox"
                      checked={checkpointAutoOrient}
                      onChange={(e) => setCheckpointAutoOrient(e.target.checked)}
                      className="accent-pink-500"
                    />
                    Auto-orient
                  </label>
                  <button
                    type="button"
                    disabled={!route || route.stops.length <= route.least}
                    className="px-1.5 py-0.5 border border-slate-700 hover:border-amber-400 disabled:opacity-40 cursor-pointer"
                    onClick={() => {
                      if (route) commit(removeCheckpoint(doc, place, route.stops.length - 1));
                    }}
                  >
                    Undo last
                  </button>
                  <button
                    type="button"
                    disabled={!route || route.stops.length === 0}
                    className="px-1.5 py-0.5 border border-rose-800 text-rose-300 hover:border-rose-400 disabled:opacity-40 cursor-pointer"
                    onClick={() => {
                      commit(clearCheckpoints(doc, place));
                    }}
                  >
                    Clear
                  </button>
                  <span className="text-slate-500 w-full">
                    Click road or ground to add checkpoint (snaps to bridges/decks); click existing marker to attach; right-click checkpoint to remove. In a mission of several steps, choose the step first.
                  </span>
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
            <div className="absolute left-2 bottom-2 pointer-events-none bg-slate-950/85 border border-slate-800 px-2 py-1 font-mono text-xs text-slate-300">
              {cursor ? `x ${cursor.x.toFixed(1)}  z ${cursor.z.toFixed(1)}` : 'x –  z –'} · {zoom.toFixed(2)} px/m
            </div>
          </div>
          {viewMode !== 'plan' && (
            <div className="relative flex-1 min-h-[40vh] lg:min-h-0 min-w-0 border-t lg:border-t-0 lg:border-l border-slate-800">
              <Preview3D
                bake={opened.bake}
                themeId={themeId}
                shortcuts={shortcutCurves}
                outlines={toolName === 'lights' ? NO_OUTLINES : outlines}
                selection={toolName === 'lights' ? null : previewSelection}
                fitKey={fitKey}
                flyThroughPath={
                  doc && flyingPathIndex !== null && pathList(doc)[flyingPathIndex]
                    ? pathList(doc)[flyingPathIndex].points
                    : null
                }
                onStopFlyThrough={() => setFlyingPathIndex(null)}
                picked={toolName === 'lights' ? crossingMarks : pickedOutlines}
                bar={toolName === 'lights' ? null : bar}
                carrying={!!carry}
                onSelect={(i, add, ray) => {
                  if (toolName === 'lights') {
                    pickCrossing(crossingOnRay(crossings, ray, CROSSING_REACH_M));
                    return;
                  }
                  select(i, add);
                  if (i !== null) setToolName('select');
                }}
                onMove={bringTo}
                onTurn={turnTo}
                onDrop={(keep) => (keep ? drop() : letGo())}
              />
            </div>
          )}
          <button
            type="button"
            aria-label="Shortcuts"
            aria-expanded={showKeys}
            title="Shortcuts (?)"
            onClick={() => setShowKeys((v) => !v)}
            className={`absolute right-2 bottom-2 z-10 w-9 h-9 border text-lg font-bold cursor-pointer ${showKeys ? 'bg-amber-500 border-amber-400 text-slate-950' : 'bg-slate-950/95 border-slate-500 text-amber-300 hover:border-amber-400'}`}
          >
            ?
          </button>
          {showKeys && <ShortcutList onClose={() => setShowKeys(false)} />}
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

          <div role="tablist" aria-label="Panels" className="grid grid-cols-4 border-b border-slate-800 text-xs">
            {SIDE_TABS.map(([t, label]) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`py-2 cursor-pointer ${tab === t ? 'text-amber-300 border-b-2 border-amber-400' : 'text-slate-400 hover:text-slate-200'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'edit' && doc && toolName === 'path' && selectedPath !== null && pathList(doc)[selectedPath] && (() => {
            const p = pathList(doc)[selectedPath];
            const sp = selectedPath;
            return (
              <section className="p-3 border-b border-slate-800 space-y-2" aria-labelledby="road-h" data-testid="road-inspector">
                <h2 id="road-h" className="text-xs font-semibold text-amber-400">
                  {p.name ?? `Road ${p.id ? `"${p.id}"` : sp + 1}`}
                </h2>
                <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 items-center text-xs">
                  <label htmlFor="road-name" className="text-slate-400">Name</label>
                  <input id="road-name" key={`${sp}:${p.name ?? ''}`} type="text" maxLength={60} placeholder="none" className="bg-slate-900 border border-slate-700 px-1" defaultValue={p.name ?? ''} onBlur={(e) => { const name = e.target.value.trim() || undefined; if (name !== p.name) commit(setPathField(doc, sp, 'name', name)); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                  <label htmlFor="road-width" className="text-slate-400">Width (m)</label>
                  <input id="road-width" type="number" min={4} step={2} className="bg-slate-900 border border-slate-700 px-1" value={p.widthM ?? 20} onChange={(e) => commit(setPathField(doc, sp, 'widthM', Number(e.target.value) === 20 ? undefined : Math.max(4, Number(e.target.value) || 4)))} />
                  <label htmlFor="road-kind" className="text-slate-400">Kind</label>
                  <select id="road-kind" className="bg-slate-900 border border-slate-700 px-1" value={p.kind ?? 'street'} onChange={(e) => commit(setPathField(doc, sp, 'kind', e.target.value === 'street' ? undefined : e.target.value))}>
                    {PATH_KINDS.map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <label htmlFor="road-curve" className="text-slate-400">Curve radius (m)</label>
                  <input id="road-curve" type="number" min={0} step={5} className="bg-slate-900 border border-slate-700 px-1" value={p.curveRadiusM ?? 0} onChange={(e) => commit(setPathField(doc, sp, 'curveRadiusM', Number(e.target.value) > 0 ? Number(e.target.value) : undefined))} />
                  <label htmlFor="road-bank" className="text-slate-400">Bank (°)</label>
                  <input id="road-bank" type="number" min={-25} max={25} step={1} className="bg-slate-900 border border-slate-700 px-1" value={p.bankDeg ?? 0} onChange={(e) => commit(setPathField(doc, sp, 'bankDeg', Number(e.target.value) === 0 ? undefined : Number(e.target.value)))} />
                  <label htmlFor="road-camber" className="text-slate-400">Camber (°)</label>
                  <input id="road-camber" type="number" min={-10} max={10} step={0.5} className="bg-slate-900 border border-slate-700 px-1" value={p.camberDeg ?? 0} onChange={(e) => commit(setPathField(doc, sp, 'camberDeg', Number(e.target.value) === 0 ? undefined : Number(e.target.value)))} />
                  <label htmlFor="road-surface" className="text-slate-400">Surface</label>
                  <select id="road-surface" className="bg-slate-900 border border-slate-700 px-1" value={p.surfaceId ?? 'dry_asphalt'} onChange={(e) => commit(setPathField(doc, sp, 'surfaceId', e.target.value === 'dry_asphalt' ? undefined : e.target.value))}>
                    {SURFACE_MATERIAL_IDS.map((sid) => (
                      <option key={sid} value={sid}>
                        {sid}
                      </option>
                    ))}
                  </select>
                  <label htmlFor="road-kerbs" className="text-slate-400">Kerbs</label>
                  <select id="road-kerbs" className="bg-slate-900 border border-slate-700 px-1" value={p.kerbs ?? 'none'} onChange={(e) => commit(setPathField(doc, sp, 'kerbs', e.target.value === 'none' ? undefined : e.target.value))}>
                    <option value="none">none</option>
                    <option value="inner">inner</option>
                    <option value="both">both</option>
                  </select>
                  <label htmlFor="road-guardrails" className="text-slate-400">Guardrails</label>
                  <select id="road-guardrails" className="bg-slate-900 border border-slate-700 px-1" value={p.guardrails ?? 'none'} onChange={(e) => commit(setPathField(doc, sp, 'guardrails', e.target.value === 'none' ? undefined : e.target.value))}>
                    <option value="none">none</option>
                    <option value="outer">outer</option>
                    <option value="both">both</option>
                  </select>
                  <label htmlFor="road-skirt" className="text-slate-400">Terrain skirt</label>
                  <input id="road-skirt" type="checkbox" className="justify-self-start accent-amber-500" checked={Boolean(p.terrainSkirt)} onChange={(e) => commit(setPathField(doc, sp, 'terrainSkirt', e.target.checked ? true : undefined))} />
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-500">
                      <th className="text-left font-normal">#</th>
                      <th className="text-left font-normal">x</th>
                      <th className="text-left font-normal">z</th>
                      <th className="text-left font-normal">height</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.points.map((q, k) => (
                      <tr key={k}>
                        <td className="text-slate-500">{k + 1}</td>
                        <td className="font-mono">{q[0]}</td>
                        <td className="font-mono">{q[1]}</td>
                        <td>
                          <input
                            type="number"
                            min={0}
                            step={1}
                            aria-label={`height of point ${k + 1}`}
                            className="w-16 bg-slate-900 border border-slate-700 px-1"
                            value={q[2] ?? 0}
                            onChange={(e) => commit(setPathPointHeight(doc, sp, k, Math.max(0, Number(e.target.value) || 0)))}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-xs text-slate-500">Raise points 6 m or more to pass over other roads; a road rises and falls between its points.</p>
                <button
                  type="button"
                  className="text-xs px-2 py-0.5 border border-rose-800 text-rose-300 hover:border-rose-400"
                  onClick={() => {
                    const r = removePath(doc, sp);
                    commit(r);
                    if (r.ok) setSelectedPath(null);
                  }}
                >
                  Delete road
                </button>
              </section>
            );
          })()}

          {tab === 'edit' && doc && toolName === 'shortcut' && selectedShortcut !== null && shortcutList(doc)[selectedShortcut] && (
            <ShortcutPanel doc={doc} bake={opened.bake} index={selectedShortcut} onCommit={commit} onDelete={() => setSelectedShortcut(null)} />
          )}

          {tab === 'edit' && doc && toolName === 'lights' && crossing && <SignalPanel key={`${lightsAt!.x},${lightsAt!.z}`} doc={doc} crossing={crossing} onCommit={commit} onLit={setLitRoads} />}

          {tab === 'edit' && live && picked.length > 1 && (
            <section className="p-3 border-b border-slate-800" aria-labelledby="group-h" data-testid="group">
              <h2 id="group-h" className="text-xs font-semibold text-amber-400 mb-1.5">
                {picked.length} selected
              </h2>
              <ul className="max-h-40 overflow-y-auto text-xs text-slate-300">
                {picked.map((i) => (
                  <li key={i}>
                    <button type="button" className="w-full text-left truncate hover:text-amber-300 cursor-pointer" title="Select only this" onClick={() => setSelected(i)}>
                      {entityName(live.entities![i], opened.catalog)}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {tab === 'edit' && doc && live && selected !== null && live.entities?.[selected] && (
            <section className="p-3 border-b border-slate-800" aria-labelledby="inspector-h">
              <h2 id="inspector-h" className="text-xs font-semibold text-amber-400 mb-1.5">
                Selected
              </h2>
              <Inspector
                entity={live.entities[selected]}
                index={selected}
                catalog={opened.catalog}
                errors={opened.errors.filter((e) => new RegExp(`: entities\\[${selected}\\][.:]`).test(e))}
                onSet={(key, value) => commit(setEntityField(doc, selected, key, value))}
                onDelete={deleteSelection}
                onDuplicate={copySelection}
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
                onSet={(key, value) => commit(checkedEdit(setLevelField(doc, key, value)))}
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
                choicesFor={populationChoices}
                onSet={(key, value) => commit(checkedEdit(setPopulationField(doc, key, value)))}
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
                      <span className="text-slate-500 text-xs"> · {m.kind} · {m.steps ? `${m.steps.length} steps` : `${(m.checkpoints ?? []).length} checkpoints`}</span>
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
                    {level?.missions[missionIndex] && (
                      <MissionBlocks
                        mission={level.missions[missionIndex]}
                        faults={opened.errors.filter((e) => errorTarget(e).mission === missionIndex).map(missionFault)}
                        doubts={warnings.filter((w) => w.mission === missionIndex).map((w) => w.message)}
                      />
                    )}
                    {!whyOneStep(m) && (
                      <select
                        aria-label={m.steps ? 'Add a step' : 'Split into steps'}
                        className="text-xs px-1 py-0.5 bg-slate-950 border border-slate-700 hover:border-amber-400"
                        value=""
                        onChange={(e) => {
                          const kind = e.target.value as GoalType;
                          const next = m.steps ? addStep(doc, missionIndex, kind) : splitIntoSteps(doc, missionIndex, kind);
                          commit(checkedEdit(next), m.steps ? 'Add a step' : 'Split into steps');
                          setStepIndex(m.steps?.length ?? 1);
                        }}
                      >
                        <option value="">{m.steps ? '+ Add a step…' : 'Split into steps, and then…'}</option>
                        {Object.entries(STEP_KINDS).map(([kind, { label }]) => (
                          <option key={kind} value={kind}>
                            {label}
                          </option>
                        ))}
                      </select>
                    )}
                    <SchemaForm
                      fields={missionFields().filter((f) => (m.steps ? !ONE_STEP.has(f.key) || f.key in m : f.key !== 'checkpoints' && f.key !== 'steps'))}
                      value={m as Record<string, unknown>}
                      labelPrefix="mission "
                      choicesFor={(path) => missionChoices(path, markerIds)}
                      newItem={(path, items) => (path === 'steps' ? nextStep(items as { id: string }[], m.start) : undefined)}
                      onSet={(key, value) => {
                        commit(checkedEdit(setMissionField(doc, missionIndex, key, value)));
                        if (key === 'id' && typeof value === 'string') setMissionId(value);
                      }}
                    />
                    <MissionRoutePanel
                      doc={doc}
                      place={place}
                      picking={toolName === 'checkpoint'}
                      onPick={() => setToolName(toolName === 'checkpoint' ? 'select' : 'checkpoint')}
                      onStep={setStepIndex}
                      onCommit={commit}
                    />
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

          {tab === 'rig' && <VehicleAssemblyPanel />}

          {tab === 'surface' && doc && (
            <TrackSurfacePanel
              doc={doc}
              cursor={cursor}
              selectedPath={selectedPath}
              flyingPathIndex={flyingPathIndex}
              showRacingLine={showRacingLine}
              onToggleRacingLine={setShowRacingLine}
              onCommit={commit}
              onSelectPath={(idx) => {
                setSelectedPath(idx);
                setToolName('path');
              }}
              onFlyPath={(idx) => {
                setFlyingPathIndex(idx);
                if (idx !== null && viewMode === 'plan') {
                  setViewMode('split');
                  saveViewMode('split');
                }
              }}
            />
          )}

          {tab === 'profile' && (
            <StreamingProfilerPanel
              bake={opened.bake}
              showCells={showStreamingCells}
              onToggleCells={setShowStreamingCells}
            />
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
          </section>
        </aside>
      </div>
      {showOsm && (
        <OsmImportDialog
          currentLevel={doc}
          onClose={() => setShowOsm(false)}
          onMerge={(merged, diff, report) => {
            commit({ ok: true, doc: merged });
            if (merged.bounds.halfExtent > (doc?.bounds.halfExtent ?? 0)) {
              setFitKey((k) => k + 1);
            }
            setShowOsm(false);
            setNotice(
              `Expanded level: +${diff.addedRoads} roads (${diff.skippedRoads} dup), +${diff.addedWater} water, +${diff.addedParks} parks, +${diff.addedPlazas} plazas, +${diff.addedBuildings} buildings` +
                (report.diagnostics.clearanceConflicts ? ` · ${report.diagnostics.clearanceConflicts} clearance warnings` : ''),
            );
          }}
          onImport={(level, report) => {
            open({ source: `levels/${level.id}/level.json`, data: level });
            // A new level from map data: nothing on disk matches it yet.
            setHistory((h) => ({ ...h, savedIndex: -1 }));
            setShowOsm(false);
            setNotice(
              `Imported ${report.roads} roads (${report.raisedRoads} raised), ${report.water} water, ${report.parks} parks, ${report.plazas} plazas, ${report.buildings} buildings` +
                (report.buildingsSkipped ? ` (${report.buildingsSkipped} skipped)` : '') +
                (report.diagnostics.clearanceConflicts ? ` · ${report.diagnostics.clearanceConflicts} clearance warnings` : ''),
            );
          }}
        />
      )}
    </div>
  );
}

type ToolName = 'pan' | 'select' | 'place' | 'road' | 'path' | 'area' | 'paint' | 'checkpoint' | 'lights' | 'shortcut';
type SideTab = 'edit' | 'missions' | 'population' | 'level' | 'rig' | 'surface' | 'profile';
const SIDE_TABS: Array<[SideTab, string]> = [
  ['edit', 'Entities'],
  ['missions', 'Missions'],
  ['population', 'Population'],
  ['level', 'Level'],
  ['rig', 'Rig'],
  ['surface', 'Surface'],
  ['profile', 'Profile'],
];
/** Mission fields that a mission of several steps has in its steps instead. */
const ONE_STEP = new Set<string>([...ONE_STEP_FIELDS, 'checkpoints', 'timeLimitSec']);
const TOOLS: Array<[ToolName, string, string]> = [
  ['pan', 'Pan', 'v'],
  ['select', 'Select', 's'],
  ['road', 'Grid', 'r'],
  ['path', 'Roads', 'p'],
  ['shortcut', 'Shortcuts', 'k'],
  ['area', 'Areas', 'a'],
  ['paint', 'Blocks', 'b'],
  ['checkpoint', 'Checkpoints', 'c'],
  ['lights', 'Lights', 'l'],
];
const TOOL_KEYS: Record<string, ToolName> = { v: 'pan', escape: 'select', s: 'select', r: 'road', p: 'path', k: 'shortcut', a: 'area', b: 'paint', c: 'checkpoint', l: 'lights' };
/** A click this near a crossing's middle means it, m or on a zoomed-out plan px. */
const CROSSING_REACH_M = 30;
const CROSSING_REACH_PX = 14;
/** After an edit the crossing picked is the one still in its place. */
const SAME_CROSSING_M = 2;
const NO_OUTLINES: [] = [];
const AREA_KINDS: Array<[AreaKind, string]> = [
  ['water', 'Water'],
  ['channel', 'River'],
  ['grass', 'Park'],
  ['plaza', 'Plaza'],
];
const AREA_COLORS: Record<AreaKind, string> = { water: '#3b82f6', channel: '#3b82f6', grass: '#4ade80', plaza: '#94a3b8' };
const PATH_WIDTHS = [8, 12, 16, 20, 24, 30];
const PATH_KINDS: Array<[PathStyle['kind'], string]> = [
  ['street', 'Street'],
  ['local', 'Side street'],
  ['freeway', 'Freeway'],
];
/** The palette item that places a marker rather than a structure. */
const MARKER_ITEM = '__marker';
const HANDLE_GAP_PX = 22;
/** The gate's arrow reaches this far past its ring. */
const GATE_GAP_PX = 34;
/** Dragging the rotate handle turns in 5° steps; Q and E turn 15°. */
const ROTATE_SNAP = Math.PI / 36;

/**
 * Yaw that points an entity's front along (dx, dz): cars, markers and
 * structures all face (-sin y, -cos y).
 */
function facingYaw(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz);
}

/** Where the rotate handle sits for an entity that turns, in world metres. */
function rotateHandle(e: NonNullable<LevelDoc['entities']>[number], shape: EntityShape, pxPerM: number): { x: number; z: number } | null {
  if (!hasYaw(e)) return null;
  const yaw = (e as { yawRad?: number }).yawRad ?? 0;
  const reach = (shape.type === 'box' ? Math.max(shape.w, shape.d) / 2 : 0) + HANDLE_GAP_PX / pxPerM;
  return { x: shape.x - Math.sin(yaw) * reach, z: shape.z - Math.cos(yaw) * reach };
}

/** The selected checkpoint's race gate with its handles: an arrow to turn it, an end each side to widen it. */
function drawGate(ctx: CanvasRenderingContext2D, view: PlanView, g: PlanGate): void {
  const h = gateHandles(g, GATE_GAP_PX / view.pxPerM);
  const c = worldToScreen(view, g.x, g.z);
  const tip = worldToScreen(view, h.way.x, h.way.z);
  const [a, b] = h.ends.map((p) => worldToScreen(view, p.x, p.z));
  for (const [color, width] of [['#0f172a', 7], ['#f472b6', 4]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.moveTo(c.x, c.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.stroke();
  }
  ctx.fillStyle = '#f472b6';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.5;
  const s = HANDLE_PX * 0.7;
  for (const e of [a, b]) {
    ctx.fillRect(e.x - s, e.y - s, s * 2, s * 2);
    ctx.strokeRect(e.x - s, e.y - s, s * 2, s * 2);
  }
  ctx.save();
  ctx.translate(tip.x, tip.y);
  ctx.rotate(Math.atan2(g.nz, g.nx));
  ctx.beginPath();
  ctx.moveTo(HANDLE_PX * 1.3, 0);
  ctx.lineTo(-HANDLE_PX * 0.8, -HANDLE_PX);
  ctx.lineTo(-HANDLE_PX * 0.8, HANDLE_PX);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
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
  /** What the edit that made it did, for the Undo button. */
  edit?: string;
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

function fillOutline(ctx: CanvasRenderingContext2D, view: PlanView, pts: ReadonlyArray<readonly [number, number]>, color: string, alpha: number, closed: boolean): void {
  ctx.save();
  ctx.beginPath();
  pts.forEach(([x, z], i) => {
    const c = worldToScreen(view, x, z);
    if (i === 0) ctx.moveTo(c.x, c.y);
    else ctx.lineTo(c.x, c.y);
  });
  if (closed) ctx.closePath();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  if (closed) ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}
