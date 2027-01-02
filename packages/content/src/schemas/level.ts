import { z } from 'zod';
import {
  CAR_CLASSES,
  ContentFormat,
  GROUND_SURFACES,
  MISSION_KINDS,
  SURFACE_MATERIAL_IDS,
  ZONE_KINDS,
} from '../kinds';
import { missionMarkers, missionSteps, smallGoalFaults, stepClashes, stepListFaults } from '../missionPlan';
import { Finite, header, Id, NonNegative, Positive, Vec3 } from './common';
import { ARREST_RESULTS, GATE_ORDERS, POLICE_ORDERS, PoliceShift, SlalomRow, TimeBonus, TimeLimit, TRAFFIC_ORDERS, WrittenStep } from './missionBlocks';
import { MAX_SMALL_GOALS, SmallGoal } from './smallGoals';
import { STRUCTURE_KINDS } from './structure';

/** A structure prefab placed in the level. */
const StructurePlacement = z.strictObject({
  kind: z.enum(STRUCTURE_KINDS),
  prefab: Id,
  id: Id.optional(),
  at: Vec3,
  yawRad: Finite.default(0),
  /** Overrides the prefab's footprint and height: `[width, height, depth]`. */
  size: z.tuple([Positive, Positive, Positive]).optional(),
  /** Places `count` copies, each `step` metres on from the last (a row of poles, a stack of crates). */
  repeat: z.strictObject({ count: Positive.int(), step: Vec3 }).optional(),
  /** Only present while a mission of this kind runs (circuit barriers). */
  onlyIn: z.enum(MISSION_KINDS).optional(),
});

/** Axis-aligned rectangle on the ground: `[minX, minZ, maxX, maxZ]`. */
const Rect = z
  .tuple([Finite, Finite, Finite, Finite])
  .refine(([x0, z0, x1, z1]) => x0 < x1 && z0 < z1, 'rect must be [minX, minZ, maxX, maxZ]');

/** A sidewalk, plaza or lawn. Grass is cut around the roads that cross it, so they stay drivable. */
const GroundPlacement = z.strictObject({
  kind: z.literal('ground'),
  id: Id.optional(),
  surface: z.enum(GROUND_SURFACES),
  rect: Rect,
});

/** A point `[x, z]` of an outline or a centre line. */
const Point2 = z.tuple([Finite, Finite]);

/** How wide a shortcut is where its file does not say, m. */
export const SHORTCUT_WIDTH_M = 7;

/** Ground of any shape (a park, a plaza, a paved lot): an outline of `[x, z]` points. */
const GroundArea = z.strictObject({
  kind: z.literal('ground'),
  id: Id.optional(),
  surface: z.enum(GROUND_SURFACES),
  points: z.array(Point2).min(3),
});

/**
 * Water of any shape: a sea, a bay or a lake as an outline (`points`), or a
 * winding river as a centre line and a width (`line`, `widthM`). Roads cross
 * it on bridges wherever they run over it.
 */
const WaterArea = z.strictObject({
  kind: z.literal('water'),
  id: Id.optional(),
  points: z.array(Point2).min(3),
});
const WaterChannel = z.strictObject({
  kind: z.literal('water'),
  id: Id.optional(),
  line: z.array(Point2).min(2),
  widthM: Positive,
});

/** A north-south river channel centred on `x`; it runs the full height of the map. */
const RiverPlacement = z.strictObject({
  kind: z.literal('river'),
  id: Id.optional(),
  x: Finite,
  widthM: Positive,
});

/** A fixed deck carrying an east-west street over the river. */
const BridgePlacement = z.strictObject({
  kind: z.literal('bridge'),
  id: Id.optional(),
  /** Deck centre `[x, z]`. */
  at: z.tuple([Finite, Finite]),
  lengthM: Positive.describe('along x'),
  widthM: Positive.describe('along z'),
});

/** A bascule bridge: two leaves hinged on the banks that rise on the drawbridge cycle. */
const DrawbridgePlacement = z.strictObject({
  kind: z.literal('drawbridge'),
  id: Id.optional(),
  /** Centre of the span `[x, z]`. */
  at: z.tuple([Finite, Finite]),
  leafLengthM: Positive,
  widthM: Positive.describe('along z'),
});

