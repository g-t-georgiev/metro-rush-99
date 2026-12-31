import { MODULAR_KIT_VARIANTS } from '@metro/content';
import { MAX_REPLAY_CARS, MAX_REPLAY_DURATION_SEC, MAX_REPLAY_HZ, MIN_REPLAY_HZ, type RaceReplayRecording } from '@metro/sim/sim/raceReplay';
import { indexReplayFrames } from '@metro/sim/sim/replayFrames';
import { z } from 'zod';
import { REPLAY_RULES } from '@metro/sim/game/content/replayRules';

/**
 * A replay as a file: `MR99RPLY`, the length of the head, the head as JSON and the packed frames, all of it gzipped. In
 * a message it goes as text (`replayAsText`), as phones only share the kinds of files they know. What is opened may come
 * from anybody, so nothing of it is used before it is checked.
 */
const MAGIC = 'MR99RPLY';
const FILE_VERSION = 1;
const TEXT_HEAD = 'Metro Rush 99 replay. Open this file in the game: Events, Replays.';
const MB = 1024 * 1024;
/** Of one call for green: the last turn of each phase, and a few more. */
const MOST_TURNS = 80;

const num = z.number().min(-1e6).max(1e6);
const timeSec = z.number().min(0).max(MAX_REPLAY_DURATION_SEC + 1);
const slot = z.number().int().min(0).max(MAX_REPLAY_CARS - 1);
const id = z.string().regex(/^[\w-]{1,400}$/);
const kit = z.enum(MODULAR_KIT_VARIANTS);

/** How the player's own car looked. */
const CarLook = z.object({
  paintHex: z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
  hasStripes: z.boolean(),
  rimFinish: z.enum(['alloy', 'chrome', 'gold', 'matte']),
  rimSpokes: z.union([z.literal(5), z.literal(7), z.literal(10)]),
  kits: z.object({ frontBumper: kit, rearBumper: kit, spoiler: kit, hood: kit }),
});
export type CarLook = z.infer<typeof CarLook>;

const ReplayInfo = z.object({
  title: z.string().max(200),
  levelId: id,
  /** The layout it was driven on (`levelVersion`). */
  levelVersion: z.string().max(64),
  /** When, ms since 1970. */
  drivenAt: z.number().int().min(0).max(8.64e15),
  timeOfDay: z.enum(['morning', 'noon', 'evening', 'night']),
  weather: z.enum(['clear', 'cloudy', 'rain', 'snow']),
  look: CarLook,
});
export type ReplayInfo = z.infer<typeof ReplayInfo>;

export interface Replay {
  info: ReplayInfo;
  recording: RaceReplayRecording;
}

const HelicopterKey = z.object({ timeSec, here: z.boolean(), lit: z.boolean(), x: num, y: num, z: num, vx: num, vz: num, headingRad: num, aimX: num, aimY: num, aimZ: num });
const ParkedKey = z.object({ timeSec, here: z.boolean(), x: num, y: num, z: num, headingRad: num, driving: z.boolean() });
const PersonKey = z.object({ timeSec, here: z.boolean(), x: num, y: num, z: num, headingRad: num, leap: z.number().min(-1).max(1) });

/** On the game's clock, s: a server's runs for months. */
const clockSec = z.number().min(-1e6).max(1e9);
const SignalKey = z.object({
  timeSec,
  call: z.object({ fromSec: clockSec, untilSec: clockSec, runs: z.array(z.object({ phase: z.number().int().min(0).max(63), at: clockSec, greenSec: z.number().min(0).max(1e6) })).max(MOST_TURNS) }).nullable(),
});

const Head = z.object({
  info: ReplayInfo,
  missionId: id,
  sampleHz: z.number().min(MIN_REPLAY_HZ).max(MAX_REPLAY_HZ),
  roster: z
    .array(z.object({ slot, vehicleId: id, name: z.string().max(60), color: z.tuple([num, num, num]), role: z.enum(['player', 'rival', 'roamer', 'remote', 'traffic', 'police']) }))
    .min(1)
    .max(MAX_REPLAY_CARS)
    .refine((cars) => cars.every((car, i) => car.slot === i)),
  events: z.array(
    z.object({
      timeSec,
      tag: z.enum(['collision', 'sparks', 'tireSmokeBurst', 'gearShift', 'exhaustBackfire', 'partDetach', 'wrecked', 'repaired']),
      carSlot: slot,
      x: num,
      y: num,
      z: num,
      intensity: z.number().min(0).max(2),
      variant: num,
    }),
  ),
  helicopter: z.array(HelicopterKey),
  parked: z.array(z.tuple([z.number().int().min(0).max(10_000), z.array(ParkedKey)])),
  /** Files from before people were noted have none. */
  people: z.array(z.tuple([z.number().int().min(0).max(10_000), z.array(PersonKey)])).optional(),
  /** Files from before the lights were recorded have none. */
  signals: z.object({ startSec: clockSec, calls: z.array(z.tuple([z.number().int().min(0).max(10_000), z.array(SignalKey)])) }).optional(),
});

