import { z } from 'zod';
import { CAR_CLASSES, DIFFICULTY_TIERS } from '../kinds';
import { Id, NonNegative, Positive } from './common';

/**
 * The blocks every event and mission is built from: goals to reach, limits
 * that end it, and the scene and the car it is played with. A block is only
 * data, and says what it controls (`CONTROLS` in `../missionPlan`), so that two
 * that would fight over the same thing are found when the content is built.
 */

const Count = z.number().int().min(1);

/** Seconds: one number, scaled by each difficulty's `timeFactor`, or exact ones per difficulty. 0 is no limit. */
export const TimeLimit = z.union([NonNegative, z.partialRecord(z.enum(DIFFICULTY_TIERS), NonNegative)]);
export type TimeLimit = z.infer<typeof TimeLimit>;

/** Whether a course's checkpoints follow each other or may be taken as the player likes. */
export const GATE_ORDERS = ['fixed', 'any'] as const;
/** With more than this many, any order would take long to work out. */
export const MAX_OPEN_GATES = 10;

/** With more than this many in one step the cones would not all be there. */
export const MAX_SLALOM_GATES = 24;

/** A row of narrow gates between cones, in turn on the right and the left of a straight line. A gate missed costs seconds. */
export const SlalomRow = z.strictObject({
  from: Id.describe('marker where the row begins'),
  to: Id.describe('marker where it ends, straight ahead on level ground'),
  gates: z.number().int().min(2).max(MAX_SLALOM_GATES).describe('how many, evenly from one end to the other'),
  sideM: NonNegative.optional().describe('how far off the line each stands, m; left out, as in the mission rules'),
  openM: Positive.optional().describe('from cone to cone, m; left out, as in the mission rules'),
  after: Id.optional().describe('the checkpoint that has to be taken before this row counts; needed where the same line is driven again, as on the way back'),
});
export type SlalomRow = z.infer<typeof SlalomRow>;

/** A checkpoint that gives time. */
export const TimeBonus = z.strictObject({
  at: Id.describe('the checkpoint, one of this step'),
  sec: Positive.describe('seconds it adds to the time left, scaled by difficulty'),
});
export type TimeBonus = z.infer<typeof TimeBonus>;

/** What must I do now? */
export const Goal = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('gates'),
    checkpoints: z.array(Id).min(1).describe('markers, passed in order'),
    order: z.enum(GATE_ORDERS).default('fixed').describe('any: as the player likes, but the last one last'),
    laps: Count.default(1),
    loop: z.boolean().default(false).describe('a circuit: gates count one way only'),
    slalom: z.array(SlalomRow).min(1).optional().describe('rows of cones on the way, in the order they are driven'),
  }),
  z.strictObject({
    type: z.literal('smash'),
    count: Count.describe('things to smash'),
    near: z.array(Id).default([]).describe('markers that show where there are some'),
  }),
  z.strictObject({ type: z.literal('stunts'), points: Count }),
  z.strictObject({
    type: z.literal('lose-police'),
    cops: Count.max(8).optional().describe('how many are on your tail at the start'),
    clearSec: Positive.optional().describe('with nobody after you for this long you got away, s'),
  }),
  /** Keep out of the police's sight until the hiding clock is full; the difficulty says how long that is. */
  z.strictObject({ type: z.literal('stay-hidden') }),
  z.strictObject({
    type: z.literal('follow'),
    prefab: Id.describe('the car to follow'),
    start: Id.describe('marker it sets off from'),
    stops: z.array(Id).min(1).describe('markers it drives to, in order'),
    speedMs: Positive.describe('cruising speed, m/s'),
    maxDistanceM: Positive.describe('stay within this, m'),
    minDistanceM: Positive.describe('and no nearer than this, m'),
  }),
]);
export type Goal = z.infer<typeof Goal>;
export type GoalType = Goal['type'];

