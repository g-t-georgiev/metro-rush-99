import type { Steps } from '@metro/sim/engine/steps';
import { prepareSidewalks } from '@metro/sim/ecs/aiSystems';
import { bakeLevelSteps, forgetLooks } from '@metro/sim/game/cityBake';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { getLevel } from '@metro/sim/game/content/levels';
import { resolvePopulation } from '@metro/sim/game/content/population';
import { getTheme, themeMapColors } from '@metro/sim/game/content/themes';
import { Simulation } from '@metro/sim/sim/Simulation';
import { createShadowBlobMesh } from '../../engine/mesh';
import { TextureMipStreamer } from '../../engine/mipStreamer';
import { GPUMesh, startRendererPrograms, WebGL2Renderer } from '../../engine/renderer';
import { createProceduralTextures, ProceduralTextureSet } from '../../engine/textures';
import { warmUpSteps } from '../../engine/warmUp';
import { AgentMeshes } from '../agentMeshes';
import { CityWorld, cityWorldSteps } from '../cityBuilder';
import { DRAW_DISTANCE } from '../content/drawDistance';
import { themeAtmosphere, themeGrade, themeTextureLooks } from '../content/themeLooks';
import type { CitySelection } from '../services/CityPreference';
import { PlaySettingsPreference } from '../services/PlaySettingsPreference';
import { ProgressionService } from '../services/ProgressionService';

/** What takes long to make for a `GameWorld`. It owns them from then on and frees them in `stop()`. */
export interface WorldParts {
  progression: ProgressionService;
  renderer: WebGL2Renderer;
  mipStreamer: TextureMipStreamer;
  textures: ProceduralTextureSet;
  shadowMesh: GPUMesh;
  agentMeshes: AgentMeshes;
  sim: Simulation;
  /** The sim's city with its meshes: the same object as `sim.city`. */
  city: CityWorld;
}

/** Makes them in steps. Everything that must be freed if it stops halfway is handed to `own` at once. */
export function* worldPartSteps(canvas: HTMLCanvasElement, selection: CitySelection, own: (free: () => void) => void): Steps<WorldParts> {
  const level = getLevel(selection.levelId);
  const theme = getTheme(selection.themeId);
  const progression = new ProgressionService();

  // The graphics card works on the shaders while the city is worked out.
  const programs = startRendererPrograms(canvas);
  own(() => programs.dispose());
  const bake = yield* bakeLevelSteps(level, GAME_CONTENT);
  yield* programs.ready('shaders');

  const renderer = new WebGL2Renderer(canvas, programs, new PlaySettingsPreference().load().graphicsQuality);
  own(() => renderer.dispose());
  // The theme's sky, fog and colour grade (applied with the time of day by the settings).
  renderer.atmosphere = themeAtmosphere(theme);
  renderer.grade = themeGrade(theme);
  renderer.drawLimits = DRAW_DISTANCE;
  yield { part: 'cars', done: 0 };
  const mipStreamer = new TextureMipStreamer(renderer.gl);
  own(() => mipStreamer.clear());
  const textures = createProceduralTextures(renderer.gl, themeTextureLooks(theme), mipStreamer);
  renderer.adoptTextures(Object.values(textures));
  const shadowMesh = renderer.uploadMesh(createShadowBlobMesh());
  yield { part: 'cars', done: 0 };

  const agentMeshes = new AgentMeshes(renderer);
  yield* agentMeshes.prepare(resolvePopulation(level, GAME_CONTENT, theme));
  const sim = new Simulation({
    level,
    catalog: GAME_CONTENT,
    theme,
    bake,
    vehicleId: progression.vehicleId,
    onPrefetchVehicle: (spec) => agentMeshes.vehicle(spec),
    dresser: () => agentMeshes.dresser(shadowMesh, textures.white),
  });
  for (const spec of sim.roamers.startingSpecs) {
    yield { part: 'cars', done: 1 };
    agentMeshes.vehicle(spec);
  }
  yield { part: 'sidewalks', done: 0 };
  yield* prepareSidewalks(sim.city);
  yield* sim.prepareRaces();

  const city = yield* cityWorldSteps(renderer, textures, sim.city, themeMapColors(theme), {
    streaming: true,
    mipStreamer,
    initialFocus: sim.vehicle.position,
    own,
  });
  // It is drawn now, and whatever changes its looks makes it anew.
  forgetLooks(bake);

  renderer.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
  yield* warmUpSteps(renderer, textures.white);
  return { progression, renderer, mipStreamer, textures, shadowMesh, agentMeshes, sim, city };
}
