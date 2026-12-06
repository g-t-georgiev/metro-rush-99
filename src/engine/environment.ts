import type { WeatherMode } from './particles';

export type TimeOfDay = 'morning' | 'noon' | 'evening' | 'night';
export type RGB3 = [number, number, number];

/**
 * Everything the time of day and the weather decide about how the city looks
 * (roadmap 4.2): sun, sky, fog, shadows, lights after dark, wet or snowy
 * ground. Plain numbers, worked out by `environmentFor` with no GPU, so the
 * renderer only copies them and tests can check them.
 */
export interface Environment {
  sunDirection: RGB3;
  sunColor: RGB3;
  skyAmbient: RGB3;
  groundAmbient: RGB3;
  /** Fog and the sky at the horizon. */
  fogColor: RGB3;
  fogNear: number;
  fogFar: number;
  /** The sky straight up. */
  zenithColor: RGB3;
  /** 0..1: stars in a clear night sky. */
  stars: number;
  /** 0..1: how bright the sun's disc is drawn (hidden by cloud). */
  sunDisc: number;
  /** Player headlights when left on 'auto'. */
  headlightPower: number;
  /** How dark full shadow is (0..1). */
  shadowStrength: number;
  /** 0..1: street lamps on (dusk, night, a dark rainy day). */
  streetLights: number;
  /** 0..1: other cars drive with their lights on. */
  carLights: number;
  /** 0..1: office windows lit after dark. */
  windowGlow: number;
  /** 0..1: rain on the ground (darker, glossy, puddles). */
  wetness: number;
  /** 0..1: snow lying on upward faces. */
  snowCover: number;
  /** Bloom strength (post-processing): lamps and glints glow more after dark. */
  bloom: number;
  /** Brightness where bloom starts. */
  bloomThreshold: number;
}

const FOG_OFF_NEAR = 900;
const FOG_OFF_FAR = 1400;

function scale(c: RGB3, r: number, g: number, b: number): RGB3 {
  return [c[0] * r, c[1] * g, c[2] * b];
}

