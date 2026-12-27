import { useEffect, useMemo, useRef, useState } from 'react';
import type { LevelDoc } from './levelEdits';
import {
  boundsAroundCenter,
  buildOsmTiles,
  clearOsmTileCache,
  fetchOsmArea,
  GeoBounds,
  OsmFetchProgress,
  OsmMirrorHealth,
  probeOsmMirrors,
} from './osm/osmClient';
import { OsmData, parseOsm } from './osm/osmData';
import { mergeOsmLevel, OsmImportReport, OsmMergeDiff, osmToLevel } from './osm/osmToLevel';

const BASE_URL = import.meta.env?.BASE_URL ?? '/';
const DEV_OSM_URL = `${BASE_URL}api/dev/osm`;

const CITY_PRESETS = [
  {
    key: 'los-angeles',
    label: 'Los Angeles (2.2 km)',
    id: 'midtown',
    name: 'Midtown',
    lat: '34.0466',
    lon: '-118.2551',
    size: '2200',
    maxBuildings: '1300',
  },
  {
    key: 'chicago',
    label: 'Chicago Loop (2.2 km)',
    id: 'chicago',
    name: 'Chicago Loop',
    lat: '41.8830',
    lon: '-87.6300',
    size: '2200',
    maxBuildings: '1300',
  },
] as const;

type ImportMode = 'merge' | 'replace';

interface PreviewResult {
  mode: ImportMode;
  level: LevelDoc;
  report: OsmImportReport;
  diff?: OsmMergeDiff;
  sourceLabel: string;
  tiles?: number;
  cachedTiles?: number;
  mirrorsUsed?: string[];
}

export interface OsmImportDialogProps {
  currentLevel?: LevelDoc | null;
  onImport: (level: LevelDoc, report: OsmImportReport) => void;
  onMerge?: (merged: LevelDoc, diff: OsmMergeDiff, report: OsmImportReport) => void;
  onClose: () => void;
}

const field = 'w-full bg-slate-950 border border-slate-700 px-2 py-1 text-xs text-slate-100 focus:border-amber-400 focus:outline-none';

function presetForLevel(level?: LevelDoc | null) {
  if (!level) return CITY_PRESETS[0];
  return CITY_PRESETS.find((p) => p.id === level.id) ?? CITY_PRESETS[0];
}

/**
 * Live OpenStreetMap fetch, tile-cached downloader, and non-destructive expander.
 * Supports multi-mirror failover via the dev proxy, live mirror health badges,
 * tile-grid coverage preview, dry-run elevation diagnostics, and safe merge diffing.
 */
