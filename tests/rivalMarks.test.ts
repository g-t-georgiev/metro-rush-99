import { describe, expect, test } from 'bun:test';
import { CarClass, ContentFormat } from '@metro/content';
import { ECSWorld } from '@metro/shared';
import { ActiveComponent, KinematicBodyComponent, RivalBrainComponent, RoamerBrainComponent, TransformComponent } from '@metro/sim/ecs/components';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { Simulation } from '@metro/sim/sim/Simulation';
import { RemoteVehicleComponent } from '../src/ecs/presentationComponents';
import { RIVAL_LOOK } from '../src/game/content/spottedLook';
import { collectMinimapMarkers, type RaceInProgress } from '../src/game/telemetry';
import { drawRacerMark } from '../src/ui/minimap/racerMark';

const TRAIN = { x: 0, z: 0 };

/** A world with one car on the map that carries `parts`. */
function carWorld(...parts: Array<[unknown, object]>) {
  const world = new ECSWorld();
  const id = world.createEntity();
  world.addComponent(id, ActiveComponent, new ActiveComponent(true));
  world.addComponent(id, KinematicBodyComponent, { body: { position: { x: 5, y: 0, z: 7 } } } as unknown as KinematicBodyComponent);
  for (const [type, part] of parts) world.addComponent(id, type as typeof ActiveComponent, part as ActiveComponent);
  return (race?: RaceInProgress) => collectMinimapMarkers(world, TRAIN, race).aiMarkers.filter((m) => m.kind !== 'train');
}

describe('marks for the cars the player races', () => {
  test('a street racer is one only while they race the player', () => {
    const brain = { challenged: false };
    const markers = carWorld([RoamerBrainComponent, brain]);
    expect(markers()).toEqual([{ x: 5, z: 7, kind: 'roamer' }]);
    brain.challenged = true;
    expect(markers()).toMatchObject([{ kind: 'roamer', racing: true }]);
  });

  test('a rival is one while an event for their class of car runs', () => {
    const open = carWorld([RivalBrainComponent, { racesIn: (c?: CarClass) => c === undefined }]);
    expect(open()[0].racing).toBeUndefined();
    expect(open({ rivals: null })[0].racing).toBeUndefined();
    expect(open({ rivals: {} })[0].racing).toBe(true);
    expect(open({ rivals: { carClass: CarClass.Heavy } })[0].racing).toBeUndefined();
  });

  test('another player is one when they are in the same race, and a ghost never', () => {
    const world = new ECSWorld();
    for (const [peerId, ghost] of [['ann', false], ['bo', false], ['ghost', true]] as const) {
      const id = world.createEntity();
      world.addComponent(id, RemoteVehicleComponent, { peerId, name: peerId, ghost, outOfBubble: false, ghostAlpha: 1 } as unknown as RemoteVehicleComponent);
      world.addComponent(id, TransformComponent, { position: { x: 1, y: 0, z: 1 } } as unknown as TransformComponent);
    }
    const racing = (race?: RaceInProgress) => collectMinimapMarkers(world, TRAIN, race).remotePeers.filter((p) => p.racing).map((p) => p.peerId);
    expect(racing()).toEqual([]);
    expect(racing({ peers: new Set(['ann', 'ghost']) })).toEqual(['ann']);
  });

  test('is a diamond, unlike the round marks', () => {
    const corners: number[][] = [];
    const none = () => {};
    drawRacerMark({ save: none, restore: none, beginPath: none, closePath: none, fill: none, stroke: none, moveTo: (x, y) => corners.push([x, y]), lineTo: (x, y) => corners.push([x, y]), fillStyle: '', strokeStyle: '', lineWidth: 1, lineJoin: 'round' }, 10, 20, 6);
    expect(corners).toEqual([[10, 14], [16, 20], [10, 26], [4, 20]]);
  });
});

describe('the start of a street race', () => {
  test('names the street racer it is against, the one the view turns to', () => {
    const sim = new Simulation({ level: getLevel('midtown')!, catalog: GAME_CONTENT, vehicleId: 'kestrel_gt' });
    sim.setPlayerInput({ throttle: 0, brake: 1, steer: 0, handbrake: true });
    for (let i = 0; i < 60; i++) sim.step(1 / 60);
    const near = sim.ecs.query(RoamerBrainComponent, KinematicBodyComponent, ActiveComponent).find((id) => sim.ecs.requireComponent(id, ActiveComponent).active)!;
    const { position } = sim.ecs.requireComponent(near, KinematicBodyComponent).body;
    sim.settleAtPose(position.x + 12, position.z, 0, position.y, false);
    expect(sim.triggerNearestRoamerChallenge()).toBe(true);
    const race = sim.getRoamerChallenge()!;
    expect(sim.ecs.requireComponent(race.roamerEntity, RoamerBrainComponent)).toMatchObject({ name: race.roamerName, challenged: true });
    expect(race.distanceRemainingM).toBeGreaterThan(200);
  }, 30_000);

  test('its look is short and its sound is there in every theme', () => {
    expect(RIVAL_LOOK.inSec + RIVAL_LOOK.holdSec + RIVAL_LOOK.outSec).toBeLessThan(1);
    for (const theme of GAME_CONTENT.all(ContentFormat.Theme)) {
      const sound = theme.sounds?.['race-on'];
      if (theme.id === 'metro-1999' || sound) expect(GAME_CONTENT.get(ContentFormat.Sound, sound!)).toBeDefined();
    }
  });
});
