/**
 * Prints a fingerprint of everything baked from each level, part by part:
 * colliders, rails, walls, road graph, lamps and so on. Run it before and after
 * a change that must not alter a city (a quicker bake, a refactor) on the same
 * computer and compare the two: the same lines mean the same city, so replays
 * and best times stay valid.
 *
 *   bun run bake:fingerprint > before.txt
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentFormat, checkLevelPack, type Level } from '@metro/content';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { placeStreetLamps } from '../src/game/streetLights';

/** Maps, sets and typed arrays as plain lists, in their order. */
function plain(_key: string, value: unknown): unknown {
  if (value instanceof Map) return { map: [...value] };
  if (value instanceof Set) return { set: [...value] };
  if (ArrayBuffer.isView(value)) return Array.from(value as unknown as ArrayLike<number>);
  return value;
}
const print = (value: unknown): string => createHash('sha256').update(JSON.stringify(value, plain) ?? '').digest('hex').slice(0, 16);

const packsDir = fileURLToPath(new URL('../content/packs', import.meta.url));
const packs = fs.readdirSync(packsDir).flatMap((id): Level[] => {
  const file = path.join(packsDir, id, 'level.json');
  if (!fs.existsSync(file)) return [];
  const checked = checkLevelPack(JSON.parse(fs.readFileSync(file, 'utf8')), file, GAME_CONTENT);
  if (!checked.ok) throw new Error(checked.errors.join('\n'));
  return [checked.level];
});

for (const level of [...GAME_CONTENT.all(ContentFormat.Level), ...packs]) {
  const bake = bakeLevel(level, GAME_CONTENT);
  const { looks, walls, ...rest } = bake;
  for (const [part, value] of Object.entries({ ...rest, ...looks, walls: walls.list() })) console.log(`${level.id}.${part} ${print(value)}`);
  console.log(`${level.id}.streetLamps ${print(placeStreetLamps(bake, createCitySim(bake)))}`);
}
