import { describe, expect, test } from 'bun:test';
import type { RunRecordingDTO, RunVerdictDTO } from '@metro/shared';
import { OUTBOX_MAX_RUNS, OUTBOX_STORAGE_KEY, RunOutbox } from '../src/game/services/RunOutbox';

function memoryStore() {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

const run = (missionId: string, timeMs = 60_000) => ({ v: 1, levelId: 'chicago', missionId, timeMs }) as unknown as RunRecordingDTO;
const ok = (rank: number): RunVerdictDTO => ({ ok: true, timeMs: 1, rank, personalBest: false, entry: {} as never });

describe('run outbox', () => {
  test('keeps runs across reloads and sends them in order once the server answers', async () => {
    const store = memoryStore();
    let up = false;
    const sent: string[] = [];
    const send = async (_name: string, r: RunRecordingDTO) => {
      if (!up) return null;
      sent.push(r.missionId);
      return r.missionId === 'b' ? ({ ok: false, reason: 'too fast' } as RunVerdictDTO) : ok(sent.length);
    };
    const first = new RunOutbox(send, store, () => 1000);
    first.queue('Georgi', run('a'));
    first.queue('Georgi', run('b'));
    expect(await first.flush()).toEqual([]);
    expect(JSON.parse(store.data.get(OUTBOX_STORAGE_KEY)!)).toHaveLength(2);

    // The page reloads; the server is back.
    up = true;
    const second = new RunOutbox(send, store);
    expect(second.pending).toBe(2);
    const heard: number[] = [];
    second.onReports((reports) => heard.push(reports.length));
    const reports = await second.flush();
    expect(sent).toEqual(['a', 'b']);
    expect(reports.map((r) => [r.missionId, r.verdict.ok])).toEqual([
      ['a', true],
      ['b', false], // a refusal is an answer too: the run is not sent again
    ]);
    expect(second.pending).toBe(0);
    expect(heard).toEqual([2]);
    expect(JSON.parse(store.data.get(OUTBOX_STORAGE_KEY)!)).toEqual([]);
  });

  test('stops at the first run the server cannot be reached for', async () => {
    let answers = 1;
    const outbox = new RunOutbox(async () => (answers-- > 0 ? ok(1) : null), null);
    outbox.queue('A', run('a'));
    outbox.queue('A', run('b'));
    expect((await outbox.flush()).map((r) => r.missionId)).toEqual(['a']);
    expect(outbox.pending).toBe(1);
  });

  test('one flush at a time', async () => {
    let calls = 0;
    const outbox = new RunOutbox(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      return ok(1);
    }, null);
    outbox.queue('A', run('a'));
    const [x, y] = await Promise.all([outbox.flush(), outbox.flush()]);
    expect(x).toBe(y);
    expect(calls).toBe(1);
  });

  test('the oldest runs give way past the cap, and junk in storage is ignored', () => {
    const store = memoryStore();
    store.data.set(OUTBOX_STORAGE_KEY, JSON.stringify([{ nope: 1 }, 'x']));
    const outbox = new RunOutbox(async () => null, store);
    expect(outbox.pending).toBe(0);
    for (let i = 0; i < OUTBOX_MAX_RUNS + 3; i++) outbox.queue('A', run(`m${i}`));
    expect(outbox.pending).toBe(OUTBOX_MAX_RUNS);
    const kept = JSON.parse(store.data.get(OUTBOX_STORAGE_KEY)!) as Array<{ run: { missionId: string } }>;
    expect(kept[0].run.missionId).toBe('m3');
  });
});
