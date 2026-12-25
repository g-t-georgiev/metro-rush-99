/*
 * Draws back the buildings of a city that stand on its sidewalks, with the rule
 * the map import follows (`src/editor/buildingSetback.ts`). Safe to run again.
 *
 *   bun scripts/levels/clearSidewalks.ts <level id> [file to write instead of the level]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { formatContentJson } from '@metro/content';
import { setBuildingsBack } from '../../src/editor/buildingSetback';

const [id, out] = process.argv.slice(2);
const file = `content/levels/${id}/level.json`;
const level = JSON.parse(readFileSync(file, 'utf8'));
const { drawnBack, dropped } = setBuildingsBack(level);
writeFileSync(out ?? file, formatContentJson(level));
console.log(`${id}: ${drawnBack} buildings drawn back, ${dropped} left out`);
