/**
 * The client side of the dev server's level save endpoint
 * (`scripts/devLevelApi.ts`). Only `bun run dev` serves it; on a build or a
 * Pages preview the probe fails and the editor offers Download instead.
 */
export const DEV_LEVELS_URL = `${import.meta.env?.BASE_URL ?? '/'}api/dev/levels`;

export type DevSaveResult = { ok: true; file: string; created: boolean } | { ok: false; errors: string[] };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Whether the page is served by a dev server that can write level files. */
export async function probeDevSave(fetchFn: Fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchFn(DEV_LEVELS_URL, { headers: { Accept: 'application/json' } });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) return false;
    const body = (await res.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  }
}

/** Writes the level to `content/levels/<id>/level.json` through the dev server. */
export async function saveToRepo(doc: { id?: unknown }, fetchFn: Fetch = fetch): Promise<DevSaveResult> {
  if (typeof doc.id !== 'string') return { ok: false, errors: ['the level has no id'] };
  try {
    const res = await fetchFn(`${DEV_LEVELS_URL}/${encodeURIComponent(doc.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(doc),
    });
    const body = (await res.json()) as DevSaveResult;
    if (body && typeof body === 'object' && 'ok' in body) return body;
    return { ok: false, errors: [`HTTP ${res.status}`] };
  } catch (err) {
    return { ok: false, errors: [(err as Error).message] };
  }
}