/** What being caught by the police leads to. */
export const ARREST_RESULTS = ['failed', 'restart-nearby'] as const;
export type ArrestResult = (typeof ARREST_RESULTS)[number];

/** What a wreck is called on the result screen. */
export const WRECK_RESULTS = ['wrecked', 'cargo', 'busted', 'lost'] as const;

/** What makes me fail? */
export const Limit = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('time'), sec: TimeLimit, bonus: z.array(TimeBonus).min(1).optional().describe('checkpoints that add to it') }),
  z.strictObject({
    type: z.literal('wreck'),
    result: z.enum(WRECK_RESULTS).default('wrecked').describe('why it failed; without this limit a wrecked car is repaired and goes on'),
  }),
  z.strictObject({
    type: z.literal('cargo'),
    fragility: Positive.optional().describe('cargo condition (of 100) lost for each point of damage to the car'),
  }),
  z.strictObject({
    type: z.literal('arrest'),
    result: z.enum(ARREST_RESULTS).default('failed').describe('restart-nearby: held for a moment, then on a street nearby in a repaired car; without this limit nobody is arrested'),
  }),
  z.strictObject({ type: z.literal('target-lost') }),
  z.strictObject({ type: z.literal('target-alarmed') }),
]);
export type Limit = z.infer<typeof Limit>;
export type LimitType = Limit['type'];

/** What the police do while the step runs. `off`: they are about, but mind nothing the player does. `hunt`: they look for the player, whatever they did. */
export const POLICE_ORDERS = ['off', 'normal', 'hunt'] as const;
/** Steps of difficulty the police are moved by; past the easiest or the hardest there is nothing more. */
export const PoliceShift = z.number().int().min(-2).max(2);

/** Who else is on the road; left out, as many as usual. */
export const TRAFFIC_ORDERS = ['usual', 'off'] as const;

/** What is the city like? */
export const Scene = z.strictObject({
  rivals: z.boolean().default(false),
  streets: z.enum(['open', 'closed']).default('open').describe('closed: the level\'s circuit barriers are up'),
  police: z.enum(POLICE_ORDERS).default('normal'),
  policeShift: PoliceShift.default(0).describe('police this many steps harder (or easier, below 0) than the player\'s difficulty'),
  freshProps: z.boolean().default(false).describe('everything breakable is put back at the start'),
  traffic: z.enum(TRAFFIC_ORDERS).optional().describe('off: nobody else drives in the streets'),
  pits: z.array(Id).min(1).optional().describe('markers of pit gates: driving through one repairs the car and fills its nitro; nobody has to'),
});
export type Scene = z.infer<typeof Scene>;

/** What do I drive? */
export const CarRule = z.strictObject({
  class: z.enum(CAR_CLASSES).optional().describe('only cars of this class, against rivals of the class'),
});
export type CarRule = z.infer<typeof CarRule>;

export const MissionStep = z.strictObject({
  id: Id,
  start: Id.describe('marker the player starts it from'),
  goals: z.array(Goal).min(1),
  need: z.enum(['all', 'any']).default('all').describe('how many of the goals'),
  limits: z.array(Limit).default([]),
  scene: Scene,
  car: CarRule,
});
export type MissionStep = z.infer<typeof MissionStep>;

/**
 * A step as it is written in a mission of several. The first starts where the
 * mission does; each later one has a start of its own, for whoever comes back to
 * it another day. The car is the mission's: nobody swaps cars half way.
 */
export const WrittenStep = z.strictObject({
  id: Id.describe('what a finished step is saved under: never change it'),
  title: z.string().min(1).max(60).describe('what to do, shown when it begins'),
  start: Id.optional().describe('marker it is started from later; not for the first step'),
  goals: z.array(Goal).min(1),
  need: z.enum(['all', 'any']).default('all').describe('how many of the goals'),
  limits: z.array(Limit).default([]),
  scene: Scene.optional(),
});
export type WrittenStep = z.infer<typeof WrittenStep>;