export function OsmImportDialog({ currentLevel, onImport, onMerge, onClose }: OsmImportDialogProps) {
  const canMerge = Boolean(currentLevel && onMerge);
  const initialPreset = presetForLevel(currentLevel);

  const [mode, setMode] = useState<ImportMode>(canMerge ? 'merge' : 'replace');
  const [id, setId] = useState<string>(currentLevel?.id ?? initialPreset.id);
  const [name, setName] = useState<string>(currentLevel?.name ?? initialPreset.name);
  const [lat, setLat] = useState<string>(initialPreset.lat);
  const [lon, setLon] = useState<string>(initialPreset.lon);
  const [size, setSize] = useState<string>(
    currentLevel ? String(Math.max(2200, Math.round(currentLevel.bounds.halfExtent * 2))) : initialPreset.size,
  );
  const [maxBuildings, setMaxBuildings] = useState<string>(initialPreset.maxBuildings);
  const [useCache, setUseCache] = useState(true);
  const [keepInside, setKeepInside] = useState(true);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  const [mirrors, setMirrors] = useState<OsmMirrorHealth[] | null>(null);
  const [probing, setProbing] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<OsmFetchProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const refreshHealth = async () => {
    setProbing(true);
    try {
      const list = await probeOsmMirrors(BASE_URL);
      setMirrors(list);
    } catch {
      setMirrors([]);
    } finally {
      setProbing(false);
    }
  };

  useEffect(() => {
    void refreshHealth();
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const validId = /^[a-z0-9][a-z0-9-]*$/.test(id);
  const numLat = Number(lat);
  const numLon = Number(lon);
  const numSize = Number(size);
  const halfExtent = Math.round(numSize / 2);
  const validGeo = Number.isFinite(numLat) && Number.isFinite(numLon) && numLat >= -85 && numLat <= 85 && numLon >= -180 && numLon <= 180 && halfExtent > 50;

  const tilePreview = useMemo(() => {
    if (!validGeo) return null;
    const bounds = boundsAroundCenter(numLat, numLon, halfExtent);
    const tiles = buildOsmTiles(bounds);
    const rows = Math.max(...tiles.map((t) => t.row)) + 1;
    const cols = Math.max(...tiles.map((t) => t.col)) + 1;
    return { bounds, tiles, rows, cols };
  }, [validGeo, numLat, numLon, halfExtent]);

  const buildPreview = (
    data: OsmData,
    center: boolean,
    cfg: { id: string; name: string; lat: string; lon: string; size: string; maxBuildings: string },
    targetMode: ImportMode,
    meta: { sourceLabel: string; tiles?: number; cachedTiles?: number; mirrorsUsed?: string[] },
  ): PreviewResult => {
    const half = Math.round(Number(cfg.size) / 2);
    const { level: incoming, report } = osmToLevel(data, {
      id: targetMode === 'merge' && currentLevel ? currentLevel.id : cfg.id,
      name: targetMode === 'merge' && currentLevel ? currentLevel.name : cfg.name.trim() || cfg.id,
      halfExtent: half,
      centerLat: center ? Number(cfg.lat) : undefined,
      centerLon: center ? Number(cfg.lon) : undefined,
      maxBuildings: Number(cfg.maxBuildings) || undefined,
      mappedHalfExtent: targetMode === 'merge' && currentLevel && keepInside && half > currentLevel.bounds.halfExtent ? currentLevel.bounds.halfExtent : undefined,
    });
    if (report.roads === 0) throw new Error('No drivable roads found in that area.');
    if (targetMode === 'merge' && currentLevel) {
      const { level: merged, diff } = mergeOsmLevel(currentLevel, incoming, { keepInside });
      return { mode: 'merge', level: merged, report, diff, ...meta };
    }
    return { mode: 'replace', level: incoming, report, ...meta };
  };

  const fromFile = async (file: File) => {
    setError(null);
    setPreview(null);
    setBusy(`Reading ${file.name}…`);
    try {
      const data = parseOsm(await file.text());
      const res = buildPreview(
        data,
        false,
        { id, name, lat, lon, size, maxBuildings },
        mode,
        { sourceLabel: file.name },
      );
      setPreview(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const fetchArea = async (preset?: (typeof CITY_PRESETS)[number]) => {
    const cfg = preset
      ? { id: preset.id, name: preset.name, lat: preset.lat, lon: preset.lon, size: preset.size, maxBuildings: preset.maxBuildings }
      : { id, name, lat, lon, size, maxBuildings };
    if (preset) {
      if (mode === 'replace') {
        setId(preset.id);
        setName(preset.name);
      }
      setLat(preset.lat);
      setLon(preset.lon);
      setSize(preset.size);
      setMaxBuildings(preset.maxBuildings);
    }

    const la = Number(cfg.lat);
    const lo = Number(cfg.lon);
    const half = Math.round(Number(cfg.size) / 2);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || !(half > 50)) {
      setError('Enter a valid latitude, longitude, and map size over 100 m.');
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setError(null);
    setPreview(null);
    setProgress(null);
    setBusy(`Connecting to OpenStreetMap for ${cfg.name || 'area'}…`);
    try {
      // Try cached full-city dev extract first when a preset is selected.
      if (preset?.key) {
        try {
          const cached = await fetch(`${DEV_OSM_URL}?city=${encodeURIComponent(preset.key)}`, { signal: ctrl.signal });
          if (cached.ok && (cached.headers.get('content-type') ?? '').includes('application/json')) {
            const data = parseOsm(await cached.text());
            setPreview(
              buildPreview(data, true, cfg, mode, {
                sourceLabel: `Dev extract (${preset.key})`,
                tiles: 1,
                cachedTiles: 1,
                mirrorsUsed: ['dev-extract'],
              }),
            );
            return;
          }
        } catch (e) {
          if ((e as Error).name === 'AbortError') throw e;
          // Fall through cleanly to live multi-mirror fetch.
        }
      }

      const bounds: GeoBounds = boundsAroundCenter(la, lo, half);
      const res = await fetchOsmArea(bounds, {
        useCache,
        baseUrl: BASE_URL,
        signal: ctrl.signal,
        onProgress: (p) => {
          setProgress(p);
          setBusy(p.status);
        },
      });
      setPreview(
        buildPreview(res.data, true, cfg, mode, {
          sourceLabel: `Live OSM (${res.mirrorsUsed.join(', ')})`,
          tiles: res.tiles,
          cachedTiles: res.cachedTiles,
          mirrorsUsed: res.mirrorsUsed,
        }),
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setError('Fetch cancelled.');
      } else {
        setError((err as Error).message);
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setBusy(null);
    }
  };

  const applyPreview = () => {
    if (!preview) return;
    if (preview.mode === 'merge' && preview.diff && onMerge) {
      onMerge(preview.level, preview.diff, preview.report);
    } else {
      onImport(preview.level, preview.report);
    }
  };

  const handleClearCache = async () => {
    await clearOsmTileCache();
    setCacheNotice('Tile cache cleared.');
    setTimeout(() => setCacheNotice(null), 2500);
  };

  const pct = progress && progress.totalTiles > 0 ? Math.round((progress.completedTiles / progress.totalTiles) * 100) : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3" role="dialog" aria-modal="true" aria-labelledby="osm-h">
      <div className="w-[36rem] max-w-full max-h-[calc(100vh-2rem)] overflow-y-auto bg-slate-900 border border-slate-700 p-4 space-y-3 text-sm text-slate-200 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 id="osm-h" className="text-amber-400 font-semibold">
              Live OpenStreetMap Import &amp; Expand
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Multi-mirror Overpass fetch with tile caching, elevation smoothing, and non-destructive merge. Data © OpenStreetMap contributors (ODbL).
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-100 px-1.5 py-0.5 text-xs border border-slate-700 cursor-pointer">
            ✕
          </button>
        </div>

        {/* Mode toggle */}
        <div className="grid grid-cols-2 gap-1.5 bg-slate-950 p-1 border border-slate-800">
          <button
            type="button"
            disabled={!canMerge || !!busy}
            onClick={() => {
              setMode('merge');
              setPreview(null);
            }}
            className={`px-2 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 ${
              mode === 'merge' ? 'bg-emerald-600/25 border border-emerald-500/70 text-emerald-200' : 'border border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Expand Open Level (Safe Merge)
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => {
              setMode('replace');
              setPreview(null);
            }}
            className={`px-2 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 ${
              mode === 'replace' ? 'bg-amber-500/20 border border-amber-500/70 text-amber-200' : 'border border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            New / Replace Level
          </button>
        </div>

        {mode === 'merge' && currentLevel ? (
          <p className="text-[11px] text-emerald-300/90 bg-emerald-950/30 border border-emerald-800/60 px-2.5 py-1.5">
            Merges new roads, water, parks, plazas, and buildings into <strong>{currentLevel.name}</strong>. Keeps all missions, markers, hand-placed props, ramps, and barriers intact.
          </p>
        ) : (
          <p className="text-[11px] text-amber-300/90 bg-amber-950/25 border border-amber-800/60 px-2.5 py-1.5">
            Builds a fresh level from OSM data. Existing unsaved edits will only be replaced after you click Apply.
          </p>
        )}

        {/* Mirror health bar */}
        <div className="border border-slate-800 bg-slate-950/60 px-2.5 py-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-wider text-slate-400">Live Mirror Health</span>
            <button
              type="button"
              disabled={probing}
              onClick={() => void refreshHealth()}
              className="text-[11px] text-sky-300 hover:text-sky-200 disabled:opacity-40 cursor-pointer"
            >
              {probing ? 'Checking…' : 'Refresh'}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {mirrors === null ? (
              <span className="text-[11px] text-slate-500">Probing Overpass mirrors…</span>
            ) : mirrors.length === 0 ? (
              <span className="text-[11px] text-slate-500">Status check unavailable — failover still active.</span>
            ) : (
              mirrors.map((m) => (
                <span
                  key={m.id}
                  title={m.error ?? `${m.latencyMs} ms`}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] border ${
                    m.ok ? 'border-emerald-700/70 bg-emerald-950/40 text-emerald-200' : 'border-rose-800/70 bg-rose-950/30 text-rose-300'
                  }`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${m.ok ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                  {m.label}
                  {m.ok ? <span className="text-emerald-400/80">{m.latencyMs}ms</span> : m.status ? <span className="text-rose-400/80">{m.status}</span> : null}
                </span>
              ))
            )}
          </div>
        </div>

        {/* City presets */}
        <div className="grid grid-cols-2 gap-2">
          {CITY_PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              disabled={!!busy}
              onClick={() => void fetchArea(preset)}
              className="border border-sky-500/60 bg-sky-950/35 text-sky-200 px-2.5 py-1.5 text-xs font-medium hover:bg-sky-500/20 disabled:opacity-40 cursor-pointer"
            >
              Fetch {preset.label}
            </button>
          ))}
        </div>

        {/* Form + compact SVG tile grid preview */}
        <div className="grid grid-cols-[1fr_7.5rem] gap-3 items-start">
          <div className="grid grid-cols-2 gap-2">
            {mode === 'replace' && (
              <>
                <label className="text-[11px] text-slate-400">
                  Level id
                  <input className={field} value={id} onChange={(e) => setId(e.target.value)} aria-invalid={!validId} />
                </label>
                <label className="text-[11px] text-slate-400">
                  Name
                  <input className={field} value={name} onChange={(e) => setName(e.target.value)} />
                </label>
              </>
            )}
            <label className="text-[11px] text-slate-400">
              Latitude
              <input className={field} value={lat} onChange={(e) => setLat(e.target.value)} />
            </label>
            <label className="text-[11px] text-slate-400">
              Longitude
              <input className={field} value={lon} onChange={(e) => setLon(e.target.value)} />
            </label>
            <label className="text-[11px] text-slate-400">
              Map size (m)
              <input className={field} type="number" min={200} step={200} value={size} onChange={(e) => setSize(e.target.value)} />
            </label>
            <label className="text-[11px] text-slate-400">
              Most buildings
              <input className={field} type="number" min={0} step={100} value={maxBuildings} onChange={(e) => setMaxBuildings(e.target.value)} />
            </label>
          </div>

          <div className="border border-slate-800 bg-slate-950 p-1.5 text-center space-y-1">
            <TileGridSvg
              rows={tilePreview?.rows ?? 1}
              cols={tilePreview?.cols ?? 1}
              existingRatio={
                mode === 'merge' && currentLevel && halfExtent > 0
                  ? Math.min(1, currentLevel.bounds.halfExtent / halfExtent)
                  : 0
              }
            />
            <div className="text-[10px] text-slate-400 leading-tight">
              {tilePreview ? `${tilePreview.tiles.length} tile${tilePreview.tiles.length === 1 ? '' : 's'} (${tilePreview.rows}×${tilePreview.cols})` : 'Invalid box'}
            </div>
          </div>
        </div>

        {mode === 'merge' && (
          <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={keepInside}
              onChange={(e) => {
                setKeepInside(e.target.checked);
                setPreview(null);
              }}
              className="accent-emerald-400"
            />
            Leave the area already mapped as it is
          </label>
        )}

        {/* Cache toggle & actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input type="checkbox" checked={useCache} onChange={(e) => setUseCache(e.target.checked)} className="accent-amber-400" />
            Use browser tile cache (7-day TTL)
          </label>
          <div className="flex items-center gap-2">
            {cacheNotice && <span className="text-[11px] text-emerald-300">{cacheNotice}</span>}
            <button type="button" disabled={!!busy} onClick={() => void handleClearCache()} className="text-[11px] text-slate-400 hover:text-slate-200 underline cursor-pointer disabled:opacity-40">
              Clear cache
            </button>
          </div>
        </div>

        <div className="grid grid-cols-[1fr_auto] gap-2">
          <button
            type="button"
            disabled={!!busy || !validGeo || (mode === 'replace' && !validId)}
            onClick={() => void fetchArea()}
            className="border border-amber-500 bg-amber-500/10 text-amber-200 px-3 py-1.5 text-xs font-medium hover:bg-amber-500/20 disabled:opacity-40 cursor-pointer"
          >
            {mode === 'merge' ? 'Fetch & Preview Expansion Diff' : 'Fetch & Preview Level'}
          </button>
          {busy ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="border border-rose-500/70 bg-rose-950/40 text-rose-200 px-3 py-1.5 text-xs hover:bg-rose-500/20 cursor-pointer"
            >
              Cancel
            </button>
          ) : null}
        </div>

        {/* Progress bar */}
        {busy && (
          <div className="space-y-1 border border-slate-800 bg-slate-950/80 p-2">
            <div className="flex justify-between text-[11px] text-amber-200">
              <span>{busy}</span>
              {progress && progress.totalTiles > 0 ? <span>{pct}%</span> : null}
            </div>
            <div className="h-1.5 w-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-amber-400 transition-all duration-150"
                style={{ width: `${progress ? Math.max(8, pct) : 25}%` }}
              />
            </div>
            {progress && (
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>Mirror: {progress.activeMirror}</span>
                <span>
                  {progress.cachedTiles} cached · {progress.elementsSoFar} elements
                </span>
              </div>
            )}
          </div>
        )}

        {/* Local file fallback */}
        <label className="block text-[11px] text-slate-400 border-t border-slate-800 pt-2">
          Or load an exported file (.osm XML or Overpass JSON)
          <input
            type="file"
            accept=".osm,.xml,.json,application/json,application/xml"
            disabled={!!busy || (mode === 'replace' && !validId)}
            className="mt-1 block w-full text-xs text-slate-300"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void fromFile(f);
              e.target.value = '';
            }}
          />
        </label>

        {!validId && mode === 'replace' && <p className="text-xs text-rose-300">Level id must be lowercase letters, digits, and dashes.</p>}
        {error && (
          <p className="text-xs text-rose-300 border border-rose-800/70 bg-rose-950/30 px-2.5 py-1.5" role="alert">
            {error}
          </p>
        )}

        {/* Dry-run preview & elevation diagnostics */}
        {preview && (
          <div className="border border-emerald-700/70 bg-slate-950/85 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-emerald-300">
                Ready to apply — {preview.sourceLabel}
              </span>
              {preview.tiles ? (
                <span className="text-[10px] text-slate-400">
                  {preview.tiles} tile{preview.tiles === 1 ? '' : 's'} ({preview.cachedTiles ?? 0} cached)
                </span>
              ) : null}
            </div>

            {preview.diff ? (
              <div className="grid grid-cols-3 gap-x-3 gap-y-1 text-[11px]">
                <span className="text-slate-300">
                  Roads: <strong className="text-emerald-300">+{preview.diff.addedRoads}</strong> <span className="text-slate-500">({preview.diff.skippedRoads} dup)</span>
                </span>
                <span className="text-slate-300">
                  Buildings: <strong className="text-emerald-300">+{preview.diff.addedBuildings}</strong> <span className="text-slate-500">({preview.diff.skippedBuildings} skip)</span>
                </span>
                <span className="text-slate-300">
                  Water: <strong className="text-sky-300">+{preview.diff.addedWater}</strong>
                </span>
                <span className="text-slate-300">
                  Parks: <strong className="text-emerald-300">+{preview.diff.addedParks}</strong>
                </span>
                <span className="text-slate-300">
                  Plazas: <strong className="text-amber-300">+{preview.diff.addedPlazas}</strong>
                </span>
                <span className="text-slate-300">
                  Extent: <strong>{preview.diff.oldHalfExtent * 2}→{preview.diff.newHalfExtent * 2}m</strong>
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-x-3 gap-y-1 text-[11px] text-slate-300">
                <span>Roads: <strong>{preview.report.roads}</strong> ({preview.report.raisedRoads} raised)</span>
                <span>Buildings: <strong>{preview.report.buildings}</strong> ({preview.report.buildingsSkipped} skip)</span>
                <span>Water: <strong>{preview.report.water}</strong></span>
                <span>Parks: <strong>{preview.report.parks}</strong></span>
                <span>Plazas: <strong>{preview.report.plazas}</strong></span>
                <span>Extent: <strong>{preview.level.bounds.halfExtent * 2}m</strong></span>
              </div>
            )}

            <div className="border-t border-slate-800 pt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-400">
              <span>Max grade: <strong className={preview.report.diagnostics.maxSlopePct > 12 ? 'text-amber-300' : 'text-emerald-300'}>{preview.report.diagnostics.maxSlopePct}%</strong></span>
              <span>Steep (&gt;12%): <strong>{preview.report.diagnostics.steepSegments}</strong></span>
              <span>Clearance conflicts: <strong className={preview.report.diagnostics.clearanceConflicts > 0 ? 'text-rose-300' : 'text-emerald-300'}>{preview.report.diagnostics.clearanceConflicts}</strong></span>
              <span>Clamped nodes: <strong>{preview.report.diagnostics.clampedNodes}</strong></span>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setPreview(null)} className="border border-slate-700 px-3 py-1 text-xs hover:border-slate-500 cursor-pointer">
                Discard preview
              </button>
              <button
                type="button"
                onClick={applyPreview}
                className="border border-emerald-500 bg-emerald-600/30 text-emerald-100 px-3 py-1 text-xs font-medium hover:bg-emerald-500/35 cursor-pointer"
              >
                {preview.mode === 'merge' ? 'Merge into Level' : 'Replace Level'}
              </button>
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="border border-slate-700 px-3 py-1.5 text-xs hover:border-amber-400 cursor-pointer">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function TileGridSvg({ rows, cols, existingRatio }: { rows: number; cols: number; existingRatio: number }) {
  const size = 96;
  const cw = size / Math.max(1, cols);
  const ch = size / Math.max(1, rows);
  const existingSize = existingRatio > 0 ? size * existingRatio : 0;
  const ex = (size - existingSize) / 2;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="mx-auto block bg-slate-900 border border-slate-800" aria-label={`Tile grid ${rows} by ${cols}`}>
      {Array.from({ length: rows }).map((_, r) =>
        Array.from({ length: cols }).map((__, c) => (
          <rect
            key={`${r}-${c}`}
            x={c * cw + 1}
            y={r * ch + 1}
            width={Math.max(1, cw - 2)}
            height={Math.max(1, ch - 2)}
            fill="rgba(56, 189, 248, 0.14)"
            stroke="rgba(56, 189, 248, 0.55)"
            strokeWidth={0.8}
          />
        )),
      )}
      {existingSize > 0 && (
        <rect
          x={ex}
          y={ex}
          width={existingSize}
          height={existingSize}
          fill="rgba(16, 185, 129, 0.16)"
          stroke="rgba(52, 211, 153, 0.9)"
          strokeDasharray="3 2"
          strokeWidth={1.1}
        />
      )}
      <circle cx={size / 2} cy={size / 2} r={2.2} fill="#fbbf24" />
    </svg>
  );
}
