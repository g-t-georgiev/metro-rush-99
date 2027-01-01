/**
 * Prints fingerprints of drives through a city: every 10 seconds one number
 * for all that has moved until then and what every driver and walker had in
 * mind. Run it before and after a change that must not alter how anybody
 * drives or walks (quicker code, a refactor) on the same computer and compare
 * the two: the same lines mean the same drives, bit for bit.
 *
 *   bun scripts/driveFingerprint.ts [level] [roam|crowd|chase|race] [seconds]
 *
 * Without a scene it runs all four.
 * In `crowd` the car goes for the people, `chase` is an escape from the police.
 */
import { createRng } from '@metro/content';
import { KinematicBodyComponent, PedestrianBrainComponent, PoliceBrainComponent, RivalBrainComponent, RoamerBrainComponent, SteeringComponent, TrafficBrainComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { AiLookAhead, backOutInputs, driveToward, vehicleHeading } from '@metro/sim/sim/aiDriver';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RoadWanderer } from './mp/autopilot';

const DT = 1 / 60;
const SCENES = ['roam', 'crowd', 'chase', 'race'] as const;
type Scene = (typeof SCENES)[number];
/** Not a state, or one that is long and only read. */
const LEFT_OUT = new Set(['profile', 'crossing', 'errandQueue']);

/** Works every number it is given, to the last bit, into one short text. */
class Fingerprint {
  private readonly bits = new DataView(new ArrayBuffer(8));
  private a = 0x811c9dc5;
  private b = 0x1234567;

  public add(n: number): void {
    this.bits.setFloat64(0, n);
    this.a = Math.imul(this.a ^ this.bits.getUint32(0), 16777619);
    this.b = Math.imul(this.b ^ this.bits.getUint32(4), 2654435761) ^ (this.a >>> 13);
    this.a ^= this.b >>> 7;
  }

  /** Every number and yes or no in a plain thing. */
  public addAll(thing: object, depth = 0): void {
    for (const [key, value] of Object.entries(thing) as [string, unknown][]) {
      if (typeof value === 'number') this.add(value);
      else if (typeof value === 'boolean') this.add(value ? 1 : 2);
      else if (value && typeof value === 'object' && depth < 2 && !LEFT_OUT.has(key) && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)) this.addAll(value, depth + 1);
    }
  }

  public toString(): string {
    return [this.a, this.b].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
  }
}

function drive(levelId: string, scene: Scene, seconds: number): void {
  const level = getLevel(levelId);
  const sim = new Simulation({ level, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
  const { ecs, vehicle } = sim;
  const event = level.missions.find((m) => m.kind === (scene === 'race' ? 'checkpoint' : scene === 'chase' ? 'escape' : null));
  if (event) sim.startMission(event.id);
  else sim.leaveEvent();
  const print = new Fingerprint();
  const wander = new RoadWanderer(sim.city.roadGraph, createRng(1));
  const eyes = new AiLookAhead();
  const inputs = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  let backSec = 0;
  let leaps = 0;
  let chasedSteps = 0;
  const inAir = new Set<number>();

  /** Somebody ahead to drive at. */
  const target = (fwdX: number, fwdZ: number): { x: number; z: number } | null => {
    let best: { x: number; z: number } | null = null;
    let nearest = 60;
    for (const id of ecs.query(PedestrianBrainComponent)) {
      const { position } = ecs.requireComponent(id, PedestrianBrainComponent);
      const [dx, dz] = [position.x - vehicle.position.x, position.z - vehicle.position.z];
      const dist = Math.hypot(dx, dz);
      if (dist < 4 || dist >= nearest || (dx * fwdX + dz * fwdZ) / dist < 0.8) continue;
      [best, nearest] = [position, dist];
    }
    return best;
  };

  for (let i = 0; i < seconds * 60; i++) {
    const heading = vehicleHeading(vehicle);
    const [fwdX, fwdZ] = [-Math.sin(heading), -Math.cos(heading)];
    sim.setBubbleView({ camX: vehicle.position.x - fwdX * 6, camZ: vehicle.position.z - fwdZ * 6, fwdX, fwdZ, cosHalfFov: Math.cos(0.9), fogRangeM: 520 }, 'noon', 1);
    const person = scene === 'crowd' ? target(fwdX, fwdZ) : null;
    const { waypoint, after, stuck } = wander.update(vehicle.position.x, vehicle.position.z, fwdX, fwdZ, vehicle.grindsOnWall ? 0 : vehicle.forwardSpeedMs, DT, null);
    if (stuck) backSec = 1.6;
    if (backSec > 0) {
      backSec -= DT;
      backOutInputs(vehicle, waypoint.x, waypoint.z, inputs);
    } else {
      inputs.handbrake = false;
      const at = person ?? waypoint;
      driveToward(vehicle, { x: at.x, z: at.z, speed: scene === 'roam' || person ? 16 : 34, next: person ? null : after, cornerAccel: 7 }, inputs);
      if (!person) eyes.apply(vehicle, sim.city.spatialGrid, at.x, at.z, inputs);
    }
    // Caught, or got away: once more.
    if (event && !sim.missions.eventRunning) sim.startMission(event.id);
    if (vehicle.health < 40) vehicle.repairAll();
    sim.setPlayerInput({ ...inputs });
    sim.step(DT);
    if (sim.police.anyChasing) chasedSteps++;

    for (const v of [vehicle.position, vehicle.velocity, vehicle.rotation]) print.addAll(v);
    for (const id of ecs.query(KinematicBodyComponent)) {
      const { body } = ecs.requireComponent(id, KinematicBodyComponent);
      print.addAll(body.position);
      print.addAll(body.velocity);
      print.add(body.headingRad);
    }
    for (const id of ecs.query(PedestrianBrainComponent)) {
      const ped = ecs.requireComponent(id, PedestrianBrainComponent);
      print.addAll(ped);
      if (ped.diveTimer <= 0) inAir.delete(id);
      else if (!inAir.has(id)) {
        inAir.add(id);
        leaps++;
      }
    }
    for (const id of ecs.query(SteeringComponent)) print.addAll(ecs.requireComponent(id, SteeringComponent));
    if (i % 10 === 0) {
      for (const brain of [TrafficBrainComponent, PoliceBrainComponent, RivalBrainComponent, RoamerBrainComponent]) {
        for (const id of ecs.query(brain)) print.addAll(ecs.requireComponent<object>(id, brain));
      }
    }
    if (i % 600 === 599) console.log(`${levelId} ${scene} ${(i + 1) / 60} s ${print} (${leaps} leaps, ${Math.round(chasedSteps / 60)} s chased)`);
  }
}

const [levelId = 'midtown', scene, seconds = '30'] = process.argv.slice(2);
if (scene && !SCENES.includes(scene as Scene)) throw new Error(`No such scene: ${scene}. There are ${SCENES.join(', ')}.`);
if (!(Number(seconds) >= 10)) throw new Error(`At least 10 seconds, not ${seconds}.`);
for (const s of scene ? [scene as Scene] : SCENES) drive(levelId, s, Number(seconds));
