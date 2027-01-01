import { CONTROL_NAMES, CONTROLS, type Goal, type Limit, type MissionStep } from '@metro/content';
import { MISSION_RULES } from '@metro/sim/game/content/missionRules';

/** A block of a mission in plain words, for the editor. */
export interface BlockWords {
  type: string;
  text: string;
  /** What no other block of the step may do as well; empty when it only watches. */
  controls: string[];
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function goalText(goal: Goal): string {
  switch (goal.type) {
    case 'gates':
      return `Drive through ${count(goal.checkpoints.length, 'checkpoint')} ${goal.order === 'any' ? 'in any order, the last one last' : 'in order'}${goal.laps > 1 ? `, ${goal.laps} laps` : ''}${goal.slalom ? `, with ${count(goal.slalom.reduce((n, row) => n + row.gates, 0), 'slalom gate')} (${MISSION_RULES.slalom.missedSec} s for each one missed)` : ''}`;
    case 'smash':
      return `Smash ${count(goal.count, 'thing')}`;
    case 'stunts':
      return `Score ${goal.points} stunt points`;
    case 'lose-police':
      return `Lose ${count(goal.cops ?? MISSION_RULES.escape.cops, 'police car')} and stay clear for ${goal.clearSec ?? MISSION_RULES.escape.clearSec} s`;
    case 'stay-hidden':
      return 'Stay out of sight of the police (how long is up to the difficulty)';
    case 'follow':
      return `Follow a ${goal.prefab} past ${count(goal.stops.length, 'stop')}, ${goal.minDistanceM} to ${goal.maxDistanceM} m behind it`;
  }
}

function limitText(limit: Limit): string {
  switch (limit.type) {
    case 'time':
      return `${typeof limit.sec === 'number' ? `${limit.sec} s, scaled by difficulty` : Object.entries(limit.sec).map(([tier, sec]) => `${tier} ${sec} s`).join(', ')}${limit.bonus ? `; ${count(limit.bonus.length, 'checkpoint')} ${limit.bonus.length === 1 ? 'adds' : 'add'} ${limit.bonus.reduce((sum, b) => sum + b.sec, 0)} s in all` : ''}`;
    case 'wreck':
      return `A wreck ends it (${limit.result})`;
    case 'cargo':
      return `The cargo loses ${limit.fragility ?? MISSION_RULES.delivery.fragility}% per point of damage`;
    case 'arrest':
      return limit.result === 'failed' ? 'An arrest ends it' : 'After an arrest the car is put on a street nearby';
    case 'target-lost':
      return 'Falling too far behind ends it';
    case 'target-alarmed':
      return 'Getting too close ends it';
  }
}

const words = <B extends Goal | Limit>(blocks: readonly B[], text: (block: B) => string): BlockWords[] =>
  blocks.map((block) => ({ type: block.type, text: text(block), controls: CONTROLS[block.type].map((c) => CONTROL_NAMES[c]) }));

/** What a step is made of; the scene only where it differs from a usual drive. */
export function stepWords({ goals, need, limits, scene, car }: MissionStep): { goals: BlockWords[]; anyGoal: boolean; limits: BlockWords[]; scene: string[] } {
  const out: string[] = [];
  if (scene.rivals) out.push('rivals race along');
  if (scene.streets === 'closed') out.push('streets closed for a circuit');
  if (scene.police === 'off') out.push('police mind nothing');
  if (scene.police === 'hunt') out.push('police hunt the player');
  if (scene.policeShift !== 0) out.push(`police ${count(Math.abs(scene.policeShift), 'level')} ${scene.policeShift > 0 ? 'harder' : 'easier'}`);
  if (scene.freshProps) out.push('everything breakable put back');
  if (scene.traffic === 'off') out.push('no other traffic');
  if (scene.pits) out.push(count(scene.pits.length, 'pit gate'));
  if (car.class) out.push(`${car.class} cars only`);
  return { goals: words(goals, goalText), anyGoal: need === 'any' && goals.length > 1, limits: words(limits, limitText), scene: out };
}
