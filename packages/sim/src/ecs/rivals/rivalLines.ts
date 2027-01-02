import { flatLength } from '../../engine/math';
import { runSteps, type Steps } from '../../engine/steps';
import type { CitySim } from '../../game/citySim';
import { drivingRules } from '../../game/content/drivingRules';
import { RACER_TUNING } from '../../game/content/racerTuning';
import { closesStreets } from '../../game/mission/blocks';
import { runKey } from '../../game/mission/stages';
import type { MissionDefinition } from '../../game/missions';
import { raceCourse, type RaceCourse } from '../../game/raceGates';
import { legsDriven, raceLine } from '../../sim/raceLine';
import { missionWay, type TrackRibbon, type TrackRibbonOptions, trackRibbonSteps } from '../../sim/racingLine';
import { RoadCorridor } from '../../sim/roadCorridor';

/** The race line's points are this far apart, m. */
export const LINE_STEP_M = 5;
/** A loop at a gate begins at most this far before it, m. */
const LOOP_BACK_M = 120;
const { line: LINE } = RACER_TUNING;

/** The line rivals drive in a race. */
export interface RivalLine {
  ribbon: TrackRibbon;
  /** On an open race, the line's sample at each gate; empty on a circuit. */
  gateSamples: number[];
  /** The first sample a car can be at once through each gate: the same, or where the loop round it begins. */
  passedSamples: number[];
}

function surfaceFrictionFromCity(city: CitySim, x: number, z: number): number {
  if (!city.getSurfaceAt) return 1.0;
  const surf = city.getSurfaceAt(x, z);
  if (surf === 'sidewalk') return 0.92;
  if (surf === 'grass') return 0.62;
  if (surf === 'water') return 0.35;
  return 1.0;
}

/** The line's sample nearest each gate, counted on over the laps, looking on from the gate before, as the line may come by a place twice. */
function samplesAtGates(ribbon: TrackRibbon, course: RaceCourse): number[] {
  const { samples } = ribbon;
  let from = 0;
  return legsDriven(course).map((_, i) => {
    const g = course.gates[i % course.gates.length];
    let best = -1;
    let bestDist = Infinity;
    for (let k = from; k < samples.length; k++) {
      const d = flatLength(samples[k].cx - g.x, samples[k].cz - g.z);
      if (d < bestDist && d < g.radius + g.reachM + 10) {
        best = k;
        bestDist = d;
      } else if (best >= 0 && d > bestDist + 20) break;
    }
    if (best >= 0) from = best;
    return from;
  });
}

function* rivalLineSteps(city: CitySim, mission: MissionDefinition): Steps<RivalLine> {
  const closed = mission.kind === 'circuit';
  const corridor = new RoadCorridor(city, drivingRules('rival').besideM);
  const options: TrackRibbonOptions = {
    closed,
    roadGraph: city.roadGraph,
    spatialGrid: city.spatialGrid,
    stepM: LINE_STEP_M,
    swingM: LINE.swingM,
    getSurfaceGrip: (x, z) => surfaceFrictionFromCity(city, x, z),
    roomAt: (x, z, tx, tz, halfStepM) => corridor.roomAt(x, z, tx, tz, halfStepM),
  };
  if (closed) return { ribbon: yield* trackRibbonSteps(missionWay(city.roadGraph, mission.spawn, mission.checkpoints, true), options), gateSamples: [], passedSamples: [] };
  const course = raceCourse(mission, city.roadGraph);
  yield { part: 'races', done: 0 };
  // An open race's line starts at the grid, like the course: one that began at the first junction could be too far off to follow.
  const line = raceLine(city, course);
  yield { part: 'races', done: 0 };
  const ribbon = yield* trackRibbonSteps(line.points, { ...options, halfWidthAt: line.halfWidthAt });
  const { samples } = ribbon;
  const gateSamples = samplesAtGates(ribbon, course);
  const passedSamples = gateSamples.map((at, gate) => {
    const start = line.loopStarts.get(gate);
    if (!start) return at;
    const off = (i: number) => flatLength(samples[i].cx - start.x, samples[i].cz - start.z);
    let best = at;
    for (let i = at; i >= 0 && at - i < LOOP_BACK_M / LINE_STEP_M; i--) if (off(i) < off(best)) best = i;
    return best;
  });
  return { ribbon, gateSamples, passedSamples };
}

/** The lines of a city's races: that of the race being driven, and those worked out ahead so that no race has to at its start. */
export class RivalLines {
  private readonly ahead = new Map<string, RivalLine>();
  private aheadOf: CitySim | null = null;
  private now: { city: CitySim; key: string; line: RivalLine | null } | null = null;

  public of(city: CitySim, mission: MissionDefinition): RivalLine | null {
    const key = this.keyOf(mission, Boolean(city.circuitActive));
    if (this.now?.city === city && this.now.key === key) return this.now.line;
    const noRoads = !city.roadGraph || city.roadGraph.nodes.length === 0 || mission.checkpoints.length === 0;
    const known = this.aheadOf === city ? this.ahead.get(key) : undefined;
    const line = noRoads ? null : (known ?? runSteps(rivalLineSteps(city, mission)));
    this.now = { city, key, line };
    return line;
  }

  /** Works out the lines of these races, each as at its own start: with the streets a circuit closes closed. */
  public *prepare(city: CitySim, missions: readonly MissionDefinition[]): Steps<void> {
    this.ahead.clear();
    this.aheadOf = city;
    // The line there depends on how the drawbridge stands when the race begins.
    if (city.drawbridge) return;
    const races = missions.flatMap((m) => m.stages ?? [m]).filter((m) => m.hasRivals && m.checkpoints.length > 0);
    const before = city.circuitActive;
    for (const [i, m] of races.entries()) {
      yield { part: 'races', done: i / races.length };
      const closed = closesStreets(m);
      city.setCircuitMode(closed);
      const steps = rivalLineSteps(city, m);
      for (;;) {
        const next = steps.next();
        if (next.done) {
          this.ahead.set(this.keyOf(m, closed), next.value);
          break;
        }
        yield { part: 'races', done: (i + next.value.done) / races.length };
      }
      city.setCircuitMode(before);
    }
  }

  private keyOf(mission: MissionDefinition, closed: boolean): string {
    return `${runKey(mission)}${closed ? ' closed' : ''}`;
  }
}
