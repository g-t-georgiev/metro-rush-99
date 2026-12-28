import type { DuelStateDTO, ECSWorld, EntityId } from '@metro/shared';
import { TransformComponent } from '@metro/sim/ecs/components';
import { findVehicleSpec } from '@metro/sim/game/vehicles';
import { RemoteVehicleComponent } from '../ecs/presentationComponents';

/** Another player near enough to be asked for a race. */
export interface PlayerNearby {
  peerId: string;
  name: string;
  vehicleName: string;
  distanceM: number;
}

/** The race with another player, as the HUD shows it. */
export interface DuelHud extends Omit<DuelStateDTO, 'leftMs'> {
  /** Whole seconds left to answer or to GO. */
  leftSec: number;
}

export interface OnlineDuelHooks {
  ask(peerId: string): void;
  answer(yes: boolean, busy?: boolean): void;
  leave(): void;
  /** Somebody asks this player. */
  onAsked(duel: Readonly<DuelStateDTO>): void;
  /** Both said yes: the count begins. */
  onStart(duel: Readonly<DuelStateDTO>): void;
  /** A race that began is over. */
  onEnd(duel: Readonly<DuelStateDTO>): void;
}

/**
 * Follows the server's race between this player and one they met on the road. The server decides everything; this
 * reacts to what it sends, and says no by itself, or gives up, when the player is taken up with something else.
 */
export class OnlineDuelSync {
  private state: DuelStateDTO | null = null;
  private receivedAt = 0;
  /** Has said no, or given up, by itself in this phase. */
  private backedOut = false;
  /** Who said no, or nothing, and until when there is no use in asking them again (the server would refuse). */
  private readonly notBefore = new Map<string, number>();

  constructor(
    private readonly hooks: OnlineDuelHooks,
    private readonly againSec: number,
  ) {}

  /** Racing, or in the count before it. */
  public get racing(): boolean {
    return this.state?.phase === 'count' || this.state?.phase === 'racing';
  }

  public get opponentId(): string | null {
    return this.racing ? this.state!.opponentId : null;
  }

  public get finish(): { x: number; z: number } | null {
    return this.racing ? this.state!.finish : null;
  }

  /** The player is asked and has not answered. */
  public get asked(): boolean {
    return this.state?.phase === 'asked' && !this.state.askedByMe;
  }

  public canAsk(peerId: string, now: number): boolean {
    return (this.state === null || this.state.phase === 'over') && now >= (this.notBefore.get(peerId) ?? 0);
  }

  /** What the server last said, `at` that time; `free` when nothing else keeps the player from racing. Call it every step. */
  public update(state: DuelStateDTO | null, at: number, free: boolean, now: number): void {
    const before = this.state;
    if (state !== before) {
      this.state = state;
      this.receivedAt = at;
      const phase = state?.phase;
      const isNew = !before || before.opponentId !== state?.opponentId || before.phase !== phase;
      if (state && isNew) {
        this.backedOut = false;
        if (phase === 'asked') {
          if (!state.askedByMe && free) this.hooks.onAsked(state);
        } else if (phase === 'count') {
          this.hooks.onStart(state);
        } else if (phase === 'over') {
          if (state.finish) this.hooks.onEnd(state);
          else if (state.askedByMe && saidNo(state.outcome)) this.notBefore.set(state.opponentId, now + this.againSec * 1000);
        }
      }
    }
    if (free || this.backedOut || !(this.racing || this.state?.phase === 'asked')) return;
    this.backedOut = true;
    if (this.asked) this.hooks.answer(false, true);
    else this.hooks.leave();
  }

  public ask(peerId: string, now: number): boolean {
    if (!this.canAsk(peerId, now)) return false;
    this.hooks.ask(peerId);
    return true;
  }

  public answer(yes: boolean): void {
    if (this.asked) this.hooks.answer(yes);
  }

  public hud(now: number): DuelHud | null {
    if (!this.state) return null;
    const { leftMs, ...rest } = this.state;
    return { ...rest, leftSec: Math.max(0, Math.ceil((leftMs - (now - this.receivedAt)) / 1000)) };
  }
}

/** Whether it was the other player, not the place, that kept a race from being. */
const saidNo = (outcome: DuelStateDTO['outcome']): boolean => outcome === 'declined' || outcome === 'unanswered' || outcome === 'busy';

/** The car of another player, if it is in the world. */
export function remoteCarOf(world: ECSWorld, peerId: string): EntityId | null {
  return world.query(RemoteVehicleComponent).find((id) => world.requireComponent(id, RemoteVehicleComponent).peerId === peerId) ?? null;
}

/** The nearest player's car within `withinM` that can be raced; ghosts cannot. */
export function playerNearby(world: ECSWorld, from: { x: number; y: number; z: number }, withinM: number, canAsk: (peerId: string) => boolean): PlayerNearby | null {
  let best: PlayerNearby | null = null;
  let bestM = withinM;
  for (const id of world.query(RemoteVehicleComponent, TransformComponent)) {
    const car = world.requireComponent(id, RemoteVehicleComponent);
    if (car.ghost || car.remoteGhosted || car.outOfBubble || !canAsk(car.peerId)) continue;
    const { x, y, z } = world.requireComponent(id, TransformComponent).position;
    const d = Math.hypot(x - from.x, z - from.z);
    if (d >= bestM || Math.abs(y - from.y) > 4) continue;
    bestM = d;
    best = { peerId: car.peerId, name: car.name, vehicleName: findVehicleSpec(car.vehicleId ?? '')?.name ?? 'car', distanceM: Math.round(d) };
  }
  return best;
}
