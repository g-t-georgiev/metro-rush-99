/**
 * The scene's lighting shader, in one place for the plain and the instanced
 * programs.
 *
 * Sun and sky stay per vertex (1999 Gouraud: directional sun plus hemisphere
 * ambient). Per pixel come the things a vertex grid cannot show: the sun's
 * shadow map (4.1), the night's lights (street lamps, headlights, police
 * beacons: `MAX_SCENE_LIGHTS` point or spot lights picked near the camera
 * each frame, 4.2), rain on upward faces (darker, glossy, puddles that
 * mirror the sky and the lights), snow lying on them, lit office windows
 * after dark, and emissive parts (lamp heads).
 */

export const MAX_SCENE_LIGHTS = 16;

/** Every uniform the scene programs read; looked up once per program. */
export const SCENE_UNIFORMS = [
  'uViewProj',
  'uView',
  'uCameraPos',
  'uSunDir',
  'uSunColor',
  'uSkyColor',
  'uGroundColor',
  'uReflectStrength',
  'uTexture',
  'uFogColor',
  'uFogNear',
  'uFogFar',
  'uFogDensity',
  'uUseExpFog',
  'uModel',
  'uTint',
  'uLightViewProj',
  'uShadowNormalOffset',
  'uShadowMap',
  'uShadowStrength',
  'uShadowTexel',
  'uLightPos',
  'uLightColor',
  'uLightDir',
  'uLightCount',
  'uEmissive',
  'uWindowGlow',
  'uWetness',
  'uSnowCover',
  'uSkyReflect',
] as const;

export type SceneUniformName = (typeof SCENE_UNIFORMS)[number];
export type SceneUniforms = Record<SceneUniformName, WebGLUniformLocation | null>;

export function getSceneUniforms(gl: WebGL2RenderingContext, prog: WebGLProgram): SceneUniforms {
  const out = {} as SceneUniforms;
  for (const name of SCENE_UNIFORMS) out[name] = gl.getUniformLocation(prog, name);
  return out;
}

export function buildSceneVertexShader(instanced: boolean): string {
  const instanceAttribs = instanced
    ? `
layout(location = 4) in vec4 aInstanceM0;
layout(location = 5) in vec4 aInstanceM1;
layout(location = 6) in vec4 aInstanceM2;
layout(location = 7) in vec4 aInstanceM3;
layout(location = 8) in vec4 aInstanceTint;
`
    : `
uniform mat4 uModel;
uniform vec4 uTint;
`;

  const modelExpr = instanced
    ? `mat4 model = mat4(aInstanceM0, aInstanceM1, aInstanceM2, aInstanceM3);
  vec4 tint = aInstanceTint;`
    : `mat4 model = uModel;
  vec4 tint = uTint;`;

  return `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec3 aColor;

${instanceAttribs}

uniform mat4 uViewProj;
uniform mat4 uView;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform float uReflectStrength;
uniform mat4 uLightViewProj;
uniform float uShadowNormalOffset;

out vec2 vUv;
out vec3 vBase;
out vec3 vAmbient;
out vec3 vSunLight;
out vec3 vShadowPos;
out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vEnvGloss;
out float vViewDist;
out float vAlpha;

void main() {
  ${modelExpr}
  vec4 worldPos = model * vec4(aPosition, 1.0);
  vec3 worldNormal = normalize(mat3(model) * aNormal);

  // Classic 1999 per-vertex Gouraud directional + hemisphere ambient lighting.
  float ndotl = max(dot(worldNormal, uSunDir), 0.0);
  float hemi = worldNormal.y * 0.5 + 0.5;
  vAmbient = mix(uGroundColor, uSkyColor, hemi);
  // The sun's share is kept apart so the fragment shader can shadow it.
  vSunLight = uSunColor * ndotl;
  vBase = aColor * tint.rgb;

  // Fake spherical chrome/gloss environment reflection (1999 vehicle body sheen).
  vec3 viewNormal = normalize(mat3(uView) * worldNormal);
  float specBand = pow(clamp(viewNormal.y * 0.5 + 0.5, 0.0, 1.0), 3.0) * 0.65 +
                   pow(clamp(1.0 - abs(viewNormal.x), 0.0, 1.0), 4.0) * 0.35;
  vEnvGloss = uSkyColor * (specBand * uReflectStrength);

  // Pushed out along the normal by about a texel, so lit faces never shadow themselves.
  vec4 shadowClip = uLightViewProj * vec4(worldPos.xyz + worldNormal * uShadowNormalOffset, 1.0);
  vShadowPos = shadowClip.xyz * 0.5 + 0.5;

  vAlpha = tint.a;
  vUv = aUv;
  vWorldPos = worldPos.xyz;
  vNormal = worldNormal;
  vViewDist = length(uCameraPos - worldPos.xyz);

  gl_Position = uViewProj * worldPos;
}
`;
}

export const SCENE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

#define MAX_LIGHTS ${MAX_SCENE_LIGHTS}

uniform sampler2D uTexture;
uniform highp sampler2DShadow uShadowMap;
uniform float uShadowStrength;
uniform float uShadowTexel;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uFogNear;
uniform float uFogFar;
uniform float uFogDensity;
uniform int uUseExpFog;