function mix(a: RGB3, b: RGB3, t: number): RGB3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** The look of one time of day in one weather. */
export function environmentFor(timeOfDay: TimeOfDay, weather: WeatherMode, fogEnabled = true): Environment {
  let env: Environment;
  // 1. Base lighting by time of day.
  if (timeOfDay === 'morning') {
    env = {
      sunDirection: [0.72, 0.48, 0.45],
      sunColor: [1.1, 0.86, 0.68],
      skyAmbient: [0.52, 0.56, 0.72],
      groundAmbient: [0.26, 0.24, 0.26],
      fogColor: [0.84, 0.72, 0.68],
      zenithColor: [0.42, 0.56, 0.82],
      stars: 0,
      sunDisc: 1,
      headlightPower: 0.2,
      bloom: 0.3,
      bloomThreshold: 1.0,
      shadowStrength: 0.68,
      streetLights: 0,
      carLights: 0,
      windowGlow: 0,
      fogNear: 85,
      fogFar: 310,
      wetness: 0,
      snowCover: 0,
    };
  } else if (timeOfDay === 'noon') {
    env = {
      sunDirection: [0.52, 0.76, 0.39],
      sunColor: [1.05, 0.99, 0.88],
      skyAmbient: [0.48, 0.58, 0.74],
      groundAmbient: [0.24, 0.25, 0.28],
      fogColor: [0.56, 0.75, 0.94],
      zenithColor: [0.24, 0.47, 0.86],
      stars: 0,
      sunDisc: 1,
      headlightPower: 0,
      bloom: 0.25,
      bloomThreshold: 1.05,
      shadowStrength: 0.72,
      streetLights: 0,
      carLights: 0,
      windowGlow: 0,
      fogNear: 85,
      fogFar: 310,
      wetness: 0,
      snowCover: 0,
    };
  } else if (timeOfDay === 'evening') {
    // Dusk: a low orange sun, lamps and windows coming on.
    env = {
      sunDirection: [-0.75, 0.32, -0.45],
      sunColor: [1.15, 0.62, 0.38],
      skyAmbient: [0.44, 0.38, 0.56],
      groundAmbient: [0.22, 0.18, 0.22],
      fogColor: [0.76, 0.48, 0.42],
      zenithColor: [0.26, 0.24, 0.48],
      stars: 0.15,
      sunDisc: 1,
      headlightPower: 0.55,
      bloom: 0.55,
      bloomThreshold: 0.85,
      shadowStrength: 0.7,
      streetLights: 0.7,
      carLights: 0.6,
      windowGlow: 0.55,
      fogNear: 85,
      fogFar: 310,
      wetness: 0,
      snowCover: 0,
    };
  } else {
    // Night: moonlight, lamps, headlights and lit windows.
    env = {
      sunDirection: [0.2, 0.85, 0.3],
      sunColor: [0.24, 0.28, 0.42],
      skyAmbient: [0.18, 0.22, 0.35],
      groundAmbient: [0.1, 0.11, 0.15],
      fogColor: [0.07, 0.1, 0.18],
      zenithColor: [0.01, 0.02, 0.06],
      stars: 1,
      sunDisc: 0,
      headlightPower: 1.45,
      bloom: 0.9,
      bloomThreshold: 0.62,
      shadowStrength: 0.4,
      streetLights: 1,
      carLights: 1,
      windowGlow: 1,
      fogNear: 85,
      fogFar: 310,
      wetness: 0,
      snowCover: 0,
    };
  }

  // 2. Weather.
  const overcast = (fogLift: RGB3, fogKeep: RGB3) => {
    env.fogColor = [
      env.fogColor[0] * fogKeep[0] + fogLift[0],
      env.fogColor[1] * fogKeep[1] + fogLift[1],
      env.fogColor[2] * fogKeep[2] + fogLift[2],
    ];
    // Under cloud the sky is one grey lid, close to the fog.
    env.zenithColor = mix(env.zenithColor, scale(env.fogColor, 0.82, 0.84, 0.88), 0.85);
    env.stars = 0;
    env.sunDisc = 0;
  };
  if (weather === 'cloudy') {
    env.sunColor = scale(env.sunColor, 0.65, 0.68, 0.72);
    overcast([0.16, 0.17, 0.19], [0.72, 0.72, 0.72]);
    env.fogNear = 65;
    env.fogFar = 250;
    env.shadowStrength *= 0.45;
  } else if (weather === 'rain') {
    env.sunColor = scale(env.sunColor, 0.52, 0.58, 0.68);
    overcast([0.14, 0.16, 0.19], [0.55, 0.58, 0.65]);
    env.fogNear = 45;
    env.fogFar = 205;
    env.shadowStrength *= 0.3;
    env.wetness = 1;
    // A dark wet day: lamps and headlights come on early.
    env.streetLights = Math.max(env.streetLights, timeOfDay === 'noon' ? 0.25 : 0.45);
    env.carLights = Math.max(env.carLights, 0.6);
    env.windowGlow = Math.max(env.windowGlow, 0.25);
    env.bloom = Math.max(env.bloom, 0.6);
    env.bloomThreshold = Math.min(env.bloomThreshold, 0.8);
  } else if (weather === 'snow') {
    env.sunColor = scale(env.sunColor, 0.72, 0.76, 0.84);
    env.fogColor = [
      Math.min(0.92, env.fogColor[0] * 0.5 + 0.38),
      Math.min(0.94, env.fogColor[1] * 0.5 + 0.4),
      Math.min(0.97, env.fogColor[2] * 0.5 + 0.42),
    ];
    env.zenithColor = mix(env.zenithColor, env.fogColor, 0.8);
    env.stars = 0;
    env.sunDisc = 0;
    env.fogNear = 36;
    env.fogFar = 185;
    env.shadowStrength *= 0.5;
    env.snowCover = 0.85;
    env.carLights = Math.max(env.carLights, 0.4);
  }

  if (!fogEnabled) {
    env.fogNear = FOG_OFF_NEAR;
    env.fogFar = FOG_OFF_FAR;
  }
  return env;
}

/** A theme's say in the sky and fog (content `theme.sky` / `theme.fog`), as linear RGB 0..1. */
export interface ThemeAtmosphere {
  zenith?: RGB3;
  horizon?: RGB3;
  fogColor?: RGB3;
  /** 0..1; 0.5 leaves the fog as the weather set it, 1 brings it twice as close. */
  fogDensity?: number;
}

/** How much a theme's colours pull the time of day's towards them. */
export const THEME_TINT = 0.35;

/**
 * Tints an environment with a theme's sky and fog. The theme names its
 * midday colours; they are scaled by how bright the time of day's own are,
 * so night stays night.
 */
export function applyThemeAtmosphere(env: Environment, atm: Readonly<ThemeAtmosphere> | null): Environment {
  if (!atm) return env;
  const lum = (c: RGB3) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  const toward = (own: RGB3, theme: RGB3): RGB3 => {
    const k = lum(own) / Math.max(0.05, lum(theme));
    return mix(own, scale(theme, k, k, k), THEME_TINT);
  };
  const fog = atm.fogColor ?? atm.horizon;
  if (fog) env.fogColor = toward(env.fogColor, fog);
  if (atm.zenith) env.zenithColor = toward(env.zenithColor, atm.zenith);
  if (atm.fogDensity !== undefined && env.fogNear < FOG_OFF_NEAR) {
    const k = Math.pow(2, (0.5 - atm.fogDensity) * 2);
    env.fogNear *= k;
    env.fogFar *= k;
  }
  return env;
}