export type ReplayFileFault = 'not-a-replay' | 'newer' | 'too-big' | 'broken';

export class ReplayFileError extends Error {
  constructor(public readonly why: ReplayFileFault) {
    super(why);
  }
}

/** Thousandths are plenty, and pack better. */
const short = (_key: string, value: unknown): unknown => (typeof value === 'number' && !Number.isInteger(value) ? Math.round(value * 1000) / 1000 : value);

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, most = Infinity): Promise<Uint8Array> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    length += part.value.length;
    if (length > most) {
      await reader.cancel().catch(() => undefined);
      throw new ReplayFileError('too-big');
    }
    parts.push(part.value);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export async function packReplay({ info, recording }: Replay): Promise<Uint8Array> {
  const { missionId, sampleHz, roster, events, helicopter, parked, people, signals } = recording;
  const head = new TextEncoder().encode(JSON.stringify({ info, missionId, sampleHz, roster, events, helicopter, parked: [...parked], ...(people && { people: [...people] }), ...(signals && { signals: { startSec: signals.startSec, calls: [...signals.calls] } }) }, short));
  const start = MAGIC.length + 5;
  const out = new Uint8Array(start + head.length + recording.keyframeByteLength);
  out.set(new TextEncoder().encode(MAGIC));
  out[MAGIC.length] = FILE_VERSION;
  new DataView(out.buffer).setUint32(MAGIC.length + 1, head.length, true);
  out.set(head, start);
  out.set(recording.keyframeBytes.subarray(0, recording.keyframeByteLength), start + head.length);
  return through(out, new CompressionStream('gzip'));
}

/** Reads a file, packed or as text; throws a `ReplayFileError`. */
export async function unpackReplay(file: Uint8Array): Promise<Replay> {
  if (file.length > REPLAY_RULES.fileMb * MB) throw new ReplayFileError('too-big');
  const packed = file[0] === 0x1f && file[1] === 0x8b ? file : fromText(file);
  let bytes: Uint8Array;
  try {
    bytes = await through(packed, new DecompressionStream('gzip'), REPLAY_RULES.unpackedMb * MB);
  } catch (err) {
    throw err instanceof ReplayFileError ? err : new ReplayFileError('broken');
  }
  const start = MAGIC.length + 5;
  if (bytes.length < start || new TextDecoder().decode(bytes.subarray(0, MAGIC.length)) !== MAGIC) throw new ReplayFileError('not-a-replay');
  if (bytes[MAGIC.length] !== FILE_VERSION) throw new ReplayFileError('newer');
  const headLength = new DataView(bytes.buffer, bytes.byteOffset).getUint32(MAGIC.length + 1, true);
  if (start + headLength > bytes.length) throw new ReplayFileError('broken');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + headLength)));
  } catch {
    throw new ReplayFileError('broken');
  }
  const head = Head.safeParse(json);
  const keyframeBytes = bytes.slice(start + headLength);
  const frames = head.success ? indexReplayFrames(keyframeBytes, head.data.roster.length) : null;
  if (!head.success || !frames) throw new ReplayFileError('broken');
  const { info, parked, people, signals, ...rest } = head.data;
  return {
    info,
    recording: { version: 1, levelId: info.levelId, ...rest, ...frames, parked: new Map(parked), ...(people && { people: new Map(people) }), ...(signals && { signals: { startSec: signals.startSec, calls: new Map(signals.calls) } }), keyframeBytes, keyframeByteLength: keyframeBytes.length, inputs: [] },
  };
}

/** The packed file as text, for a message. */
export function replayAsText(packed: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < packed.length; i += 0x8000) binary += String.fromCharCode(...packed.subarray(i, i + 0x8000));
  return `${TEXT_HEAD}\n${btoa(binary).replace(/.{100}/g, '$&\n')}\n`;
}

function fromText(file: Uint8Array): Uint8Array {
  const text = new TextDecoder().decode(file).trim();
  const [first, ...rest] = text.split(/\r?\n/);
  if (first.trim() !== TEXT_HEAD) throw new ReplayFileError('not-a-replay');
  try {
    const binary = atob(rest.join(''));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    throw new ReplayFileError('broken');
  }
}