uniform vec4 uLightPos[MAX_LIGHTS];   // xyz, reach (m)
uniform vec4 uLightColor[MAX_LIGHTS]; // rgb x intensity
uniform vec4 uLightDir[MAX_LIGHTS];   // xyz, cos of the cone's edge (< -1: all round)
uniform int uLightCount;

uniform float uReflectStrength;
uniform float uEmissive;
uniform float uWindowGlow;
uniform float uWetness;
uniform float uSnowCover;
uniform vec3 uSkyReflect;

in vec2 vUv;
in vec3 vBase;
in vec3 vAmbient;
in vec3 vSunLight;
in vec3 vShadowPos;
in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vEnvGloss;
in float vViewDist;
in float vAlpha;

out vec4 fragColor;

// 3x3 hardware-filtered taps: soft edges a little wider than a texel.
float sunVisibility() {
  if (uShadowStrength <= 0.0) return 1.0;
  vec3 p = vShadowPos;
  vec2 edge = abs(p.xy * 2.0 - 1.0);
  float reach = max(edge.x, edge.y);
  if (reach >= 1.0 || p.z >= 1.0) return 1.0;
  float sum = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      sum += texture(uShadowMap, vec3(p.xy + vec2(float(x), float(y)) * uShadowTexel, p.z));
    }
  }
  float lit = sum / 9.0;
  // Fade out towards the edge of the sun's box instead of a hard line.
  float fade = smoothstep(0.82, 1.0, reach);
  return mix(1.0 - (1.0 - lit) * uShadowStrength, 1.0, fade);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

void main() {
  vec4 texel = texture(uTexture, vUv);
  vec3 albedo = texel.rgb * vBase;
  vec3 n = normalize(vNormal);
  vec3 toEye = normalize(uCameraPos - vWorldPos);
  // Snow and puddles settle on the city, not on the shiny cars driving through it.
  float upFacing = smoothstep(0.55, 0.92, n.y) * (uReflectStrength > 0.0 ? 0.0 : 1.0);

  // Snow settles on upward faces, thinner in patches.
  if (uSnowCover > 0.0) {
    float drift = valueNoise(vWorldPos.xz * 0.35) * 0.5 + 0.5;
    albedo = mix(albedo, vec3(0.9, 0.92, 0.96), upFacing * uSnowCover * drift);
  }

  // Rain: wet ground darkens; puddles gather in the low spots.
  float wet = 0.0;
  if (uWetness > 0.0) {
    float puddle = smoothstep(0.5, 0.68, valueNoise(vWorldPos.xz * 0.11));
    wet = upFacing * uWetness * (0.5 + 0.5 * puddle);
    albedo *= 1.0 - wet * 0.5;
  }

  float sunVis = sunVisibility();
  vec3 light = vAmbient + vSunLight * sunVis;

  // The night's lights, per pixel so the pools fall right on big flat faces.
  vec3 reflDir = reflect(-toEye, n);
  vec3 wetGlint = vec3(0.0);
  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uLightCount) break;
    vec3 d = uLightPos[i].xyz - vWorldPos;
    float dist = length(d);
    float reach = uLightPos[i].w;
    if (dist >= reach) continue;
    vec3 l = d / max(dist, 1e-3);
    float atten = 1.0 - dist / reach;
    atten *= atten;
    float cone = uLightDir[i].w;
    float spot = cone < -1.0 ? 1.0 : smoothstep(cone, cone + 0.14, dot(-l, uLightDir[i].xyz));
    // Wrapped a little: low-poly faces at a glancing angle still catch some light.
    float ndl = clamp(dot(n, l) * 0.8 + 0.2, 0.0, 1.0);
    vec3 c = uLightColor[i].rgb * atten * spot;
    light += c * ndl;
    if (wet > 0.0) wetGlint += c * pow(max(dot(reflDir, l), 0.0), 24.0) * 2.2;
  }

  vec3 shaded = albedo * light + vEnvGloss;

  // Office windows light up after dark (the facade textures mark them in alpha).
  if (uWindowGlow > 0.0) {
    float mask = clamp((1.0 - texel.a) * 5.0, 0.0, 1.0);
    shaded += mix(vec3(1.0, 0.84, 0.55), texel.rgb, 0.3) * mask * uWindowGlow * 0.75;
  }

  // Wet faces mirror the sky and glint with the sun and the lights.
  if (wet > 0.0) {
    float fresnel = 0.06 + 0.94 * pow(1.0 - max(dot(n, toEye), 0.0), 5.0);
    shaded += uSkyReflect * fresnel * wet * 1.3;
    shaded += uSunColor * pow(max(dot(reflDir, uSunDir), 0.0), 60.0) * sunVis * wet * 0.9;
    shaded += wetGlint * wet;
  }

  // Lamp heads and the like glow at their own colour.
  shaded = mix(shaded, albedo * 1.6, uEmissive);

  float fogFactor;
  if (uUseExpFog == 1) {
    fogFactor = 1.0 - exp(-uFogDensity * vViewDist);
  } else {
    fogFactor = clamp((vViewDist - uFogNear) / max(uFogFar - uFogNear, 0.001), 0.0, 1.0);
  }

  vec3 finalRgb = mix(shaded, uFogColor, clamp(fogFactor, 0.0, 1.0));
  fragColor = vec4(finalRgb, vAlpha);
}
`;
