/**
 * Drives a race without a picture and prints how each rival drove: when it
 * finished, how long it stood, how often it ran into something for each
 * kilometer, how far it drove beside the road and which shortcuts it took. The
 * player drives along, faster or slower by the seed, and never finishes. To
 * compare two ways of driving, run both with the same seeds: one race by itself
 * says little.
 *
 *   bun scripts/raceDrive.ts [level] [race id] [easy|normal|hard] [seed] [seconds at most]
 */
import { createRng } from '@metro/content';
import { ActiveComponent, KinematicBodyComponent, RivalBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import type { DifficultyTier } from '@metro/sim/game/missions';
import { courseDistance, courseLength } from '@metro/sim/game/raceGates';
import { onShortcut } from '@metro/sim/game/shortcuts';
import { AiLookAhead, backOutInputs, driveToward, vehicleHeading } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RoadWanderer } from './mp/autopilot';

const DT = 1 / 60;
/** Losing this much speed in one step is a hit, m/s; slower than `STANDS_MS` it stands. */
const HIT_MS = 2.5;
const STANDS_MS = 2;
/** How fast the player drives, by the seed, m/s. */
const PLAYER_MS = [22, 32];
/** Long enough for everybody: the race is to end with its rivals, not with the clock. */
const NO_LIMIT_SEC = 3600;

const [levelId = 'midtown', raceId = 'checkpoint-midtown-loop', tier = 'normal', seed = '1', seconds = '400'] = process.argv.slice(2);
const level = structuredClone(getLevel(levelId));
const race = level.missions.find((m) => m.id === raceId);
if (!race) throw new Error(`No ${raceId} in ${levelId}. There are: ${level.missions.map((m) => m.id).join(', ')}`);
if ('timeLimitSec' in race) race.timeLimitSec = NO_LIMIT_SEC;
const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
const { vehicle, missions, city } = sim;
sim.setDifficulty(tier as DifficultyTier);
const random = createRng(Number(seed));
sim.rivals.random = createRng(Number(seed) + 1000);
sim.startMission(raceId);
const { course } = missions;
sim.police.density = 0;

const { carClass, setup } = missions.getCurrentMission();
const rivals = sim.ecs
  .query(RivalBrainComponent, KinematicBodyComponent)
  .map((id) => ({
    brain: sim.ecs.requireComponent(id, RivalBrainComponent),
    kin: sim.ecs.requireComponent(id, KinematicBodyComponent),
    active: sim.ecs.requireComponent(id, ActiveComponent),
    wasMs: 0, km: 0, steps: 0, standing: 0, hits: 0, besideM: 0, shortcutM: 0, back: 0, wasDetour: false, boosted: 0, shortcuts: new Set<number>(),
  }))
  .filter(({ brain }) => brain.racesIn(carClass, setup?.opponents));

const playerMs = PLAYER_MS[0] + random() * (PLAYER_MS[1] - PLAYER_MS[0]);
const wander = new RoadWanderer(city.roadGraph, random);
const eyes = new AiLookAhead();
const inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
let backSec = 0;
/** The player's next place: the gates in turn, but never the last one of the last lap. */
function playerGoal(): { x: number; z: number } | null {
  const { checkpoints, laps = 1 } = missions.getCurrentMission();
  const last = missions.target === checkpoints[checkpoints.length - 1] && missions.gateProgress.lap >= (laps ?? 1);
  return last ? null : missions.target;
}

const began = performance.now();
let t = 0;
for (; t < Number(seconds) && missions.getCurrentMission().id === raceId && rivals.some((r) => !r.brain.finished); t += DT) {
  const { position } = vehicle;
  const heading = vehicleHeading(vehicle);
  const [fwdX, fwdZ] = [-Math.sin(heading), -Math.cos(heading)];
  sim.setBubbleView({ camX: position.x - fwdX * 6, camZ: position.z - fwdZ * 6, fwdX, fwdZ, cosHalfFov: Math.cos(0.9), fogRangeM: 520 }, 'noon', 1);
  const { waypoint, after, stuck } = wander.update(position.x, position.z, fwdX, fwdZ, vehicle.grindsOnWall ? 0 : vehicle.forwardSpeedMs, DT, playerGoal());
  if (stuck) backSec = 1.6;
  if (backSec > 0) {
    backSec -= DT;
    backOutInputs(vehicle, waypoint.x, waypoint.z, inputs);
  } else {
    driveToward(vehicle, { x: waypoint.x, z: waypoint.z, speed: playerMs, next: after, cornerAccel: 7 }, inputs);
    eyes.apply(vehicle, city.spatialGrid, waypoint.x, waypoint.z, inputs);
  }
  if (vehicle.health < 40) vehicle.repairAll();
  sim.setPlayerInput({ ...inputs });
  sim.step(DT);

  for (const r of rivals) {
    if (r.brain.finished || !r.active.active) continue;
    const { position: at, velocity } = r.kin.body;
    const ms = Math.hypot(velocity.x, velocity.z);
    r.steps++;
    r.km += (ms * DT) / 1000;
    if (ms < STANDS_MS) r.standing++;
    if (r.wasMs - ms > HIT_MS) r.hits++;
    r.wasMs = ms;
    if (r.brain.hiddenBoostActive) r.boosted++;
    if (r.brain.detour && !r.wasDetour) r.back++;
    r.wasDetour = r.brain.detour;
    const surface = r.kin.vehicle?.currentSurface ?? 'asphalt';
    const way = city.shortcuts.findIndex((s) => onShortcut([s], at.x, at.z));
    if (surface !== 'asphalt' && way < 0) r.besideM += ms * DT;
    if (surface !== 'asphalt' && way >= 0) {
      r.shortcutM += ms * DT;
      r.shortcuts.add(way);
    }
  }
}

const round = (n: number, digits = 0): number => Number(n.toFixed(digits));
console.log(JSON.stringify({
  level: levelId, race: raceId, tier, seed: Number(seed), courseM: round(courseLength(course)), playerMs: round(playerMs, 1), status: missions.getCurrentMission().id === raceId ? missions.state : 'over',
  playerDoneM: round(missions.playerCourseDistance(vehicle.position)), stepMs: round((performance.now() - began) / (t / DT), 2),
  rivals: rivals.map(({ brain, kin, km, standing, hits, besideM, shortcutM, back, boosted, steps, shortcuts }) => ({
    who: brain.character.id, finishSec: brain.finished ? round(brain.lastGateTime, 1) : null,
    doneM: round(courseDistance(course, brain, kin.body.position.x, kin.body.position.z)), ms: round((km * 1000) / Math.max(DT, steps * DT), 1),
    standingSec: round(standing * DT, 1), hitsPerKm: round(hits / Math.max(0.001, km), 2), besideRoadM: round(besideM), onShortcutM: round(shortcutM), shortcuts: [...shortcuts],
    detours: back, boostedSec: round(boosted * DT, 1),
  })),
}));
