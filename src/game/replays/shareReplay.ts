import { packReplay, type Replay, replayAsText } from './replayFile';

export const REPLAY_EXTENSION = 'mr99replay';

export type ShareResult = 'shared' | 'saved' | 'cancelled' | 'failed';

/** `Midtown Checkpoint Race` on Dec 29 2026: `midtown-checkpoint-race-2026-12-29`. */
export function replayFileName({ info }: Replay): string {
  const words = info.title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s_-]+/g, '-').slice(0, 50).replace(/^-|-$/g, '');
  return `${words || 'replay'}-${new Date(info.drivenAt).toISOString().slice(0, 10)}`;
}

/** Hands a replay to the phone's share sheet, or where there is none saves it as a file. */
export async function shareReplay(replay: Replay): Promise<ShareResult> {
  try {
    const packed = await packReplay(replay);
    const name = replayFileName(replay);
    // Browsers share only kinds of files they know, so in a message it is text. A mouse means a computer: there a file is handier.
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    if (touch && typeof navigator.canShare === 'function') {
      const file = new File([replayAsText(packed)], `${name}.txt`, { type: 'text/plain' });
      if (navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: replay.info.title });
          return 'shared';
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
          // Refused after all: save it instead.
        }
      }
    }
    save(packed, `${name}.${REPLAY_EXTENSION}`);
    return 'saved';
  } catch {
    return 'failed';
  }
}

function save(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
