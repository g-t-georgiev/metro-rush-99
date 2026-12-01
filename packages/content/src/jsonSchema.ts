import { z } from 'zod';
import { ContentFormat } from './kinds';
import { CONTENT_SCHEMAS } from './validate';

/** File name under `content/schema/` for each format, e.g. `level.schema.json`. */
export function schemaFileName(format: ContentFormat): string {
  return `${format.replace('metro-rush/', '')}.schema.json`;
}

/**
 * JSON Schema documents generated from the zod schemas, for editor
 * autocomplete (`"$schema": "../schema/level.schema.json"`). They describe the
 * input shape, so fields with defaults are optional. Cross-reference checks
 * (marker ids, unique ids) exist only in `parseContent`.
 */
export function buildJsonSchemas(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [format, schema] of Object.entries(CONTENT_SCHEMAS) as [ContentFormat, z.ZodType][]) {
    const doc = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    out[schemaFileName(format)] = { ...doc, title: format };
  }
  return out;
}
