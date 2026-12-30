import { mat4 } from '@metro/sim/engine/math';
import { Camera } from '@metro/sim/engine/scene';
import type { Steps } from '@metro/sim/engine/steps';
import { createBoxMesh } from './mesh';
import type { RenderItem, TimeOfDay, WebGL2Renderer } from './renderer';
import { MATERIAL_KIND_ID, type MaterialKind } from './sceneShader';
import { MistPuffs } from './mist';
import type { WeatherMode } from './particles';

/** The settings a frame's shaders branch on: sun and shadows, lamps and wet roads, snow. */
const SCENES: ReadonlyArray<readonly [TimeOfDay, WeatherMode]> = [
  ['noon', 'clear'],
  ['night', 'rain'],
  ['evening', 'snow'],
];

/**
 * Draws a small test card with every program and drawing state once: each
 * material solid and see-through, damage, lamps, brake lights, glow,
 * particles, the shadow map, the mirror and post-processing. Many drivers
 * finish a program only at its first real draw, which would otherwise be a
 * stutter in the middle of a drive (the first crash, the first glass). Leaves
 * the renderer's time of day and weather changed: set them afterwards.
 */
export function* warmUpSteps(renderer: WebGL2Renderer, texture: WebGLTexture): Steps<void> {
  const mesh = renderer.uploadMesh(createBoxMesh(1, 1, 1, [1, 1, 1]));
  const camera = new Camera();
  camera.position.z = 14;
  camera.updateMatrices();
  const mirror = new Camera();
  mirror.position.z = 14;
  mirror.mirrored = true;
  mirror.updateMatrices();

  const items: RenderItem[] = [];
  const add = (look: Partial<RenderItem>, alpha = 1): void => {
    const position = { x: (items.length % 8) - 3.5, y: Math.floor(items.length / 8), z: 0 };
    items.push({
      mesh,
      texture,
      worldMatrix: mat4.fromPositionQuatScale(mat4.create(), position, { x: 0, y: 0, z: 0, w: 1 }, { x: 0.8, y: 0.8, z: 0.8 }),
      tint: [1, 1, 1, alpha],
      boundingCenter: position,
      boundingScale: 2,
      ...look,
    });
  };
  for (const materialKind of Object.keys(MATERIAL_KIND_ID) as MaterialKind[]) {
    for (const alpha of [1, 0.5]) {
      add({ materialKind }, alpha);
      add({ materialKind, deform: [1, 1, 1, 1], mudGrime: 1, reflectStrength: 0.4, braking: 1, headlightsOn: 1, signalState: 2, beacon: 1 }, alpha);
    }
  }
  add({ materialKind: 'brake_rotor', brakeHeat: 1 });
  add({ litWindows: true });
  add({ emissive: 1, puddleDepth: 1 });
  add({ lodFade: 0.5 });
  for (const alpha of [1, 0.5]) add({ instanced: true, colors: [[1, 1, 1]] }, alpha);

  const batch = renderer.createInstancedBatch(mesh, texture, 2);
  for (const [i, alpha] of [1, 0.5].entries()) {
    renderer.setInstanceTransform(batch, i, mat4.fromPositionQuatScale(mat4.create(), { x: i, y: -1, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 0.5, y: 0.5, z: 0.5 }), [1, 1, 1, alpha]);
  }
  renderer.uploadInstancedBatch(batch, 2);
  const smoke = renderer.createInstancedBatch(mesh, texture, 1);
  smoke.seeThrough = true;
  renderer.setInstanceTransform(smoke, 0, mat4.create(), [1, 1, 1, 0.5]);
  renderer.uploadInstancedBatch(smoke, 1);

  const mist = new MistPuffs({ lifeSec: 1, sizeM: [1, 1], opacity: 1 }, 1);
  mist.add(0, 0, 1, 0, 0, 0, 1, 0);
  mist.step(0.5);
  renderer.mist.load(mist);
  renderer.streaks.load({ data: new Float32Array([0, 0, 1, 0, 0, 2, 0.1, 1]), count: 1 });

  for (const [i, [timeOfDay, weather]] of SCENES.entries()) {
    renderer.applyEnvironment(timeOfDay, weather);
    renderer.renderFrame(camera, items, [batch, smoke]);
    renderer.renderInset(mirror, items, [batch, smoke], { x: 0.4, y: 0.05, w: 0.2, h: 0.1 }, true);
    renderer.present();
    yield { part: 'picture', done: ((i + 1) / SCENES.length) * 0.6 };
  }
  mist.clear();
  renderer.mist.load(mist);
  renderer.streaks.load({ data: new Float32Array(0), count: 0 });
  renderer.releaseMesh(mesh);
}
