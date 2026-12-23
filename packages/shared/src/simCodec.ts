import type { CarNetStateDTO, SimCarDTO } from './netsim';

/*
 * `sim:state` on the wire. Each car is a fixed row of whole numbers (every
 * value scaled to the precision it needs: millimetres, 1/10000 of a
 * quaternion component, and so on), and a row is sent only as the entries
 * that changed since a state the client has said it received. A parked or
 * gridded car costs a few bytes; a moving one sends its pose and little
 * else. A client that has not acknowledged anything recent gets full rows.
 */

/** How many states the server remembers per client, and the client keeps, as possible bases. */
export const SIM_HISTORY = 32;

/** One car on the wire: `f` a full row, or `d` the changes from the base as index, value pairs. */
export interface SimCarWire {
  p: string;
  f?: number[];
  d?: number[];
  /** The car's vehicle id: sent only when the base the row is encoded against has another (or none). */
  v?: string;
}

export interface SimStateWire {
  /** This state's number, counting up per client. */
  id: number;
  /** The state `d` rows are relative to; -1 when every row is full. */
  base: number;
  /** Server world time, ms. */
  time: number;
  cars: SimCarWire[];
}

/** Scale of each entry in a row, in row order. */
const LAYOUT: ReadonlyArray<[keyof CarNetStateDTO | 'ack' | 'at' | 'tp' | 'kmh' | 'drift' | 'ghost' | 'hl', number, number]> = [
  // [field, entries, scale]
  ['position', 3, 1000],
  ['rotation', 4, 10000],
  ['velocity', 3, 1000],
  ['angularVelocity', 3, 1000],
  ['steer', 1, 10000],
  ['suspension', 4, 10000],
  ['health', 1, 100],
  ['disabledTimer', 1, 1000],
  ['deformLevels', 4, 1000],
  ['transmissionMode', 1, 1],
  ['manualGear', 1, 1],
  ['reverseArmed', 1, 1],
  ['stoppedSec', 1, 1000],
  ['sinkTimer', 1, 1000],
  ['sinkAt', 3, 1000],
  ['ack', 1, 1],
  ['at', 1, 1000],
  ['tp', 1, 1],
  ['kmh', 1, 1],
  ['drift', 1, 1],
  ['ghost', 1, 1],
  ['hl', 1, 1],
];

export const SIM_ROW_LENGTH = LAYOUT.reduce((n, [, len]) => n + len, 0);

/** A car's state as a row of whole numbers. */
export function encodeSimCar(car: SimCarDTO): number[] {
  const row: number[] = [];
  const src: Record<string, unknown> = {
    ...car.s,
    ack: car.ack,
    at: car.at,
    tp: car.tp,
    kmh: car.kmh,
    drift: car.drift,
    ghost: car.ghost ?? 0,
    hl: Boolean(car.hl),
  };
  for (const [field, len, scale] of LAYOUT) {
    const v = src[field];
    if (field === 'transmissionMode') row.push(v === 'manual' ? 1 : 0);
    else if (typeof v === 'boolean') row.push(v ? 1 : 0);
    else if (len === 1) row.push(Math.round((v as number) * scale));
    else for (let i = 0; i < len; i++) row.push(Math.round((v as number[])[i] * scale));
  }
  return row;
}

export function decodeSimCar(peerId: string, row: readonly number[]): SimCarDTO {
  const out: Record<string, unknown> = {};
  let k = 0;
  for (const [field, len, scale] of LAYOUT) {
    if (field === 'transmissionMode') out[field] = row[k++] === 1 ? 'manual' : 'auto';
    else if (field === 'reverseArmed' || field === 'drift' || field === 'hl') out[field] = row[k++] === 1;
    else if (len === 1) out[field] = row[k++] / scale;
    else {
      const a: number[] = [];
      for (let i = 0; i < len; i++) a.push(row[k++] / scale);
      out[field] = a;
    }
  }
  // Rounded components leave the quaternion a little off unit length: put it back.
  const q = out.rotation as number[];
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  out.rotation = q.map((c) => c / n);
  const { ack, at, tp, kmh, drift, ghost, hl, ...s } = out;
  return {
    peerId,
    ack: ack as number,
    at: at as number,
    tp: tp as number,
    kmh: kmh as number,
    drift: drift as boolean,
    ghost: (ghost === 1 ? 1 : ghost === 2 ? 2 : 0) as 0 | 1 | 2,
    hl: hl as boolean,
    s: s as unknown as CarNetStateDTO,
  };
}

