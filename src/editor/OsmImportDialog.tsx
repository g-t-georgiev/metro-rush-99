import { useState } from 'react';
import type { LevelDoc } from './levelEdits';
import { OsmData, overpassQuery, parseOsm } from './osm/osmData';
import { OsmImportReport, osmToLevel } from './osm/osmToLevel';

/** Overpass answers browser requests (CORS); the query is built from the box asked for. */
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

export interface OsmImportDialogProps {
  onImport: (level: LevelDoc, report: OsmImportReport) => void;
  onClose: () => void;
}

const field = 'w-full bg-slate-900 border border-slate-700 px-2 py-1 text-sm';

/**
 * Makes a level from OpenStreetMap: from an exported file (.osm or Overpass
 * JSON) or fetched for a point and size. The result opens as a new, unsaved level.
 */
export function OsmImportDialog({ onImport, onClose }: OsmImportDialogProps) {
  const [id, setId] = useState('osm-city');
  const [name, setName] = useState('OSM City');
  const [lat, setLat] = useState('34.0466');
  const [lon, setLon] = useState('-118.2551');
  const [size, setSize] = useState('1000');
  const [maxBuildings, setMaxBuildings] = useState('1500');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const validId = /^[a-z0-9][a-z0-9-]*$/.test(id);
  const convert = (data: OsmData, center: boolean) => {
    const half = Math.round(Number(size) / 2);
    const { level, report } = osmToLevel(data, {
      id,
      name: name.trim() || id,
      halfExtent: half,
      centerLat: center ? Number(lat) : undefined,
      centerLon: center ? Number(lon) : undefined,
      maxBuildings: Number(maxBuildings) || undefined,
    });
    if (report.roads === 0) throw new Error('no drivable roads in that area');
    onImport(level, report);
  };

  const fromFile = async (file: File) => {
    setError(null);
    setBusy(`Reading ${file.name}…`);
    try {
      convert(parseOsm(await file.text()), false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const fetchArea = async () => {
    const la = Number(lat);
    const lo = Number(lon);
    const half = Number(size) / 2;
    if (!Number.isFinite(la) || !Number.isFinite(lo) || !(half > 50)) {
      setError('enter a latitude, longitude and a size over 100 m');
      return;
    }
    // A little extra round the edges, so roads and coast reach past the map.
    const dLat = (half + 100) / 110_574;
    const dLon = (half + 100) / (111_320 * Math.cos((la * Math.PI) / 180));
    setError(null);
    setBusy('Fetching from OpenStreetMap (Overpass)…');
    try {
      const res = await fetch(OVERPASS_URL, {
        method: 'POST',
        body: new URLSearchParams({ data: overpassQuery(la - dLat, lo - dLon, la + dLat, lo + dLon) }),
      });
      if (!res.ok) throw new Error(`Overpass answered ${res.status}${res.status === 429 ? ' (busy: try again in a minute)' : ''}`);
      convert(parseOsm(await res.text()), true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70" role="dialog" aria-modal="true" aria-labelledby="osm-h">
      <div className="w-[26rem] max-w-[calc(100vw-2rem)] bg-slate-900 border border-slate-700 p-4 space-y-3 text-sm text-slate-200">
        <h2 id="osm-h" className="text-amber-400 font-semibold">
          Import from OpenStreetMap
        </h2>
        <p className="text-xs text-slate-400">
          Roads (bridges raised, freeways and side streets), water and coastline, parks, plazas and buildings, as our own prefabs. No names or brands
          come across. Map data © OpenStreetMap contributors (ODbL); the level credits it in game.
        </p>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-slate-400">
            Level id
            <input className={field} value={id} onChange={(e) => setId(e.target.value)} aria-invalid={!validId} />
          </label>
          <label className="text-xs text-slate-400">
            Name
            <input className={field} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="text-xs text-slate-400">
            Map size (m)
            <input className={field} type="number" min={200} step={100} value={size} onChange={(e) => setSize(e.target.value)} />
          </label>
          <label className="text-xs text-slate-400">
            Most buildings
            <input className={field} type="number" min={0} step={100} value={maxBuildings} onChange={(e) => setMaxBuildings(e.target.value)} />
          </label>
        </div>
        <fieldset className="border border-slate-800 p-2 space-y-2">
          <legend className="text-xs text-slate-400 px-1">Fetch an area</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-slate-400">
              Latitude
              <input className={field} value={lat} onChange={(e) => setLat(e.target.value)} />
            </label>
            <label className="text-xs text-slate-400">
              Longitude
              <input className={field} value={lon} onChange={(e) => setLon(e.target.value)} />
            </label>
          </div>
          <button type="button" disabled={!!busy || !validId} onClick={() => void fetchArea()} className="w-full border border-amber-500 text-amber-300 px-3 py-1.5 hover:bg-amber-500/10 disabled:opacity-40">
            Fetch and import
          </button>
        </fieldset>
        <label className="block text-xs text-slate-400">
          Or open an exported file (.osm from openstreetmap.org's Export, or Overpass JSON)
          <input
            type="file"
            accept=".osm,.xml,.json,application/json,application/xml"
            disabled={!!busy || !validId}
            className="mt-1 block w-full text-xs"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void fromFile(f);
              e.target.value = '';
            }}
          />
        </label>
        {!validId && <p className="text-xs text-rose-300">An id is lowercase letters, digits and dashes.</p>}
        {busy && <p className="text-xs text-amber-200">{busy}</p>}
        {error && (
          <p className="text-xs text-rose-300" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="border border-slate-700 px-3 py-1.5 hover:border-amber-400">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
