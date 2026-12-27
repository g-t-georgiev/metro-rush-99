import { describe, expect, test } from 'bun:test';
import { SurfaceMaterialID } from '@metro/content';
import {
  DEFAULT_VEHICLE_SUBSTEPS,
  MAX_VEHICLE_SUBSTEPS,
  MIN_VEHICLE_SUBSTEPS,
  RaycastVehicle,
  createRampCollider,
} from '@metro/sim/engine/physics';
import { getVehicleArchetype } from '@metro/sim/game/vehicles';
import { surfaceAudioMix, tyreLevels } from '../src/engine/audio';
import { buildModularVehicleRig } from '../src/engine/modularVehicleRig';
import { ParticleSystem } from '../src/engine/particles';
import { QUALITY_SETTINGS } from '../src/engine/renderer';
import {
  buildSceneVertexShader,
  MATERIAL_KIND_ID,
  SCENE_FRAGMENT_SHADER,
  SCENE_UNIFORMS,
} from '../src/engine/sceneShader';

const DT = 1 / 60;
const NO_INPUT = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const FULL_THROTTLE = { throttle: 1, brake: 0, steer: 0, handbrake: false };
const FULL_BRAKE = { throttle: 0, brake: 1, steer: 0, handbrake: false };
const STEER_LEFT = { throttle: 1, brake: 0, steer: 1, handbrake: false };

function makeCar(id: Parameters<typeof getVehicleArchetype>[0] = 'kestrel_gt'): RaycastVehicle {
  const car = new RaycastVehicle(0, 0.85, 0, 0);
  car.applyArchetype(getVehicleArchetype(id));
  return car;
}

describe('Phase 2: 180–360 Hz Sub-Stepping, Convex Hull & Curb Stability', () => {
  test('clamps vehicle physics sub-steps to 3..6 (180..360 Hz at 60 Hz tick)', () => {
    expect(MIN_VEHICLE_SUBSTEPS).toBe(3);
    expect(DEFAULT_VEHICLE_SUBSTEPS).toBe(4);
    expect(MAX_VEHICLE_SUBSTEPS).toBe(6);

    const car = makeCar();
    expect(car.subSteps).toBe(DEFAULT_VEHICLE_SUBSTEPS);
    expect(car.physicsHz).toBe(240);

    car.subSteps = 1;
    expect(car.subSteps).toBe(3);
    expect(car.physicsHz).toBe(180);

    car.subSteps = 12;
    expect(car.subSteps).toBe(6);
    expect(car.physicsHz).toBe(360);
  });

  test('remains deterministic at 240 Hz and stable over high-speed curb/ramp strikes', () => {
    const a = makeCar();
    const b = makeCar();
    const curb = createRampCollider(0, 0, -40, 12, 0.35, 3.0, 0);

    for (let i = 0; i < 180; i++) {
      a.step(FULL_THROTTLE, [curb], [], 320, DT);
      b.step(FULL_THROTTLE, [curb], [], 320, DT);
    }

    expect(a.position.z).toBeCloseTo(b.position.z, 6);
    expect(a.position.y).toBeCloseTo(b.position.y, 6);
    expect(Number.isFinite(a.velocity.y)).toBe(true);
    expect(a.position.z).toBeLessThan(-45);
    expect(a.position.y).toBeGreaterThan(0.4);
  });

  test('computes convex chassis hull bounds and shrinks longitudinal overhang when bumpers detach', () => {
    const car = makeCar('kestrel_gt');
    const zSpan = (pts: ReadonlyArray<{ x: number; z: number }>) => ({
      minZ: Math.min(...pts.map((p) => p.z)),
      maxZ: Math.max(...pts.map((p) => p.z)),
    });
    const intact = zSpan(car.getConvexHullBounds());
    expect(intact.minZ).toBeLessThan(0);
    expect(intact.maxZ).toBeGreaterThan(0);

    // Local forward is -Z; apply strong front (-Z) and rear (+Z) impacts.
    car.applyDamageImpulse(85, 0, -1);
    car.applyDamageImpulse(85, 0, 1);
    expect(car.detachedParts.frontBumper).toBe(true);
    expect(car.detachedParts.rearBumper).toBe(true);

    const stripped = zSpan(car.getConvexHullBounds());
    expect(stripped.minZ).toBeGreaterThan(intact.minZ);
    expect(stripped.maxZ).toBeLessThan(intact.maxZ);

    car.repairAll();
    expect(car.detachedParts.frontBumper).toBe(false);
    expect(car.detachedParts.rearBumper).toBe(false);
    expect(car.detachedParts.hood).toBe(false);
    expect(car.detachedParts.spoiler).toBe(false);
    expect(zSpan(car.getConvexHullBounds()).minZ).toBeCloseTo(intact.minZ, 6);
  });
});

