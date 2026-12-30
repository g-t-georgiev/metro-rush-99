import { describe, expect, test } from 'bun:test';
import { ECSWorld } from '@metro/shared';
import { KinematicBodyComponent, PlayerVehicleComponent, PoliceBrainComponent } from '@metro/sim/ecs/components';
import { PoliceSpottedEvent } from '@metro/sim/ecs/events';
import { PoliceSpottedSystem } from '@metro/sim/ecs/police/policeSpottedSystem';
import { PoliceState } from '@metro/sim/ecs/police/policeState';
import { Camera } from '@metro/sim/engine/scene';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { POLICE_TUNING } from '@metro/sim/game/content/policeTuning';
import { Simulation } from '@metro/sim/sim/Simulation';
import { CameraRigComponent } from '../src/ecs/presentationComponents';
import { SpottedLookSystem, spottedAmount } from '../src/ecs/spottedLookSystem';
import { ChaseCameraController, glanceTurn } from '../src/game/chaseCamera';
import { SPOTTED_LOOK } from '../src/game/content/spottedLook';
import { SpottedPreference } from '../src/game/services/SpottedPreference';
import { CHASING } from './policeJobs';

const DT = 1 / 60;
const DEG = Math.PI / 180;
const newSim = () => new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });

describe('the moment a chase begins', () => {
  const setup = () => {
    const world = new ECSWorld();
    const state = new PoliceState();
    const cops = [30, 12].map((x) => {
      const id = world.createEntity();
      const body = { position: { x, y: 0, z: 0 } };
      world.addComponent(id, KinematicBodyComponent, { body } as unknown as KinematicBodyComponent);
      return { id, dist: x, inSight: true };
    });
    world.addFixedSystem(new PoliceSpottedSystem(state));
    const run = (sec: number, chased: boolean): number[] => {
      state.chaseCandidates.splice(0, Infinity, ...(chased ? cops : []));
      const told: number[] = [];
      for (let i = 0; i < Math.round(sec / DT); i++) {
        world.stepFixed(DT, 0);
        for (const e of world.events.read(PoliceSpottedEvent)) told.push(e.entity);
      }
      return told;
    };
    return { state, cops, run };
  };

  test('is told once, with the nearest cop, and again only for another chase', () => {
    const { cops, run } = setup();
    const again = POLICE_TUNING.radio.spottedAgainSec;
    expect(run(5, true)).toEqual([cops[1].id]);
    run(again / 2, false);
    expect(run(5, true)).toEqual([]);
    run(again + 1, false);
    expect(run(1, true)).toEqual([cops[1].id]);
  });

  test('is no news in an escape', () => {
    const { state, run } = setup();
    state.step.escape = { copCount: 2, started: true, toldSec: 0 };
    expect(run(5, true)).toEqual([]);
  });

  test('comes when a cop on the street joins a chase', () => {
    const sim = newSim();
    sim.traffic.enabled = sim.roamers.enabled = false;
    sim.setPlayerInput({ throttle: 0, brake: 0, steer: 0, handbrake: true });
    sim.step(DT);
    const { position } = sim.vehicle;
    const [id] = sim.ecs.query(PoliceBrainComponent, KinematicBodyComponent);
    const { body } = sim.ecs.requireComponent(id, KinematicBodyComponent);
    Object.assign(body.position, { x: position.x + 12, z: position.z });
    Object.assign(sim.ecs.requireComponent(id, PoliceBrainComponent), { ...CHASING, heatTimer: 5 });
    let told = 0;
    for (let t = 0; t < 2; t += DT) {
      sim.step(DT);
      told += sim.ecs.events.read(PoliceSpottedEvent).length;
    }
    expect(told).toBe(1);
  }, 20_000);
});

describe('the glance at the cop', () => {
  test('takes less than a second, there and back', () => {
    const { inSec, holdSec, outSec } = SPOTTED_LOOK;
    const all = inSec + holdSec + outSec;
    expect(all).toBeLessThan(1);
    const amounts = [0, inSec, inSec + holdSec, all].map((t) => spottedAmount(t, SPOTTED_LOOK));
    [0, 1, 1, 0].forEach((want, i) => expect(amounts[i]).toBeCloseTo(want, 9));
  });

  test('turns toward it, never far, and not at all toward one behind', () => {
    const glance = { amount: 1, turnDeg: 20, besideDeg: 110 };
    const turn = (deg: number) => glanceTurn(0, -1, Math.sin(deg * DEG), -Math.cos(deg * DEG), glance) / DEG;
    expect(turn(10)).toBeCloseTo(10);
    expect(turn(60)).toBeCloseTo(20);
    expect(turn(-60)).toBeCloseTo(-20);
    expect(turn(178)).toBeCloseTo(0);
    expect(turn(-178)).toBeCloseTo(0);
  });

  const drive = (lessMotion: boolean, glances: boolean) => {
    const sim = newSim();
    const world = sim.ecs;
    const [player] = world.query(PlayerVehicleComponent);
    const rig = new ChaseCameraController();
    world.addComponent(player, CameraRigComponent, new CameraRigComponent(rig));
    const [cop] = world.query(PoliceBrainComponent, KinematicBodyComponent);
    const { position } = sim.vehicle;
    Object.assign(world.requireComponent(cop, KinematicBodyComponent).body.position, { x: position.x + 30, z: position.z - 30 });
    const system = new SpottedLookSystem(() => lessMotion);
    const camera = new Camera();
    const frames = (n: number) => {
      const fovs: number[] = [];
      for (let i = 0; i < n; i++) {
        system.update(world, { dt: DT, elapsedTime: 0, alpha: 1 } as never);
        rig.update(camera, sim.vehicle, position, DT);
        fovs.push(camera.fovDeg);
      }
      return fovs;
    };
    frames(120);
    if (glances) system.glanceAt(cop, SPOTTED_LOOK);
    const fovs = frames(70);
    return { fovs, target: { ...camera.target }, rig };
  };

  test('zooms in, and leaves the view just as it would have been', () => {
    const plain = drive(false, false);
    const look = drive(false, true);
    expect(Math.min(...look.fovs)).toBeCloseTo(plain.fovs[0] - SPOTTED_LOOK.zoomDeg, 0);
    expect(look.rig.glance).toBeNull();
    expect(look.fovs.at(-1)!).toBeCloseTo(plain.fovs.at(-1)!, 6);
    expect(look.target.x).toBeCloseTo(plain.target.x, 6);
    expect(look.target.z).toBeCloseTo(plain.target.z, 6);
  }, 20_000);

  test('does not move the camera of somebody who wants less motion', () => {
    expect(drive(true, true).fovs).toEqual(drive(true, false).fovs);
  }, 20_000);
});

test('the choice is remembered, on at first', () => {
  const kept = new Map<string, string>();
  const preference = new SpottedPreference({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) });
  expect(preference.load()).toBe(true);
  preference.save(false);
  expect(preference.load()).toBe(false);
});
