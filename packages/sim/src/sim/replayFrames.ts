import {
  REPLAY_MASK_ANG,
  REPLAY_MASK_POS,
  REPLAY_MASK_POS_ABS,
  REPLAY_MASK_ROT,
  REPLAY_MASK_STATE,
  REPLAY_MASK_VEL,
  REPLAY_MASK_WHEELS,
  ReplayByteReader,
} from './replayCodec';
import { MAX_REPLAY_CARS, MAX_REPLAY_DURATION_SEC, REPLAY_ANCHOR_INTERVAL, type RaceReplayRecording, type ReplayAnchorEntry } from './raceReplay';

const FRAME_HEAD_BYTES = 6;
const CAR_HEAD_BYTES = 2;
const EVERYTHING = REPLAY_MASK_POS | REPLAY_MASK_POS_ABS | REPLAY_MASK_ROT | REPLAY_MASK_VEL | REPLAY_MASK_ANG | REPLAY_MASK_WHEELS | REPLAY_MASK_STATE;
/** Further from the middle of the map than any city reaches, mm: what is out there came from no game of ours. */
const FURTHEST_MM = 20_000_000;

export type ReplayFrameIndex = Pick<RaceReplayRecording, 'anchors' | 'frameTimes' | 'frameCount' | 'durationSec' | 'rawCarFrameCount'>;

const isFinite16 = (half: number): boolean => (half & 0x7c00) !== 0x7c00;

/**
 * Walks through the packed frames of a replay of `cars` cars and gives what `RaceReplayPlayer` needs to find its way in
 * them. Null when they are not whole, or hold anything the recorder never writes: the file may come from anybody.
 */
export function indexReplayFrames(bytes: Uint8Array, cars: number): ReplayFrameIndex | null {
  const reader = new ReplayByteReader(bytes);
  const left = () => bytes.length - reader.offset;
  const anchors: ReplayAnchorEntry[] = [];
  const frameTimes: number[] = [];
  const at = new Int32Array(MAX_REPLAY_CARS * 3);
  /** Seen since the last anchor. */
  const known = new Uint8Array(MAX_REPLAY_CARS);
  let rawCarFrameCount = 0;

  while (!reader.eof) {
    const byteOffset = reader.offset;
    if (left() < FRAME_HEAD_BYTES) return null;
    const timeSec = reader.readFloat32();
    const count = reader.readUint8();
    const isAnchor = reader.readUint8() === 1;
    const frameIndex = frameTimes.length;
    if (!(timeSec >= (frameTimes[frameIndex - 1] ?? 0)) || timeSec > MAX_REPLAY_DURATION_SEC + 1 || count > cars) return null;
    if (isAnchor) {
      anchors.push({ frameIndex, timeSec, byteOffset });
      known.fill(0);
    } else if (frameIndex - (anchors[anchors.length - 1]?.frameIndex ?? -Infinity) >= REPLAY_ANCHOR_INTERVAL) return null;
    frameTimes.push(timeSec);

    for (let c = 0; c < count; c++) {
      if (left() < CAR_HEAD_BYTES) return null;
      const slot = reader.readUint8();
      const mask = reader.readUint8();
      if (slot >= cars) return null;
      // The first of a car since an anchor has to be all of it.
      if (!known[slot] && (mask & EVERYTHING) !== EVERYTHING) return null;
      const whole = (mask & REPLAY_MASK_POS_ABS) !== 0;
      const has = (field: number) => (mask & field) !== 0;
      const size = (has(REPLAY_MASK_POS) ? (whole ? 12 : 6) : 0) + (has(REPLAY_MASK_ROT) ? 4 : 0) + (has(REPLAY_MASK_VEL) ? 6 : 0) + (has(REPLAY_MASK_ANG) ? 6 : 0) + (has(REPLAY_MASK_WHEELS) ? 6 : 0) + (has(REPLAY_MASK_STATE) ? 2 : 0);
      if (left() < size) return null;
      const next = reader.offset + size;
      if (has(REPLAY_MASK_POS)) {
        for (let k = slot * 3; k < slot * 3 + 3; k++) {
          const mm = whole ? reader.readInt32() : at[k] + reader.readInt16() * 2;
          if (Math.abs(mm) > FURTHEST_MM) return null;
          at[k] = mm;
        }
      }
      if (has(REPLAY_MASK_ROT)) reader.offset += 4;
      const halves = (has(REPLAY_MASK_VEL) ? 3 : 0) + (has(REPLAY_MASK_ANG) ? 3 : 0);
      for (let i = 0; i < halves; i++) if (!isFinite16(reader.readUint16())) return null;
      reader.offset = next;
      known[slot] = 1;
      rawCarFrameCount++;
    }
  }
  if (frameTimes.length < 2 || anchors.length === 0) return null;
  return { anchors, frameTimes, frameCount: frameTimes.length, durationSec: frameTimes[frameTimes.length - 1], rawCarFrameCount };
}