describe('Phase 2: Per-Wheel Surface Routing, Suspension Dynamics & Thermal Brakes', () => {
  test('routes split left/right SurfaceMaterialIDs into wheel grip, bump oscillation, camber/toe, and slip', () => {
    const car = makeCar();
    const splitSurface = (x: number) =>
      x < 0
        ? { surfaceId: SurfaceMaterialID.RumbleStrip }
        : { surfaceId: SurfaceMaterialID.Sand };

    for (let i = 0; i < 45; i++) car.step(NO_INPUT, [], [], 320, DT, undefined, splitSurface);
    for (let i = 0; i < 45; i++) car.step(FULL_THROTTLE, [], [], 320, DT, undefined, splitSurface);
    for (let i = 0; i < 6; i++) car.step(STEER_LEFT, [], [], 320, DT, undefined, splitSurface);

    expect(car.wheels[0].surfaceId).toBe(SurfaceMaterialID.RumbleStrip);
    expect(car.wheels[1].surfaceId).toBe(SurfaceMaterialID.Sand);
    expect(car.wheels[0].bumpOffsetM).not.toBe(0);
    expect(Math.abs(car.wheels[0].slipAngleRad)).toBeGreaterThan(0.01);
    expect(car.wheels[0].camberRad).not.toBe(0);
    expect(car.wheels[0].toeRad).not.toBe(0);
    expect(car.wheels[0].normalLoadN).toBeGreaterThan(500);
  });

  test('heats brake rotors under hard braking and cools them under rolling airflow', () => {
    const car = makeCar();
    for (let i = 0; i < 150; i++) car.step(FULL_THROTTLE, [], [], 320, DT);
    expect(car.forwardSpeedMs).toBeGreaterThan(20);
    const coolBeforeBrake = car.wheels[0].brakeHeat;

    for (let i = 0; i < 45; i++) car.step(FULL_BRAKE, [], [], 320, DT);
    const hotFront = car.wheels[0].brakeHeat;
    const hotRear = car.wheels[2].brakeHeat;
    expect(hotFront).toBeGreaterThan(coolBeforeBrake + 0.15);
    expect(hotFront).toBeGreaterThan(hotRear);

    for (let i = 0; i < 120; i++) car.step(FULL_THROTTLE, [], [], 320, DT);
    expect(car.wheels[0].brakeHeat).toBeLessThan(hotFront);
  });
});

describe('Phase 2: Cross-System Surface Audio & Particle Emitters', () => {
  test('surfaceAudioMix routes kerb thumps, gravel, wet wade, and guardrail scrape while preserving tyreLevels', () => {
    const baseDrive = {
      engine: 'engine',
      rpm: 0.4,
      throttle: 0.5,
      speedMs: 18,
      skidding: false,
      surface: 'asphalt' as const,
      grounded: true,
    };
    expect(tyreLevels(baseDrive)).toEqual({
      screech: 0,
      scuff: 0,
      roll: 0.7,
      dirt: 0,
      wade: 0,
    });

    const kerbMix = surfaceAudioMix({
      ...baseDrive,
      wheelSurfaceId: SurfaceMaterialID.RumbleStrip,
      slipAngleRad: 0.25,
      kerbIntensity: 0.75,
    });
    expect(kerbMix.kerbThump).toBeGreaterThan(0.7);
    expect(kerbMix.screech).toBeGreaterThan(0.4);

    const gravelMix = surfaceAudioMix({
      ...baseDrive,
      wheelSurfaceId: SurfaceMaterialID.Gravel,
      slipRatio: 0.45,
    });
    expect(gravelMix.dirt).toBeGreaterThan(0.5);
    expect(gravelMix.screech).toBe(0);

    const scrapeMix = surfaceAudioMix({
      ...baseDrive,
      scrapeIntensity: 0.8,
    });
    expect(scrapeMix.scrape).toBeCloseTo(0.8, 5);
    expect(typeof ParticleSystem.prototype.spawnDirtPlume).toBe('function');
    expect(typeof ParticleSystem.prototype.spawnSandPlume).toBe('function');
    expect(typeof ParticleSystem.prototype.spawnGrassClods).toBe('function');
  });
});

describe('Phase 2: Modern Multi-Layer PBR Shaders & Window Glass Split', () => {
  test('splits cabin windowGlass when requested on ModularVehicleRig without breaking legacy merged builds', () => {
    const spec = getVehicleArchetype('kestrel_gt');
    const legacy = buildModularVehicleRig(spec);
    expect(legacy.windowGlass).toBeUndefined();

    const split = buildModularVehicleRig(spec, { separateGlass: true });
    expect(split.windowGlass).toBeDefined();
    expect(split.windowGlass!.positions.length).toBeGreaterThan(0);
    expect(split.chassisBody.positions.length).toBeGreaterThan(0);
    expect(split.chassisBody.indices.length).not.toBe(legacy.chassisBody.indices.length);
  });

  test('provides modern Cook-Torrance PBR uniforms/shaders while keeping retro Low mode intact', () => {
    expect(MATERIAL_KIND_ID.car_paint).toBe(1);
    expect(MATERIAL_KIND_ID.brake_rotor).toBe(2);
    expect(MATERIAL_KIND_ID.glass).toBe(3);

    for (const key of [
      'uPbrEnabled',
      'uMaterialKind',
      'uDeform',
      'uBrakeHeat',
      'uMudGrime',
      'uPuddleDepth',
      'uLodFade',
      'uGlassTint',
      'uClearcoat',
      'uHeadlightsOn',
      'uBraking',
    ] as const) {
      expect(SCENE_UNIFORMS).toContain(key);
    }

    const vs = buildSceneVertexShader(false);
    const vsInst = buildSceneVertexShader(true);
    expect(vs).toContain('precision highp int;');
    expect(vsInst).toContain('precision highp int;');
    expect(SCENE_FRAGMENT_SHADER).toContain('precision highp int;');
    expect(vs).toContain('uDeform');
    expect(SCENE_FRAGMENT_SHADER).toContain('D_GGX');
    expect(SCENE_FRAGMENT_SHADER).toContain('F_Schlick');
    expect(SCENE_FRAGMENT_SHADER).toContain('bayer4x4');
    expect(SCENE_FRAGMENT_SHADER).toContain('uBrakeHeat');
    expect(SCENE_FRAGMENT_SHADER).toContain('uMudGrime');
    expect(SCENE_FRAGMENT_SHADER).toContain('uPbrEnabled == 0');
    expect(QUALITY_SETTINGS.low.post).toBe('off');
    expect(QUALITY_SETTINGS.high.lights).toBe(16);
  });
});
