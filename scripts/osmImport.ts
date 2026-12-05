/*
 * bun run osm:import <map.osm | overpass.json> --id <level-id> [options]
 *
 * Turns an OpenStreetMap extract into a level file (roads, bridges, water,
 * parks, plazas, buildings as our own prefabs). Get the data from
 * openstreetmap.org (Export → .osm) or from Overpass (the editor's "Import
 * from OpenStreetMap" builds the query). Then run `bun run content:build`.
 * Map data © OpenStreetMap contributors, ODbL: the level credits it.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { formatContentJson } from '@metro/content';
import { parseOsm } from '../src/editor/osm/osmData';
import { osmToLevel } from '../src/editor/osm/osmToLevel';

const HELP = `Usage: bun run osm:import <file> --id <level-id> [--name "Name"] [--size <metres>]
       [--center <lat>,<lon>] [--max-buildings <n>] [--theme <id>] [--out <path>] [--force]

  --size            width of the square map, metres (default 1200)
  --center          middle of the map (default: the middle of the file's bounds)
  --max-buildings   keep at most this many, largest first (default 1500)
  --out             where to write (default content/levels/<id>/level.json)
  --force           overwrite an existing file`;

function main(argv: string[]): number {
  const args = new Map<string, string>();
  const files: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      console.log(HELP);
      return 0;
    }
    if (a === '--force') args.set('force', '1');
    else if (a.startsWith('--')) args.set(a.slice(2), argv[++i] ?? '');
    else files.push(a);
  }
  const id = args.get('id');
  if (files.length !== 1 || !id || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    console.error(HELP);
    return 1;
  }
  const size = Number(args.get('size') ?? 1200);
  const [lat, lon] = args.has('center') ? args.get('center')!.split(',').map(Number) : [NaN, NaN];
  const out = resolve(args.get('out') ?? `content/levels/${id}/level.json`);
  if (existsSync(out) && !args.has('force')) {
    console.error(`${out} exists (add --force to overwrite)`);
    return 1;
  }
  const data = parseOsm(readFileSync(files[0], 'utf8'));
  const { level, report } = osmToLevel(data, {
    id,
    name: args.get('name') ?? id,
    theme: args.get('theme'),
    halfExtent: Math.round(size / 2),
    centerLat: Number.isFinite(lat) ? lat : undefined,
    centerLon: Number.isFinite(lon) ? lon : undefined,
    maxBuildings: args.has('max-buildings') ? Number(args.get('max-buildings')) : undefined,
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, formatContentJson(level));
  console.log(
    `Wrote ${out}: ${report.roads} roads (${report.raisedRoads} raised), ${report.water} water, ${report.parks} parks, ${report.plazas} plazas, ` +
      `${report.buildings} buildings (${report.buildingsSkipped} left out). Now run: bun run content:build`,
  );
  return 0;
}

process.exit(main(process.argv.slice(2)));
