import type { EventSmallGoal } from '@metro/sim/game/mission/smallGoals';

/** A small goal as the player reads it. */
export function smallGoalWords(goal: EventSmallGoal): string {
  switch (goal.type) {
    case 'clean':
      return `take at most ${goal.maxDamage}% damage`;
    case 'speed':
      return `reach ${goal.kmh} km/h`;
    case 'stunts':
      return `score ${goal.points} stunt points`;
    case 'smash':
      return `smash ${goal.count} things`;
    case 'no-nitro':
      return 'use no nitro';
    case 'lead':
      return `be first at ${goal.label}`;
  }
}
