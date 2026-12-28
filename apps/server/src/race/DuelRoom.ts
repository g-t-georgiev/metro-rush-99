import type { DuelOutcome, DuelPhase, DuelStateDTO } from '@metro/shared';
import { MoveBudget } from './moveBudget';

/** The numbers a duel goes by: `duel` of the racer tuning. */
export interface DuelRules {
  finishM: number;
  giveUpSec: number;
  resultSec: number;
  online: { inviteM: number; lagM: number; answerSec: number; againSec: number; countSec: number; jumpM: number };
}

interface Point {
  x: number;
  z: number;
}

/** Where a car is and which way it faces. */
export interface DuelCar extends Point {
  fwdX: number;
  fwdZ: number;
  /** Drawn as a ghost for the others (its menu is open, it is travelling): nobody to race. */
  ghosted: boolean;
}

/** Picks where a race between two cars ends; null when no street will do. */
export type FinishLookup = (asker: Readonly<DuelCar>, other: Readonly<DuelCar>) => Point | null;

interface Duelist {
  peerId: string;
  name: string;
  car: DuelCar | null;
  at: number;
  budget: MoveBudget;
  duel: Duel | null;
}

interface Duel {
  phase: DuelPhase;
  asker: Duelist;
  other: Duelist;
  finish: Point | null;
  /** When the phase ends by itself. */
  until: number;
  /** When each crossed the line, on the server's clock. */
  crossed: Map<Duelist, number>;
  outcome: Map<Duelist, DuelOutcome>;
  left: Duelist | null;
}

/**
 * The races between two players of a room who met on the road, refereed by the server from the car states it
 * relays. Pure logic with an injected clock, like `RaceRoom`, which stays the race of the whole room: while
 * that one runs (`closed`) there are no duels. Each player is in one duel at most and is told only of that.
 */
export class DuelRoom {
  private readonly players = new Map<string, Duelist>();
  /** When a player may ask another one again, by `asker>other`. */
  private readonly notBefore = new Map<string, number>();
  private readonly changed = new Set<string>();
  private closed = false;

  constructor(
    private readonly rules: Readonly<DuelRules>,
    private readonly finishFor: FinishLookup,
  ) {}

  public join(peerId: string, name: string): void {
    if (this.players.has(peerId)) return;
    this.players.set(peerId, { peerId, name, car: null, at: 0, budget: new MoveBudget(), duel: null });
  }

  public leave(peerId: string, now: number): void {
    const p = this.players.get(peerId);
    if (!p) return;
    this.quit(p, now);
    // A result still up for the other one goes on without them.
    p.duel = null;
    this.players.delete(peerId);
    this.changed.delete(peerId);
  }

  /** Whom `peerId` races or is about to: their car has to be seen however far off. */
  public opponentOf(peerId: string): string | null {
    const p = this.players.get(peerId);
    if (!p?.duel || p.duel.phase === 'over') return null;
    return rival(p.duel, p).peerId;
  }

  /** One player asks another. Two who ask each other have both said yes. */
  public ask(peerId: string, otherId: string, now: number): void {
    const asker = this.players.get(peerId);
    const other = this.players.get(otherId);
    if (!asker || !other || asker === other || this.closed) return;
    const theirs = other.duel;
    if (theirs && theirs.phase === 'asked' && theirs.asker === other && theirs.other === asker) {
      this.answer(peerId, true, now);
      return;
    }
    if (asker.duel && asker.duel.phase !== 'over') return;
    const key = `${peerId}>${otherId}`;
    if (now < (this.notBefore.get(key) ?? 0)) return;
    const duel: Duel = { phase: 'asked', asker, other, finish: null, until: now + this.rules.online.answerSec * 1000, crossed: new Map(), outcome: new Map(), left: null };
    this.drop(asker);
    asker.duel = duel;
    if (!asker.car || !other.car || distance(asker.car, other.car) > this.rules.online.inviteM + this.rules.online.lagM) {
      this.refuse(duel, 'too-far', now);
      return;
    }
    // Counted from the question, so that leaving and asking anew gets nobody round it.
    this.notBefore.set(key, now + (this.rules.online.answerSec + this.rules.online.againSec) * 1000);
    const busy = other.car.ghosted || (other.duel !== null && other.duel.phase !== 'over');
    if (busy) {
      this.refuse(duel, 'busy', now);
      return;
    }
    this.drop(other);
    other.duel = duel;
    this.tell(duel);
  }

  /** The answer of the one who was asked; `busy` when it is their game that says no. */
  public answer(peerId: string, yes: boolean, now: number, busy = false): void {
    const p = this.players.get(peerId);
    const duel = p?.duel;
    if (!p || !duel || duel.phase !== 'asked' || duel.other !== p) return;
    if (!yes || this.closed) {
      this.refuse(duel, busy || this.closed ? 'busy' : 'declined', now);
      return;
    }
    const finish = duel.asker.car && p.car && this.finishFor(duel.asker.car, p.car);
    if (!finish) {
      this.end(duel, now, () => 'no-finish');
      return;
    }
    // Nothing to put off after a yes: they may race again at once.
    this.notBefore.delete(`${duel.asker.peerId}>${p.peerId}`);
    duel.finish = { x: finish.x, z: finish.z };
    duel.phase = 'count';
    duel.until = now + this.rules.online.countSec * 1000;
    this.tell(duel);
  }

