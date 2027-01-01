import type { CityRoadGraph } from '@metro/sim/game/cityBake';
import { RACE_CHOICES } from '@metro/sim/game/content/raceChoices';
import { type OwnRaceFault, ownRaceStop, type Place } from '@metro/sim/game/ownRace';
import type { RaceDraft } from '../../game/services/OwnRaces';
import { CANVAS_PX, type MapView, worldToMap } from './mapView';

/* Drawing a race on the map: what a tap and a drag do to it. Pure. */

const RULES = RACE_CHOICES.own;

export const LONGEST_TITLE = 30;

export const newDraft = (): RaceDraft => ({ id: null, title: 'My race', stops: [], loop: false, laps: RULES.laps });

/** The stop nearest to a point of the map (as shares of its side) within `reachPx` on screen; -1 for none. */
export function stopAt(view: Readonly<MapView>, viewPx: number, stops: readonly Place[], at: { x: number; y: number }, reachPx: number): number {
  let best = -1;
  let bestPx = reachPx;
  stops.forEach((s, i) => {
    const p = worldToMap(view, s.x, s.z);
    const px = Math.hypot(p.x / CANVAS_PX - at.x, p.y / CANVAS_PX - at.y) * viewPx;
    if (px > bestPx) return;
    best = i;
    bestPx = px;
  });
  return best;
}

/** One more stop at the junction meant by a place, or null when there is none about or no room for more. */
export function addStop(draft: RaceDraft, graph: CityRoadGraph, at: Place): RaceDraft | null {
  const stop = ownRaceStop(graph, at);
  return stop && draft.stops.length < RULES.stops ? { ...draft, stops: [...draft.stops, stop] } : null;
}

export function moveStop(draft: RaceDraft, graph: CityRoadGraph, index: number, at: Place): RaceDraft {
  const stop = ownRaceStop(graph, at);
  const was = draft.stops[index];
  return !stop || !was || (stop.x === was.x && stop.z === was.z) ? draft : { ...draft, stops: draft.stops.map((s, i) => (i === index ? stop : s)) };
}

export function removeStop(draft: RaceDraft, index: number): RaceDraft {
  const stops = draft.stops.filter((_, i) => i !== index);
  return { ...draft, stops, loop: draft.loop && stops.length > 1 };
}

/** What a stop is called: "the start", "checkpoint 2", "the finish". */
export const stopName = ({ stops, loop }: Pick<RaceDraft, 'stops' | 'loop'>, i: number): string => (i === 0 ? 'the start' : i === stops.length - 1 && !loop ? 'the finish' : `checkpoint ${i}`);

/** Why the race cannot be driven as it is, in words. */
export function faultWords(fault: OwnRaceFault, draft: Pick<RaceDraft, 'stops' | 'loop'>): string {
  const stop = 'stop' in fault ? stopName(draft, fault.stop) : '';
  switch (fault.why) {
    case 'too-few':
      return draft.stops.length === 0 ? 'Tap a street corner for the start.' : 'Now tap where the race goes next.';
    case 'no-junction':
      return `The street corner of ${stop} is gone. Move it or remove it.`;
    case 'too-near':
      return `The way to ${stop} is too short: at least ${RULES.apartM} m from the stop before.`;
    case 'no-way':
      return `No road leads to ${stop} from the stop before it.`;
    case 'too-long':
      return `Too long: ${RULES.mostM / 1000} km at most, all laps together.`;
    case 'no-grid':
      return 'The cars have no room to line up after the start. Start on a wider, straighter street.';
  }
}
