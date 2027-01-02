import type { PoliceRadio, RadioLine } from '@metro/content';
import type { PoliceRadioEvent, RadioPlace } from '@metro/sim/ecs/events';
import { placeWords, type StreetNames, streetWords } from '@metro/sim/game/streetNames';

/** Distances are said to the nearest this many meters. */
const ROUND_M = 50;
/** Slower than this, m/s, a car goes nowhere. */
const MOVES_MS = 2;

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'] as const;

/** Which way (dx, dz) points, with north where the maps have it (-z). */
export function compassOf(dx: number, dz: number): (typeof COMPASS)[number] {
  return COMPASS[(Math.round(Math.atan2(dx, -dz) / (Math.PI / 4)) + 8) % 8];
}

export interface RadioWords {
  who: string;
  text: string;
}

/** What the blanks of a line can be filled with, looked up once for all its wordings. */
interface Blanks {
  places?: string[];
  ways?: string[];
}

/** The place a call tells of, for the mark on the small map: where a car comes from, a roadblock stands or somebody was seen; null for none. */
export function placeNamed({ kind, part, unit, place }: Pick<PoliceRadioEvent, 'kind' | 'part' | 'unit' | 'place'>): { x: number; z: number } | null {
  if (part === 'answer') return null;
  const at = kind === 'sent' || kind === 'special' ? unit : kind === 'block' || kind === 'block-known' || kind === 'cut-off' || kind === 'tip' || kind === 'air-lost' ? place : null;
  return at && { x: at.x, z: at.z };
}

/** Puts what happens over the police radio into words: who speaks, where by street and which way by the compass, always from what is so right then. */
export class PoliceRadioTalk {
  /** The last wording of each line, not to say it twice in a row. */
  private readonly lastSaid = new Map<string, string>();

  constructor(
    private readonly streets: StreetNames,
    private readonly radio: PoliceRadio,
    /** What a special car's vehicle is called. */
    private readonly vehicleName: (id: string) => string,
    private readonly random: () => number = Math.random,
  ) {}

  /** One line; `from` is where the player's car is, for places that no street names. */
  public say(e: PoliceRadioEvent, from: { x: number; z: number }): RadioWords | null {
    const line = this.radio.lines[e.kind]?.[e.part];
    // A car that is not there says nothing.
    if (!line || (line.by === 'unit' && !e.unit)) return null;
    const { names, maxChars } = this.radio;
    const unit = e.unit ? this.callSign(e.unit) : '';
    const who = line.by === 'unit' ? unit : names[line.by];
    const blanks: Blanks = {};
    const text = this.pick(`${e.kind} ${e.part}`, this.wordings(line, e), (wording) => this.fill(wording, e, blanks, unit, from, maxChars - who.length - 2));
    return text === null ? null : { who, text };
  }

  private callSign({ no, special }: { no: number; special: string }): string {
    return `${special ? this.vehicleName(special) : this.radio.names.car} ${no}`;
  }

  /** In the order they are tried: what tells the most first. */
  private wordings(line: RadioLine, { unit, place }: PoliceRadioEvent): readonly (readonly string[])[] {
    const near = unit && place && Math.hypot(unit.x - place.x, unit.z - place.z) <= this.radio.closeM;
    return [near ? (line.close ?? []) : [], line.say, line.plain ?? []];
  }

  private pick(key: string, lists: readonly (readonly string[])[], fill: (wording: string) => string | null): string | null {
    for (const list of lists) {
      const fits = list.flatMap((wording) => {
        const text = fill(wording);
        return text === null ? [] : [{ wording, text }];
      });
      if (fits.length === 0) continue;
      const fresh = fits.filter((f) => f.wording !== this.lastSaid.get(key));
      const from = fresh.length > 0 ? fresh : fits;
      const { wording, text } = from[Math.floor(this.random() * from.length)];
      this.lastSaid.set(key, wording);
      return text;
    }
    return null;
  }

  /** The wording with its blanks filled, the place as exactly as there is room for; null if one of them can't be, or it gets too long. */
  private fill(wording: string, { unit, place, suspect }: PoliceRadioEvent, blanks: Blanks, sign: string, from: { x: number; z: number }, room: number): string | null {
    const places = wording.includes('{place}') ? (blanks.places ??= place ? this.placesFor(place, from) : []) : [''];
    const ways = wording.includes('{way}') ? (blanks.ways ??= this.waysFor(unit)) : [''];
    const heading = wording.includes('{heading}') ? headingOf(suspect) : '';
    if (heading === null || (wording.includes('{unit}') && !sign)) return null;
    for (const at of places) {
      for (const way of ways) {
        const text = wording.replace('{unit}', sign).replace('{place}', at).replace('{way}', way).replace('{heading}', heading);
        if (text.length <= room) return text;
      }
    }
    return null;
  }

  /** "on Spring near 5th", "on Spring", or where no street has a name "300 m north". */
  private placesFor({ x, y, z }: RadioPlace, from: { x: number; z: number }): string[] {
    const place = this.streets.placeAt(x, y, z, this.radio.crossingM);
    if (place) return place.kind === 'on' && place.near ? [placeWords(place, true), placeWords({ ...place, near: null }, true)] : [placeWords(place, true)];
    const meters = Math.round(Math.hypot(x - from.x, z - from.z) / ROUND_M) * ROUND_M;
    return meters > 0 ? [`${meters} m ${compassOf(x - from.x, z - from.z)}`] : [];
  }

  /** "heading east on 7th", or only "heading east". */
  private waysFor(unit: PoliceRadioEvent['unit']): string[] {
    const heading = headingOf(unit);
    if (!unit || !heading) return [];
    const at = this.streets.placeAt(unit.x, unit.y, unit.z, 0);
    return at?.kind === 'on' ? [`${heading} on ${streetWords(at.street, true)}`, heading] : [heading];
  }
}

function headingOf(car: { vx: number; vz: number } | null): string | null {
  return car && Math.hypot(car.vx, car.vz) >= MOVES_MS ? `heading ${compassOf(car.vx, car.vz)}` : null;
}
