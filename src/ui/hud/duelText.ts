import type { DuelHud } from '../../game/onlineDuel';

/** What there is to say about a race with another player; null while it asks for an answer, which has its own note. */
export function duelLine(duel: Readonly<DuelHud>, toGoM: number): string | null {
  const { opponentName: name } = duel;
  switch (duel.phase) {
    case 'asked':
      return duel.askedByMe ? `Asked ${name} to race` : null;
    case 'count':
    case 'racing':
      return `Racing ${name}: ${Math.round(toGoM)} m to go`;
    case 'over':
      switch (duel.outcome) {
        case 'won':
          return duel.opponentLeft ? `${name} gave up. You win` : `You beat ${name}`;
        case 'lost':
          return `You lost to ${name}`;
        case 'declined':
          return `${name} does not want to race`;
        case 'unanswered':
          return `${name} did not answer`;
        case 'busy':
          return `${name} is busy`;
        case 'too-far':
          return `${name} is too far away`;
        case 'no-finish':
          return 'No street here is long enough for a race';
        default:
          return `Nobody won the race with ${name}`;
      }
  }
}