  /** Gives up: the race is the other one's; a question is taken back, or answered with no. */
  public giveUp(peerId: string, now: number): void {
    const p = this.players.get(peerId);
    if (p) this.quit(p, now);
  }

  public carState(peerId: string, car: Readonly<DuelCar>, now: number): void {
    const p = this.players.get(peerId);
    if (!p) return;
    const prev = p.car;
    const dt = Math.max(0, now - p.at) / 1000;
    p.car = { ...car };
    p.at = now;
    const { duel } = p;
    if (!prev || !duel?.finish || (duel.phase !== 'count' && duel.phase !== 'racing')) return;
    const before = distance(prev, duel.finish);
    const after = distance(car, duel.finish);
    if (!p.budget.spend(distance(prev, car), dt)) {
      // Set back somewhere else is their own loss; set ahead is not racing.
      if (before - after > this.rules.online.jumpM) this.quit(p, now);
      return;
    }
    if (duel.phase !== 'racing' || duel.crossed.has(p) || after > this.rules.finishM) return;
    // Between the two states, as near to when it crossed the line as they tell.
    const share = before > after ? Math.min(1, Math.max(0, (before - this.rules.finishM) / (before - after))) : 1;
    duel.crossed.set(p, now - dt * 1000 * (1 - share));
  }

  /** Moves every duel on by the clock. `closed`: the room's own race is on. */
  public tick(now: number, closed = false): void {
    this.closed = closed;
    for (const [key, at] of this.notBefore) if (now >= at) this.notBefore.delete(key);
    for (const p of [...this.players.values()]) {
      const { duel } = p;
      if (!duel) continue;
      if (closed && duel.phase !== 'over') {
        this.end(duel, now, () => (duel.phase === 'racing' || duel.phase === 'count' ? 'nobody' : 'busy'));
      } else if (duel.phase === 'asked' && now >= duel.until) {
        this.refuse(duel, 'unanswered', now);
      } else if (duel.phase === 'count' && now >= duel.until) {
        duel.phase = 'racing';
        duel.until = now + this.rules.giveUpSec * 1000;
        this.tell(duel);
      } else if (duel.phase === 'racing') {
        // Judged here and not on crossing, so that whose state came in first does not decide a close one.
        const [first, second] = [...duel.crossed].sort((a, b) => a[1] - b[1]);
        if (first) this.end(duel, now, (d) => (d === first[0] || (second && second[1] === first[1]) ? 'won' : 'lost'));
        else if (now >= duel.until) this.end(duel, now, () => 'nobody');
      } else if (duel.phase === 'over' && now >= duel.until) {
        this.drop(p);
      }
    }
  }

  public stateFor(peerId: string, now: number): DuelStateDTO | null {
    const p = this.players.get(peerId);
    const duel = p?.duel;
    if (!p || !duel) return null;
    const opponent = rival(duel, p);
    return {
      phase: duel.phase,
      askedByMe: duel.asker === p,
      opponentId: opponent.peerId,
      opponentName: opponent.name,
      finish: duel.finish,
      leftMs: duel.phase === 'asked' || duel.phase === 'count' ? Math.max(0, duel.until - now) : 0,
      outcome: duel.outcome.get(p) ?? null,
      opponentLeft: duel.left === opponent,
    };
  }

  /** Whom to send their state anew, since the last time this was asked. */
  public takeChanged(): string[] {
    const out = [...this.changed];
    this.changed.clear();
    return out;
  }

  private quit(p: Duelist, now: number): void {
    const { duel } = p;
    if (!duel || duel.phase === 'over') return;
    if (duel.phase === 'asked') {
      if (duel.other === p) this.refuse(duel, 'declined', now);
      else {
        this.drop(duel.other);
        this.drop(p);
      }
      return;
    }
    duel.left = p;
    this.end(duel, now, (d) => (d === p ? 'lost' : 'won'));
  }

  /** No race: the one who asked is told why, the other one's note just goes. */
  private refuse(duel: Duel, why: DuelOutcome, now: number): void {
    if (duel.other.duel === duel) this.drop(duel.other);
    this.end(duel, now, () => why);
  }

  private end(duel: Duel, now: number, outcomeOf: (d: Duelist) => DuelOutcome): void {
    for (const d of [duel.asker, duel.other]) duel.outcome.set(d, outcomeOf(d));
    duel.phase = 'over';
    duel.until = now + this.rules.resultSec * 1000;
    this.tell(duel);
  }

  private drop(p: Duelist): void {
    if (!p.duel) return;
    p.duel = null;
    this.changed.add(p.peerId);
  }

  private tell(duel: Duel): void {
    for (const d of [duel.asker, duel.other]) if (d.duel === duel) this.changed.add(d.peerId);
  }
}

const rival = (duel: Duel, p: Duelist): Duelist => (duel.asker === p ? duel.other : duel.asker);
const distance = (a: Readonly<Point>, b: Readonly<Point>): number => Math.hypot(a.x - b.x, a.z - b.z);
