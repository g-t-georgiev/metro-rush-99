import { FIRST_ORDER, type PoliceOrder } from '@metro/sim/game/policeOrders';

/*
 * Jobs for a cop that a test sets up by hand, for `Object.assign(brain, ...)`.
 * In the game only the control room gives orders.
 */

const order = (o: Partial<PoliceOrder>): { order: PoliceOrder } => ({ order: { ...FIRST_ORDER, ...o } });

export const ON_PATROL = order({});
export const CHASING = order({ job: 'chase', why: 'seen' });
export const IN_BLOCK = order({ job: 'block', why: 'block' });
export const WAITING = order({ job: 'wait', why: 'curb' });
