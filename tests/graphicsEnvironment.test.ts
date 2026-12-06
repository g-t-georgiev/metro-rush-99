import { describe, expect, test } from 'bun:test';
import { ContentFormat } from '@metro/content';
import { applyThemeAtmosphere, environmentFor, TimeOfDay } from '../src/engine/environment';
import type { WeatherMode } from '../src/engine/particles';
import { OMNI_LIGHT, SceneLightSet } from '../src/engine/lights';
import { NEUTRAL_GRADE } from '../src/engine/postProcess';
import { bakeLevel } from '@metro/sim/game/cityBake';
import { createCitySim } from '@metro/sim/game/citySim';
import { GAME_CONTENT } from '@metro/sim/game/content/catalog';
import { themeAtmosphere, themeGrade } from '../src/game/content/themeLooks';
import { getTheme } from '@metro/sim/game/content/themes';
import { LAMP_SPACING_M, placeStreetLamps } from '../src/game/streetLights';
import { bakeMidtown } from './midtown';

const TIMES: TimeOfDay[] = ['morning', 'noon', 'evening', 'night'];
const WEATHERS: WeatherMode[] = ['clear', 'cloudy', 'rain', 'snow'];

describe('time of day and weather (roadmap 4.2)', () => {
  test('lights come on after dark and in the rain, not on a clear day', () => {
    expect(environmentFor('noon', 'clear').streetLights).toBe(0);
    expect(environmentFor('noon', 'clear').windowGlow).toBe(0);
    expect(environmentFor('night', 'clear').streetLights).toBe(1);
    expect(environmentFor('night', 'clear').carLights).toBe(1);
    expect(environmentFor('evening', 'clear').streetLights).toBeGreaterThan(0);
    expect(environmentFor('noon', 'rain').streetLights).toBeGreaterThan(0);
  });

  test('rain wets the ground, snow lies on it, clouds hide the sun and stars', () => {
    expect(environmentFor('noon', 'rain').wetness).toBe(1);
    expect(environmentFor('noon', 'clear').wetness).toBe(0);
    expect(environmentFor('morning', 'snow').snowCover).toBeGreaterThan(0.5);
    expect(environmentFor('night', 'cloudy').stars).toBe(0);
    expect(environmentFor('night', 'clear').stars).toBe(1);
    expect(environmentFor('noon', 'cloudy').sunDisc).toBe(0);
    expect(environmentFor('noon', 'cloudy').shadowStrength).toBeLessThan(environmentFor('noon', 'clear').shadowStrength);
  });

  test('every combination is complete and in range', () => {
    for (const t of TIMES) {
      for (const w of WEATHERS) {
        const env = environmentFor(t, w);
        for (const v of [env.streetLights, env.carLights, env.windowGlow, env.wetness, env.snowCover, env.stars, env.sunDisc, env.shadowStrength]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
        expect(env.fogFar).toBeGreaterThan(env.fogNear);
        expect(env.bloom).toBeGreaterThan(0);
      }
    }
  });

  test('fog off pushes it out of sight, and a theme tints but never turns night into day', () => {
    expect(environmentFor('noon', 'rain', false).fogNear).toBeGreaterThan(800);
    const night = environmentFor('night', 'clear');
    const tinted = applyThemeAtmosphere(environmentFor('night', 'clear'), themeAtmosphere(getTheme('harbor-dusk')));
    const lum = (c: number[]) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    expect(lum(tinted.zenithColor)).toBeLessThan(lum(night.zenithColor) * 1.5 + 0.01);
    expect(tinted.fogColor).not.toEqual(night.fogColor);
  });
});

describe('scene lights', () => {
  test('keeps the reserved light and the nearest others, up to the limit', () => {
    const set = new SceneLightSet();
    set.limit = 4;
    set.begin(0, 0, 0);
    set.reserve(0, 1, 0, 40, 1, 1, 1, 0, 0, -1, 0.7);
    for (let i = 1; i <= 10; i++) set.offer(i * 50, 5, 0, 10, 1, 1, 1);
    expect(set.count).toBe(4);
    const xs = [0, 1, 2, 3].map((i) => set.positions[i * 4]);
    expect(xs[0]).toBe(0);
    expect(xs.slice(1).sort((a, b) => a - b)).toEqual([50, 100, 150]);
    // Directions are normalized; an all-round light keeps its marker.
    expect(set.directions[2]).toBeCloseTo(-1, 6);
    expect(set.directions[7]).toBe(OMNI_LIGHT);
  });
});

describe('street lamps', () => {
  test('stand off the road, out of water and buildings, spaced along the streets', () => {
    const bake = bakeMidtown();
    const sim = createCitySim(bake);
    const lamps = placeStreetLamps(bake, sim);
    expect(lamps.length).toBeGreaterThan(40);
    for (const l of lamps) {
      if (l.y > 0.5) continue; // on a deck
      expect(sim.getSurfaceAt(l.x, l.z)).not.toBe('water');
      // Not in any roadway: the nearest road centre line is further than its half width.
      for (const e of bake.groundEdges) {
        const A = bake.roadGraph.nodes[e.a];
        const B = bake.roadGraph.nodes[e.b];
        const dx = B.x - A.x;
        const dz = B.z - A.z;
        const t = Math.max(0, Math.min(1, ((l.x - A.x) * dx + (l.z - A.z) * dz) / (dx * dx + dz * dz || 1)));
        expect(Math.hypot(A.x + dx * t - l.x, A.z + dz * t - l.z)).toBeGreaterThan(e.halfWidth);
      }
      // The head reaches out over the road.
      expect(Math.hypot(l.headX - l.x, l.headZ - l.z)).toBeGreaterThan(1);
    }
    for (let i = 0; i < lamps.length; i++) {
      for (let j = i + 1; j < lamps.length; j++) {
        expect(Math.hypot(lamps[i].x - lamps[j].x, lamps[i].z - lamps[j].z)).toBeGreaterThanOrEqual(LAMP_SPACING_M - 1e-6);
      }
    }
  });

  test('the real-city Midtown gets lamps too', () => {
    const level = GAME_CONTENT.get(ContentFormat.Level, 'midtown')!;
    const bake = bakeLevel(level, GAME_CONTENT);
    expect(placeStreetLamps(bake, createCitySim(bake)).length).toBeGreaterThan(100);
  });
});

describe('theme grades (roadmap 4.3)', () => {
  test('every bundled theme resolves to a full grade', () => {
    for (const theme of GAME_CONTENT.all(ContentFormat.Theme)) {
      const g = themeGrade(theme);
      expect(g.tint).toHaveLength(3);
      expect(g.lift).toHaveLength(3);
      expect(g.exposure).toBeGreaterThan(0);
    }
  });

  test('a theme without a grade is neutral', () => {
    const base = getTheme('metro-1999');
    const g = themeGrade({ ...base, grade: undefined });
    expect(g).toEqual({ ...NEUTRAL_GRADE, tint: [1, 1, 1], lift: [0, 0, 0] });
  });
});