/** The entries of `row` that differ from `base`, as index, value pairs. */
export function diffRow(base: readonly number[], row: readonly number[]): number[] {
  const d: number[] = [];
  for (let i = 0; i < row.length; i++) if (row[i] !== base[i]) d.push(i, row[i]);
  return d;
}

export function applyDiff(base: readonly number[], d: readonly number[]): number[] {
  const row = base.slice();
  for (let i = 0; i + 1 < d.length; i += 2) {
    const at = d[i];
    if (Number.isInteger(at) && at >= 0 && at < row.length) row[at] = d[i + 1];
  }
  return row;
}

/** The server's side, one per client: numbers states, remembers what it sent, encodes against the last acknowledged. */
export class SimStateEncoder {
  private nextId = 1;
  private acked = -1;
  private readonly sent = new Map<number, Map<string, number[]>>();
  private readonly sentVehicles = new Map<number, Map<string, string>>();

  /** The client says it has state `id`. */
  public ack(id: number): void {
    if (Number.isInteger(id) && id > this.acked && this.sent.has(id)) this.acked = id;
  }

  public encode(cars: readonly SimCarDTO[], timeSec: number): SimStateWire {
    const id = this.nextId++;
    const baseRows = this.sent.get(this.acked) ?? null;
    const baseVehicles = baseRows ? this.sentVehicles.get(this.acked) : undefined;
    const rows = new Map<string, number[]>();
    const vehicles = new Map<string, string>();
    const wire: SimCarWire[] = [];
    for (const car of cars) {
      const row = encodeSimCar(car);
      rows.set(car.peerId, row);
      const prev = baseRows?.get(car.peerId);
      const entry: SimCarWire = prev ? { p: car.peerId, d: diffRow(prev, row) } : { p: car.peerId, f: row };
      if (car.vehicleId) {
        vehicles.set(car.peerId, car.vehicleId);
        if (!prev || baseVehicles?.get(car.peerId) !== car.vehicleId) entry.v = car.vehicleId;
      }
      wire.push(entry);
    }
    this.sent.set(id, rows);
    this.sentVehicles.set(id, vehicles);
    for (const old of this.sent.keys()) {
      if (old <= id - SIM_HISTORY) {
        this.sent.delete(old);
        this.sentVehicles.delete(old);
      }
    }
    if (!this.sent.has(this.acked)) this.acked = -1;
    return { id, base: baseRows ? this.acked : -1, time: Math.round(timeSec * 1000), cars: wire };
  }
}

/** The client's side: decodes states against those it has, and says which it has. */
export class SimStateDecoder {
  /** The newest state decoded: send it back as the acknowledgement. */
  public latest = -1;
  private readonly got = new Map<number, Map<string, number[]>>();
  private readonly gotVehicles = new Map<number, Map<string, string>>();

  /** The cars of a state, or null when its base is gone (lost or too old); the server then falls back to full rows. */
  public decode(msg: SimStateWire): SimCarDTO[] | null {
    const base = msg.base >= 0 ? this.got.get(msg.base) : undefined;
    if (msg.base >= 0 && !base) return null;
    const baseVehicles = msg.base >= 0 ? this.gotVehicles.get(msg.base) : undefined;
    const rows = new Map<string, number[]>();
    const vehicles = new Map<string, string>();
    const cars: SimCarDTO[] = [];
    for (const c of msg.cars) {
      let row: number[] | null = null;
      if (Array.isArray(c.f) && c.f.length === SIM_ROW_LENGTH) row = c.f;
      else if (Array.isArray(c.d) && base?.has(c.p)) row = applyDiff(base.get(c.p)!, c.d);
      if (!row) continue;
      rows.set(c.p, row);
      const car = decodeSimCar(c.p, row);
      const vehicleId = typeof c.v === 'string' ? c.v.slice(0, 64) : baseVehicles?.get(c.p);
      if (vehicleId) {
        vehicles.set(c.p, vehicleId);
        car.vehicleId = vehicleId;
      }
      cars.push(car);
    }
    this.got.set(msg.id, rows);
    this.gotVehicles.set(msg.id, vehicles);
    if (msg.id > this.latest) this.latest = msg.id;
    for (const old of this.got.keys()) {
      if (old <= this.latest - SIM_HISTORY) {
        this.got.delete(old);
        this.gotVehicles.delete(old);
      }
    }
    return cars;
  }

  /** A new connection: the server starts numbering again. */
  public reset(): void {
    this.latest = -1;
    this.got.clear();
    this.gotVehicles.clear();
  }
}
