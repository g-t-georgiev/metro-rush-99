/**
 * Writes the JSON Schema files in content/schema/ from the zod schemas in
 * packages/content. With --check, exits non-zero if any file is stale.
 *
 *   bun run content:schema         regenerate
 *   bun run content:check          verify (used by tests)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildJsonSchemas } from '../packages/content/src/index';

const outDir = fileURLToPath(new URL('../content/schema/', import.meta.url));
const check = process.argv.includes('--check');
const schemas = buildJsonSchemas();
const stale: string[] = [];

fs.mkdirSync(outDir, { recursive: true });
for (const [file, doc] of Object.entries(schemas)) {
  const target = path.join(outDir, file);
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
  if (current === text) continue;
  if (check) stale.push(file);
  else fs.writeFileSync(target, text);
}

if (check && stale.length > 0) {
  console.error(`Stale content schemas: ${stale.join(', ')}. Run: bun run content:schema`);
  process.exit(1);
}
console.log(check ? 'Content schemas are up to date.' : `Wrote ${Object.keys(schemas).length} schemas to content/schema/.`);
