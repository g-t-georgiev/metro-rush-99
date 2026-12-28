/**
 * A race between two players who met on the road. One asks, the other answers; on a yes both get the same
 * finish and a short count while they drive on, and the first there wins. The server asks, counts and judges.
 *
 * asked ──yes──▶ count ──GO──▶ racing ──first at the finish──▶ over
 */
export type DuelPhase = 'asked' | 'count' | 'racing' | 'over';

/**
 * How it ended for the one told. Before a race: `declined`, `unanswered`, `busy` (in an event or another race),
 * `too-far` or `no-finish` (no street far enough off). After one: `won`, `lost`, or `nobody` (neither got there in time).
 */
export type DuelOutcome = 'declined' | 'unanswered' | 'busy' | 'too-far' | 'no-finish' | 'won' | 'lost' | 'nobody';

/** A duel as one of its two players is told of it. */
export interface DuelStateDTO {
  phase: DuelPhase;
  /** This player asked; the other one has to answer. */
  askedByMe: boolean;
  opponentId: string;
  opponentName: string;
  finish: { x: number; z: number } | null;
  /** Milliseconds left to answer or to GO when the server sent this; 0 in the other phases. */
  leftMs: number;
  outcome: DuelOutcome | null;
  /** Over because the other player left, or gave up. */
  opponentLeft: boolean;
}