/** An elevated rail loop around `rect`, held up by pillars, with a train running on it. */
const TransitPlacement = z.strictObject({
  kind: z.literal('transit'),
  id: Id.optional(),
  rect: Rect,
  heightM: Positive,
  /** Pillars besides the four corners: `[x, z]` on the loop. */
  pillars: z.array(z.tuple([Finite, Finite])).default([]),
  train: z.strictObject({ cars: Positive.int(), speedMs: Positive, carSpacingM: Positive }),
});

/** A named point that missions, spawns and cameras refer to by id. */
const MarkerPlacement = z.strictObject({
  kind: z.literal('marker'),
  id: Id,
  at: Vec3,
  yawRad: Finite.default(0),
  radius: Positive.optional().describe('trigger radius in metres, for checkpoints'),
  /** Checkpoints: how the race gate here works, where the road does not already say it right. */
  gate: z
    .strictObject({
      yawRad: Finite.optional().describe('the way through; from the road when left out'),
      widthM: Positive.optional().describe("full width across; the road's when left out"),
      anyWay: z.boolean().optional().describe('counts whichever way it is passed; only circuits mind when left out'),
    })
    .optional(),
  label: z.string().max(60).optional(),
});

const ZonePlacement = z.strictObject({
  kind: z.literal('zone'),
  id: Id,
  zone: z.enum(ZONE_KINDS),
  rect: Rect,
});

export const LevelEntity = z.union([
  StructurePlacement,
  MarkerPlacement,
  ZonePlacement,
  GroundPlacement,
  GroundArea,
  RiverPlacement,
  WaterArea,
  WaterChannel,
  BridgePlacement,
  DrawbridgePlacement,
  TransitPlacement,
]);

const Weighted = z.strictObject({ prefab: Id, weight: Positive.default(1) });

/** Missions whose goal is to drive through checkpoints. */
const GATE_KINDS: ReadonlySet<string> = new Set(['blitz', 'checkpoint', 'circuit', 'delivery']);

const Mission = z.strictObject({
  id: Id,
  title: z.string().min(1).max(60),
  subtitle: z.string().max(160).optional(),
  kind: z.enum(MISSION_KINDS),
  /** Marker id where the player starts. */
  start: Id,
  /** Marker ids in order. */
  checkpoints: z.array(Id).default([]),
  /** `any`: the checkpoints may be taken as the player likes, but the last one last. Left out, in order. */
  order: z.enum(GATE_ORDERS).optional(),
  /** Seconds; 0 = unlimited. One number is the base, scaled by each difficulty's `timeFactor`; per-level values are used as given. */
  timeLimitSec: TimeLimit.default(0),
  laps: Positive.int().optional(),
  rivals: z.boolean().optional(),
  /** A class race: only cars of this class may enter, and the rivals of this class race. */
  carClass: z.enum(CAR_CLASSES).optional(),
  targetSmashCount: Positive.int().optional(),
  /** Delivery: cargo condition (of 100) lost per point of damage the car takes. */
  fragility: Positive.optional(),
  /** Escape: police cars on your tail at the start. */
  copCount: Positive.int().max(8).optional(),
  /** Escape: seconds with no cop chasing that count as getting away. */
  escapeSec: Positive.optional(),
  /** What the police do meanwhile; left out, they keep off closed streets and are as usual elsewhere. */
  police: z.enum(POLICE_ORDERS).optional(),
  /** Police this many steps harder (or easier, below 0) than the player's difficulty. */
  policeShift: PoliceShift.optional(),
  /** What being caught by the police leads to; left out, an escape is failed and nothing else has arrests. */
  arrest: z.enum(['off', ...ARREST_RESULTS]).optional(),
  /** Races: rows of narrow gates between cones, on the way to the checkpoints. */
  slalom: z.array(SlalomRow).min(1).optional(),
  /** Checkpoints that add seconds to the time limit. */
  timeBonus: z.array(TimeBonus).min(1).optional(),
  /** Markers of gates that repair the car and fill its nitro; nobody has to drive through them. */
  pits: z.array(Id).min(1).optional(),
  /** `off`: nobody else drives in the streets meanwhile. */
  traffic: z.enum(TRAFFIC_ORDERS).optional(),
  /** More to try on the way; the event is won without them. */
  smallGoals: z.array(SmallGoal).min(1).max(MAX_SMALL_GOALS).optional(),
  /** Stunt: points to reach. */
  targetScore: Positive.int().optional(),
  /** Tail: the car to follow; it drives the mission's checkpoints in order from its own start marker. */
  tail: z
    .strictObject({
      prefab: Id,
      /** Marker it sets off from, ahead of the player. */
      start: Id,
      speedMs: Positive.default(15).describe('cruising speed, m/s'),
      /** Further than this for too long and it is lost. */
      maxDistanceM: Positive.default(90),
      /** Closer than this for too long and the driver spots you. */
      minDistanceM: Positive.default(14),
    })
    .optional(),
  /** Kind `steps`: what to do, in order. Each finished step is saved. */
  steps: z.array(WrittenStep).min(2).optional(),
});

/** The lights of one crossing as a level wants them: which roads get green together, in this order. The rest is worked out and checked. */
export const SignalOverride = z.strictObject({
  /** In or near the crossing's middle. */
  at: z.strictObject({ x: z.number(), z: z.number() }),
  /** One entry per turn; the same roads once more get green again. */
  phases: z
    .array(
      z.strictObject({
        /** One place on each road that comes in, some way before the crossing. Roads named nowhere go with a phase they do not cross, or get one of their own. */
        roads: z.array(z.strictObject({ x: z.number(), z: z.number() })).min(1).max(8),
        /** At least this long; left out: an equal share of what is left of the cycle. */
        greenSec: z.number().min(4).max(60).optional(),
      }),
    )
    .min(1)
    .max(12),
  /** Everything starts this much later than the wave along the street has it, s. */
  startSec: z.number().min(0).max(104).optional(),
});
export type SignalOverride = z.infer<typeof SignalOverride>;

export const Level = z.strictObject({
  ...header(ContentFormat.Level),
  name: z.string().min(1).max(60),
  theme: Id,
  seed: z.number().int().default(1),
  /** Credit for where the map came from, shown in the game (e.g. "Map data © OpenStreetMap contributors"). */
  attribution: z.string().min(1).max(200).optional(),
  /** Left out of the game's level select (still bundled, still opens in the editor): kept for tests and reference. */
  hidden: z.boolean().optional(),
  /**
   * Bump when the layout changes enough that old best times no longer compare
   * (new streets, moved checkpoints): time trials then keep fresh records.
   */
  revision: z.number().int().min(1).optional(),
  bounds: z.strictObject({ halfExtent: Positive }),
  /** Traffic lights that do not follow the plan worked out for them. */
  signals: z.array(SignalOverride).max(200).optional(),
  /** False: no second traffic light across the crossings, only the near ones. Left out: they are there. */
  farLights: z.boolean().optional().describe('false: no second traffic light across the crossings (small cities, where its posts are in the way of a chase); left out, they are there'),
  roads: z.strictObject({
    /** Straight north-south avenues and east-west streets, each running the width of the map. */
    grid: z
      .strictObject({
        avenuesX: z.array(Finite).min(2),
        streetsZ: z.array(Finite).min(2),
      })
      .optional(),
    /**
     * Roads at any angle: polylines of [x, z] points. A junction is made
     * wherever one crosses or ends on another road (within 4 m).
     */
    paths: z
      .array(
        z.strictObject({
          id: Id.optional(),
          name: z.string().trim().min(1).max(60).optional().describe('the street, as on its signs, e.g. "South Spring Street"; streets only, never a business or a brand'),
          /** `[x, z]` on the ground, or `[x, z, y]` raised to a deck `y` metres up (heights blend between points). */
          points: z.array(z.union([z.tuple([Finite, Finite]), z.tuple([Finite, Finite, NonNegative])])).min(2),
          widthM: Positive.default(20).describe('full width of the road, metres'),
          /** Rounds each bend into an arc of this radius (0 keeps sharp corners). */
          curveRadiusM: NonNegative.default(0),
          /**
           * `street`: an arterial with lights where three or more meet. `local`: a side
           * street, no lights of its own. `freeway`: merges and ramps without lights.
           */
          kind: z.enum(['street', 'local', 'freeway']).default('street'),
          /** Traffic drives only from the first point to the last. Players may go either way. */
          oneWay: z.boolean().optional(),
          /** Cross-section banking angle in degrees (positive tilts inward/right). */
          bankDeg: Finite.optional(),
          /** Crown camber angle in degrees along road centerline. */
          camberDeg: Finite.optional(),
          /** Surface material tag for this road spline (defaults to `dry_asphalt`). */
          surfaceId: z.enum(SURFACE_MATERIAL_IDS).optional(),
          /** Procedural kerbs / rumble strips along spline edges (`none`, `inner`, `both`). */
          kerbs: z.enum(['none', 'inner', 'both']).optional(),
          /** Continuous procedural guardrails (`none`, `outer`, `both`). */
          guardrails: z.enum(['none', 'outer', 'both']).optional(),
          /** Extrude terrain blending skirts from road edges down to terrain heightfield. */
          terrainSkirt: z.boolean().optional(),
          /** Optional spline-scattered roadside prop prefab id & spacing in metres. */
          scatter: z.strictObject({ prefab: Id, spacingM: Positive }).optional(),
        }),
      )
      .default([]),
    /**
     * Ways across open ground from one road to another, for racers, race rivals and police on a chase only:
     * not drawn in the game, and never used by traffic. Both ends are on roads at ground level.
     */
    shortcuts: z
      .array(
        z.strictObject({
          id: Id.optional(),
          points: z
            .array(z.strictObject({ x: Finite, z: Finite, y: NonNegative.default(0).describe('height, metres'), widthM: Positive.default(SHORTCUT_WIDTH_M).describe('how much room there is, metres: a racing line swings out no further') }))
            .min(2)
            .describe('control points: a smooth curve (`sampleSpline`) runs through all of them'),
        }),
      )
      .max(200)
      .optional(),
    laneWidthM: Positive.optional(),
    speedLimitKmh: Positive.optional(),
  }),
  /** Painted surface friction/grip zones for track & off-road authoring (PDF 01). */
  surfaceZones: z
    .array(
      z.strictObject({
        id: Id.optional(),
        surfaceId: z.enum(SURFACE_MATERIAL_IDS),
        frictionMul: Positive.optional(),
        rollingResistance: NonNegative.optional(),
        rect: Rect.optional(),
        points: z.array(Point2).min(3).optional(),
      }),
    )
    .optional(),
  /** Real-world LiDAR / DEM elevation heightfield grid (`rows x cols` metres sampled from `-halfExtent`). */
  elevation: z
    .strictObject({
      source: z.enum(['flat', 'dem-grid', 'lidar-samples']).default('flat'),
      cellSizeM: Positive.default(40),
      cols: Positive.int(),
      rows: Positive.int(),
      heightsM: z.array(Finite),
    })
    .optional(),
  entities: z.array(LevelEntity).default([]),
  population: z
    .strictObject({
      /** Traffic cars, picked from the weighted pool with the level's seeded RNG. Prefabs need the `traffic` role. */
      traffic: z.strictObject({ count: NonNegative.int(), pool: z.array(Weighted).min(1) }).optional(),
      /** Patrol cars. The prefab needs the `police` role. */
      police: z.strictObject({ count: NonNegative.int(), prefab: Id }).optional(),
      /** Race opponents, in grid order. Prefabs need the `rival` role. */
      rivals: z
        .array(
          z.strictObject({
            name: z.string().min(1).max(30),
            prefab: Id,
            speedMs: Positive.describe('top racing speed, m/s'),
            /** How they drive (`content/catalog/characters/`); without one, `steady`. */
            character: Id.optional(),
            /** Races only in class races of this class; without one, in the open races. */
            class: z.enum(CAR_CLASSES).optional(),
          }),
        )
        .optional(),
      pedestrians: z
        .strictObject({
          /** Walkers pacing the paths below, spread over them in turn. */
          count: NonNegative.int(),
          /** Extra walkers crossing at signalised crosswalks. */
          crossers: NonNegative.int().default(0),
          pool: z.array(Weighted).min(1),
          /** Sidewalk segments walkers pace back and forth on: `[ax, az, bx, bz]`. */
          paths: z.array(z.tuple([Finite, Finite, Finite, Finite])).default([]),
          /** People gathered at a landmark: they stand about, shuffle a step or two and face its middle. */
          crowds: z
            .array(
              z.strictObject({
                /** The middle of the crowd, `[x, z]`. */
                at: z.tuple([Finite, Finite]),
                radius: Positive.default(6),
                count: z.number().int().min(1).max(24),
                /** Who gathers here; the walkers' pool when left out. */
                pool: z.array(Weighted).min(1).optional(),
              }),
            )
            .default([]),
        })
        .optional(),
    })
    .default({}),
  missions: z.array(Mission).default([]),
});
export type Level = z.infer<typeof Level>;
export type LevelEntity = z.infer<typeof LevelEntity>;

/** A broken cross-reference inside one level file. */
export interface LevelReferenceIssue {
  path: (string | number)[];
  message: string;
}

/**
 * Checks what a schema cannot: ids are unique and missions only name markers
 * that exist. Prefab ids are checked against the catalog by the loader.
 */
export function checkLevelReferences(level: Level): LevelReferenceIssue[] {
  const issues: LevelReferenceIssue[] = [];
  const seen = new Map<string, number>();
  const markers = new Set<string>();
  level.entities.forEach((entity, i) => {
    if (!entity.id) return;
    const first = seen.get(entity.id);
    if (first !== undefined) {
      issues.push({ path: ['entities', i, 'id'], message: `duplicate id "${entity.id}" (first used at entities[${first}])` });
    } else {
      seen.set(entity.id, i);
    }
    if (entity.kind === 'marker') markers.add(entity.id);
  });

  const missionIds = new Set<string>();
  level.missions.forEach((mission, i) => {
    const before = issues.length;
    if (missionIds.has(mission.id)) issues.push({ path: ['missions', i, 'id'], message: `duplicate mission id "${mission.id}"` });
    missionIds.add(mission.id);
    if (!markers.has(mission.start)) {
      issues.push({ path: ['missions', i, 'start'], message: `no marker "${mission.start}"` });
    }
    mission.checkpoints.forEach((cp, j) => {
      if (!markers.has(cp)) issues.push({ path: ['missions', i, 'checkpoints', j], message: `no marker "${cp}"` });
    });
    if (mission.kind === 'circuit' && !mission.laps) {
      issues.push({ path: ['missions', i, 'laps'], message: 'circuit missions need "laps"' });
    }
    if (mission.slalom && !GATE_KINDS.has(mission.kind)) issues.push({ path: ['missions', i, 'slalom'], message: `a ${mission.kind} mission has no slalom` });
    for (const id of new Set(missionMarkers({ ...mission, checkpoints: [], tail: undefined, steps: undefined }).slice(1))) {
      if (!markers.has(id)) issues.push({ path: ['missions', i], message: `no marker "${id}"` });
    }
    if (mission.kind === 'rampage' && !mission.targetSmashCount) {
      issues.push({ path: ['missions', i, 'targetSmashCount'], message: 'rampage missions need "targetSmashCount"' });
    }
    if (mission.kind === 'stunt' && !mission.targetScore) {
      issues.push({ path: ['missions', i, 'targetScore'], message: 'stunt missions need "targetScore"' });
    }
    if ((mission.kind === 'delivery' || mission.kind === 'tail') && mission.checkpoints.length === 0) {
      issues.push({ path: ['missions', i, 'checkpoints'], message: `${mission.kind} missions need checkpoints` });
    }
    if (mission.kind === 'tail') {
      if (!mission.tail) issues.push({ path: ['missions', i, 'tail'], message: 'tail missions need "tail"' });
      else if (!markers.has(mission.tail.start)) issues.push({ path: ['missions', i, 'tail', 'start'], message: `no marker "${mission.tail.start}"` });
    }
    for (const message of smallGoalFaults(mission)) issues.push({ path: ['missions', i, 'smallGoals'], message });
    for (const message of stepListFaults(mission)) issues.push({ path: ['missions', i, 'steps'], message });
    (mission.steps ?? []).forEach((step, j) => {
      for (const id of missionMarkers({ ...mission, checkpoints: [], tail: undefined, steps: [step] }).slice(1)) {
        if (!markers.has(id)) issues.push({ path: ['missions', i, 'steps', j], message: `no marker "${id}"` });
      }
    });
    // Blocks can only be judged once everything they are made of is there.
    if (issues.length > before) return;
    (missionSteps(mission) ?? []).forEach((step, j) => {
      for (const message of stepClashes(step)) issues.push({ path: mission.steps ? ['missions', i, 'steps', j] : ['missions', i], message });
    });
  });
  return issues;
}
