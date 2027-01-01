/**
 * Multi-layer PBR & retro scene shaders (Phase 2 modern pipeline + 1999 low-quality mode).
 *
 * Medium / High (`uPbrEnabled == 1`):
 *   - Cook-Torrance GGX specular + Schlick Fresnel + hemisphere/sky/ground analytical IBL
 *   - Metallic micro-flake + clearcoat car paint (`uMaterialKind == 1`), headlight/taillight/lightbar HDR emission
 *   - Thermal blackbody glowing brake rotors (`uMaterialKind == 2`, driven by `uBrakeHeat`)
 *   - Transmissive tinted Fresnel automotive glass (`uMaterialKind == 3`, `uGlassTint`)
 *   - Live rain wetness/puddle specular sheets, mud grime (`uMudGrime`), snow cover, localized quadrant
 *     damage deformation (`uDeform`), and Bayer 4x4 dithered LOD cross-fading (`uLodFade`).
 *
 * Low (`uPbrEnabled == 0`):
 *   - Authentic 1999 Gouraud vertex lighting + planar blob shadows + linear distance fog.
 */

import { LampKind } from './lampKinds';

export const MAX_SCENE_LIGHTS = 16;

/** Where a mesh's lamps go in: clear of the instance matrix and tint (4 to 8). */
export const LAMP_ATTRIB = 9;
/** Which of an instance's own colors a vertex has (`MeshData.paints`), and from where on those colors go in. */
export const PAINT_ATTRIB = 10;
export const COLOR_ATTRIB = 11;

export const MATERIAL_KIND_ID = {
  standard: 0,
  car_paint: 1,
  brake_rotor: 2,
  glass: 3,
  emissive: 4,
  cockpit: 5,
} as const;
export type MaterialKind = keyof typeof MATERIAL_KIND_ID;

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
  'uTime',
  // Phase 2 Modern PBR & Vehicle Material Uniforms
  'uPbrEnabled',
  'uMaterialKind',
  'uDeform',
  'uBrakeHeat',
  'uMudGrime',
  'uPuddleDepth',
  'uLodFade',
  'uGlassTint',
  'uRoughness',
  'uMetallic',
  'uClearcoat',
  'uHeadlightsOn',
  'uBraking',
  'uSignalState',
  'uBeacon',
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
// 1 to 3: the vertex has that one of the instance's own colors (0, also without the array: its own).
layout(location = ${PAINT_ATTRIB}) in float aPaint;
layout(location = ${COLOR_ATTRIB}) in vec3 aInstanceColor1;
layout(location = ${COLOR_ATTRIB + 1}) in vec3 aInstanceColor2;
layout(location = ${COLOR_ATTRIB + 2}) in vec3 aInstanceColor3;
`
    : `
layout(location = ${LAMP_ATTRIB}) in float aLamp;
uniform mat4 uModel;
uniform vec4 uTint;
`;

  const modelExpr = instanced
    ? `mat4 model = mat4(aInstanceM0, aInstanceM1, aInstanceM2, aInstanceM3);
  vec4 tint = aInstanceTint;
  int paint = int(aPaint + 0.5);
  vec3 color = paint == 1 ? aInstanceColor1 : paint == 2 ? aInstanceColor2 : paint == 3 ? aInstanceColor3 : aColor;`
    : `mat4 model = uModel;
  vec4 tint = uTint;
  vec3 color = aColor;`;

  const deformBlock = instanced
    ? `vec3 localPos = aPosition;
  vec3 localNormal = aNormal;`
    : `vec3 localPos = aPosition;
  vec3 localNormal = aNormal;
  if ((uMaterialKind == 1 || uMaterialKind == 3) && dot(uDeform, uDeform) > 0.0001) {
    float fZone = smoothstep(-0.45, -2.15, localPos.z) * uDeform.x;
    float rZone = smoothstep(0.45, 2.15, localPos.z) * uDeform.y;
    float lZone = smoothstep(-0.35, -1.0, localPos.x) * uDeform.z;
    float gZone = smoothstep(0.35, 1.0, localPos.x) * uDeform.w;
    float crumple = sin(localPos.x * 11.0 + localPos.z * 7.5) * cos(localPos.y * 9.0 + localPos.x * 5.0);
    localPos.z += (fZone - rZone) * 0.34;
    localPos.x += (lZone - gZone) * 0.24;
    float totalDef = fZone + rZone + lZone + gZone;
    localPos.y += crumple * 0.04 * totalDef * smoothstep(-0.15, 0.35, localPos.y);
    localNormal = normalize(localNormal + vec3((lZone - gZone) * 0.35, crumple * 0.25 * totalDef, (fZone - rZone) * 0.35));
  }`;

  return `#version 300 es
precision highp float;
precision highp int;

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
uniform int uMaterialKind;
uniform vec4 uDeform;

out vec2 vUv;
out vec3 vBase;
out vec3 vVertexColor;
out vec3 vLocalPos;
out vec3 vAmbient;
out vec3 vSunLight;
out vec3 vShadowPos;
out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vEnvGloss;
out float vViewDist;
out float vAlpha;
flat out int vLamp;

void main() {
  ${modelExpr}
  ${deformBlock}
  vec4 worldPos = model * vec4(localPos, 1.0);
  vec3 worldNormal = normalize(mat3(model) * localNormal);

  // Vertex Gouraud terms kept for Low (1999 retro) fallback.
  float ndotl = max(dot(worldNormal, uSunDir), 0.0);
  float hemi = worldNormal.y * 0.5 + 0.5;
  vAmbient = mix(uGroundColor, uSkyColor, hemi);
  vSunLight = uSunColor * ndotl;
  vBase = color * tint.rgb;
  vVertexColor = color;
  vLocalPos = localPos;

  // Fake spherical chrome reflection for Low (1999) mode.
  vec3 viewNormal = normalize(mat3(uView) * worldNormal);
  float specBand = pow(clamp(viewNormal.y * 0.5 + 0.5, 0.0, 1.0), 3.0) * 0.65 +
                   pow(clamp(1.0 - abs(viewNormal.x), 0.0, 1.0), 4.0) * 0.35;
  vEnvGloss = uSkyColor * (specBand * uReflectStrength);

  vec4 shadowClip = uLightViewProj * vec4(worldPos.xyz + worldNormal * uShadowNormalOffset, 1.0);
  vShadowPos = shadowClip.xyz * 0.5 + 0.5;

  vAlpha = tint.a;
  vLamp = ${instanced ? '0' : 'int(aLamp + 0.5)'};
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
precision highp int;

#define MAX_LIGHTS ${MAX_SCENE_LIGHTS}
#define PI 3.14159265359

uniform sampler2D uTexture;
uniform highp sampler2DShadow uShadowMap;
uniform float uShadowStrength;
uniform float uShadowTexel;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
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
uniform float uTime;

uniform int uPbrEnabled;
uniform int uMaterialKind;
uniform float uBrakeHeat;
uniform float uMudGrime;
uniform float uPuddleDepth;
uniform float uLodFade;
uniform float uGlassTint;
uniform float uRoughness;
uniform float uMetallic;
uniform float uClearcoat;
uniform float uHeadlightsOn;
uniform float uBraking;
uniform float uSignalState;
uniform float uBeacon;

in vec2 vUv;
in vec3 vBase;
in vec3 vVertexColor;
in vec3 vLocalPos;
in vec3 vAmbient;
in vec3 vSunLight;
in vec3 vShadowPos;
in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vEnvGloss;
in float vViewDist;
in float vAlpha;
flat in int vLamp;

out vec4 fragColor;

// The light a lamp of a car gives off (LampKind). A wreck has no power for
// its lamps, not even the glow of a lens (uHeadlightsOn = -1).
vec3 lampGlow() {
  if (vLamp == 0 || uHeadlightsOn < -0.5) return vec3(0.0);
  bool signals = uSignalState > 1.5 || (uSignalState < -0.5 && vLocalPos.x < 0.0) || (uSignalState > 0.5 && uSignalState < 1.5 && vLocalPos.x > 0.0);
  float blink = signals ? 1.0 : 0.0;
  if (vLamp == ${LampKind.Head}) return vec3(2.9, 2.7, 2.15) * (0.2 + 0.95 * uHeadlightsOn);
  if (vLamp == ${LampKind.Rear}) {
    float amber = abs(vLocalPos.x) > 0.52 ? blink : 0.0;
    return mix(vec3(2.6, 0.16, 0.12) * (0.22 + 0.45 * uHeadlightsOn + 1.05 * uBraking), vec3(2.7, 1.25, 0.10) * 1.45, amber);
  }
  if (vLamp == ${LampKind.Signal}) return vec3(2.4, 1.05, 0.08) * (0.12 + 0.45 * uHeadlightsOn + 1.85 * blink);
  bool lit = vLamp == ${LampKind.BeaconRed} ? uBeacon > 0.5 && uBeacon < 1.5 : uBeacon > 1.5;
  return lit ? vVertexColor * 4.2 : vec3(0.0);
}

// A car's own roof bar or headlights must not shine through its roof into its
// windows (these lights throw no shadows): nothing this near lights a car up.
float clearOfOwnLamps(float dist) {
  return smoothstep(0.8, 2.6, dist);
}

// 3x3 PCF shadow map filtering.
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

float bayer4x4(vec2 pos) {
  int x = int(mod(pos.x, 4.0));
  int y = int(mod(pos.y, 4.0));
  int idx = x + y * 4;
  float m = 0.0;
  if (idx == 0) m = 0.0;   else if (idx == 1) m = 8.0;  else if (idx == 2) m = 2.0;  else if (idx == 3) m = 10.0;
  else if (idx == 4) m = 12.0; else if (idx == 5) m = 4.0; else if (idx == 6) m = 14.0; else if (idx == 7) m = 6.0;
  else if (idx == 8) m = 3.0;  else if (idx == 9) m = 11.0; else if (idx == 10) m = 1.0; else if (idx == 11) m = 9.0;
  else if (idx == 12) m = 15.0; else if (idx == 13) m = 7.0; else if (idx == 14) m = 13.0; else m = 5.0;
  return (m + 0.5) / 16.0;
}

// Cook-Torrance GGX PBR functions
float D_GGX(float NdotH, float roughness) {
  float a = roughness * roughness;
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  return a2 / max(PI * denom * denom, 1e-5);
}

float G_SchlickGGX(float NdotV, float roughness) {
  float r = roughness + 1.0;
  float k = (r * r) * 0.125;
  return NdotV / max(NdotV * (1.0 - k) + k, 1e-5);
}

float G_Smith(float NdotV, float NdotL, float roughness) {
  return G_SchlickGGX(NdotV, roughness) * G_SchlickGGX(NdotL, roughness);
}

vec3 F_Schlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 evalEnvReflection(vec3 refl, float roughness, vec3 sunColor, vec3 sunDir) {
  float up = refl.y;
  vec3 horizon = mix(uFogColor, uSkyReflect, 0.55);
  vec3 groundCol = uGroundColor * 0.72;
  vec3 skyCol = mix(horizon, uSkyReflect * 1.35 + uSkyColor * 0.35, smoothstep(0.0, 0.65, up));
  vec3 env = up >= 0.0 ? skyCol : mix(horizon, groundCol, smoothstep(0.0, -0.45, up));
  // Crisp horizon specular band seen on automotive curves.
  float horizonBand = exp(-abs(up) * mix(9.0, 2.5, roughness));
  env += mix(horizon, vec3(1.0), 0.28) * horizonBand * (0.45 * (1.0 - roughness));
  float sunGlint = pow(max(dot(refl, sunDir), 0.0), mix(180.0, 12.0, roughness));
  env += sunColor * sunGlint * (0.65 * (1.0 - roughness * 0.7));
  return env;
}

vec3 evalCookTorranceLight(
  vec3 N,
  vec3 V,
  vec3 L,
  vec3 radiance,
  vec3 albedo,
  float metallic,
  float roughness,
  float clearcoat,
  vec3 F0
) {
  float NdotL = max(dot(N, L), 0.0);
  if (NdotL <= 0.0) return vec3(0.0);
  float NdotV = max(dot(N, V), 0.04);
  vec3 H = normalize(V + L);
  float NdotH = max(dot(N, H), 0.0);
  float HdotV = max(dot(H, V), 0.0);

  float NDF = D_GGX(NdotH, roughness);
  float G = G_Smith(NdotV, NdotL, roughness);
  vec3 F = F_Schlick(HdotV, F0);

  vec3 kD = (1.0 - F) * (1.0 - metallic);
  vec3 diffuse = kD * albedo / PI;
  vec3 spec = (NDF * G * F) / max(4.0 * NdotV * NdotL, 0.001);

  vec3 result = (diffuse + spec) * radiance * NdotL;
  if (clearcoat > 0.01) {
    float ccRough = 0.06;
    float ccNDF = D_GGX(NdotH, ccRough);
    float ccG = G_Smith(NdotV, NdotL, ccRough);
    float ccF = 0.04 + 0.96 * pow(1.0 - HdotV, 5.0);
    float ccSpec = (ccNDF * ccG * ccF) / max(4.0 * NdotV * NdotL, 0.001);
    result += vec3(ccSpec * clearcoat) * radiance * NdotL;
  }
  return result;
}

vec3 applyFog(vec3 color) {
  float fogFactor;
  if (uUseExpFog == 1) {
    fogFactor = 1.0 - exp(-uFogDensity * vViewDist);
  } else {
    fogFactor = clamp((vViewDist - uFogNear) / max(uFogFar - uFogNear, 0.001), 0.0, 1.0);
  }
  return mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));
}

void main() {
  if (uPbrEnabled == 1) {
    if (uLodFade < 0.0) {
      if (bayer4x4(gl_FragCoord.xy) <= -uLodFade) discard;
    } else if (uLodFade < 0.999) {
      if (bayer4x4(gl_FragCoord.xy) > uLodFade) discard;
    }
  }

  vec4 texel = texture(uTexture, vUv);
  vec3 albedo = texel.rgb * vBase;
  vec3 n = normalize(vNormal);
  vec3 toEye = normalize(uCameraPos - vWorldPos);
  float sunVis = sunVisibility();

  // =========================================================================
  // LOW QUALITY: 1999 RETRO GOURAUD PIPELINE (intentional toggle)
  // =========================================================================
  if (uPbrEnabled == 0) {
    float upFacing = smoothstep(0.55, 0.92, n.y) * (uReflectStrength > 0.0 ? 0.0 : 1.0);
    if (uSnowCover > 0.0) {
      float drift = valueNoise(vWorldPos.xz * 0.35) * 0.5 + 0.5;
      albedo = mix(albedo, vec3(0.9, 0.92, 0.96), upFacing * uSnowCover * drift);
    }
    float wet = 0.0;
    float puddle = 0.0;
    vec3 surfN = n;
    if (uWetness > 0.0) {
      puddle = smoothstep(0.46, 0.68, valueNoise(vWorldPos.xz * 0.11));
      wet = upFacing * uWetness * (0.52 + 0.48 * puddle);
      albedo *= 1.0 - wet * 0.54;
    }
    vec3 light = vAmbient + vSunLight * sunVis;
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
      float ndl = clamp(dot(n, l) * 0.8 + 0.2, 0.0, 1.0);
      light += uLightColor[i].rgb * atten * spot * ndl;
    }
    vec3 shaded = albedo * light + vEnvGloss + min(lampGlow() * 0.5, vec3(1.2));
    if (uWindowGlow > 0.0) {
      float mask = clamp((1.0 - texel.a) * 5.0, 0.0, 1.0);
      float winCell = hash12(floor(vWorldPos.xz * 0.31) + floor(vWorldPos.y * 0.27) * 19.7);
      shaded += vec3(1.0, 0.86, 0.5) * mask * smoothstep(0.28, 0.36, winCell) * uWindowGlow;
    }
    shaded = mix(shaded, albedo * 1.6, uEmissive);
    fragColor = vec4(applyFog(shaded), vAlpha);
    return;
  }

  // =========================================================================
  // MODERN MULTI-LAYER COOK-TORRANCE PBR PIPELINE
  // =========================================================================
  float roughness = clamp(uRoughness, 0.05, 0.98);
  float metallic = clamp(uMetallic, 0.0, 1.0);
  float clearcoat = clamp(uClearcoat, 0.0, 1.0);
  vec3 emissiveHdr = vec3(0.0);
  vec3 surfN = n;
  float alphaOut = vAlpha;
  bool isVehicleSurface = (uMaterialKind == 1 || uMaterialKind == 2 || uMaterialKind == 3 || uMaterialKind == 5);

  if (uMaterialKind == 1) {
    // --- Car Paint, Chrome, Trim & Light Clusters ---
    float maxC = max(vVertexColor.r, max(vVertexColor.g, vVertexColor.b));
    float minC = min(vVertexColor.r, min(vVertexColor.g, vVertexColor.b));
    float sat = maxC - minC;

    bool isChrome = maxC > 0.76 && sat < 0.14;
    bool isDarkTrim = maxC < 0.24;

    if (vLamp != 0) {
      roughness = 0.10;
      metallic = 0.05;
      clearcoat = 1.0;
      emissiveHdr += lampGlow();
    } else if (isChrome) {
      roughness = 0.12;
      metallic = 0.94;
      clearcoat = 0.25;
    } else if (isDarkTrim) {
      roughness = 0.68;
      metallic = 0.08;
      clearcoat = 0.0;
    } else {
      // Metallic micro-flake car paint + crisp dielectric clearcoat
      roughness = clamp(uRoughness > 0.0 ? uRoughness : 0.24, 0.12, 0.45);
      metallic = clamp(uMetallic > 0.0 ? uMetallic : 0.48, 0.2, 0.85);
      clearcoat = max(uClearcoat, 0.95);
      float flake = hash12(floor(vLocalPos.xz * 280.0 + vLocalPos.xy * 190.0));
      float flakeSparkle = smoothstep(0.76, 1.0, flake) * max(dot(n, uSunDir), 0.12);
      albedo *= 0.94 + 0.14 * flakeSparkle;
    }

    // Mud & grime accumulation along lower body sills, fenders, and bumpers
    if (uMudGrime > 0.01) {
      float lowerMask = smoothstep(0.48, -0.08, vLocalPos.y);
      float splatter = valueNoise(vLocalPos.xz * 6.5 + vLocalPos.xy * 4.0);
      float mud = clamp(lowerMask * smoothstep(0.28, 0.72, splatter) * uMudGrime * 1.35, 0.0, 0.92);
      vec3 mudCol = mix(vec3(0.24, 0.19, 0.14), vec3(0.16, 0.13, 0.10), splatter);
      albedo = mix(albedo, mudCol, mud);
      roughness = mix(roughness, 0.9, mud);
      metallic = mix(metallic, 0.0, mud);
      clearcoat = mix(clearcoat, 0.0, mud);
    }

    if (uWetness > 0.01) {
      float drop = valueNoise(vLocalPos.xz * 18.0 + vec2(0.0, -uTime * 0.4));
      roughness *= 1.0 - uWetness * 0.42;
      surfN = normalize(n + vec3(drop - 0.5, 0.0, (drop - 0.5)) * (0.03 * uWetness));
    }
  } else if (uMaterialKind == 2) {
    // --- Brake Rotor (brushed steel + blackbody thermal glow) ---
    roughness = 0.34;
    metallic = 0.86;
    clearcoat = 0.0;
    float heat = clamp(uBrakeHeat, 0.0, 1.0);
    if (heat > 0.12) {
      float h = smoothstep(0.12, 1.0, heat);
      vec3 cherry = vec3(1.2, 0.12, 0.02);
      vec3 orange = vec3(2.8, 0.58, 0.05);
      vec3 hot = vec3(3.6, 1.45, 0.35);
      vec3 glow = h < 0.55 ? mix(cherry, orange, h / 0.55) : mix(orange, hot, (h - 0.55) / 0.45);
      emissiveHdr += glow * (0.35 + h * 1.4);
    }
  } else if (uMaterialKind == 3) {
    // --- Transmissive Tinted Glass ---
    float NdotV = max(dot(n, toEye), 0.04);
    float fresnel = 0.06 + 0.94 * pow(1.0 - NdotV, 4.5);
    if (uWetness > 0.01) {
      float bead = valueNoise(vLocalPos.xy * 24.0 + vec2(0.0, -uTime * 1.2)) - 0.5;
      surfN = normalize(n + vec3(bead, bead * 0.7, 0.0) * (0.07 * uWetness));
    }
    vec3 reflDir = reflect(-toEye, surfN);
    vec3 skyMir = evalEnvReflection(reflDir, 0.05, uSunColor * sunVis, uSunDir);
    vec3 tintCol = mix(vec3(0.08, 0.13, 0.18), vec3(0.03, 0.05, 0.07), uGlassTint);
    vec3 glassCol = mix(tintCol, skyMir * 1.15, clamp(fresnel * 0.92 + 0.14, 0.0, 0.96));
    // Pick up nearby night point/spot light specular glints on glass
    for (int i = 0; i < MAX_LIGHTS; i++) {
      if (i >= uLightCount) break;
      vec3 d = uLightPos[i].xyz - vWorldPos;
      float dist = length(d);
      float reach = uLightPos[i].w;
      if (dist >= reach) continue;
      vec3 l = d / max(dist, 1e-3);
      float atten = (1.0 - dist / reach);
      atten *= atten * clearOfOwnLamps(dist);
      float cone = uLightDir[i].w;
      float spot = cone < -1.0 ? 1.0 : smoothstep(cone, cone + 0.14, dot(-l, uLightDir[i].xyz));
      vec3 H = normalize(toEye + l);
      float spec = pow(max(dot(surfN, H), 0.0), 96.0);
      glassCol += uLightColor[i].rgb * atten * spot * spec * 1.8;
    }
    alphaOut = clamp(mix(0.28, 0.78, uGlassTint) + fresnel * 0.45, 0.26, 0.94) * vAlpha;
    fragColor = vec4(applyFog(glassCol), alphaOut);
    return;
  } else if (uMaterialKind == 4 || uEmissive > 0.0) {
    // --- Self-Emissive Fixtures ---
    roughness = 0.28;
    metallic = 0.0;
    emissiveHdr += albedo * (1.85 * max(uEmissive, uMaterialKind == 4 ? 1.0 : 0.0));
  } else if (uMaterialKind == 5) {
    // --- Cockpit Interior ---
    roughness = 0.72;
    metallic = 0.08;
    clearcoat = 0.0;
    if (vVertexColor.g > 0.6 && vVertexColor.r < 0.25) {
      emissiveHdr += vec3(0.18, 1.35, 0.72) * (0.45 + 0.65 * uHeadlightsOn);
    }
  } else {
    // --- World Standard Geometry (Asphalt, Concrete, Grass, Buildings, Props) ---
    float upFacing = smoothstep(0.55, 0.92, n.y);
    float micro = valueNoise(vWorldPos.xz * 3.8) - 0.5;
    surfN = normalize(n + vec3(micro, 0.0, micro) * (0.045 * upFacing));
    roughness = clamp(uRoughness > 0.0 ? uRoughness : mix(0.84, 0.74, upFacing), 0.15, 0.95);
    metallic = clamp(uMetallic, 0.0, 0.35);

    if (uSnowCover > 0.0) {
      float drift = valueNoise(vWorldPos.xz * 0.35) * 0.5 + 0.5;
      float snow = upFacing * uSnowCover * drift;
      albedo = mix(albedo, vec3(0.91, 0.93, 0.97), snow);
      roughness = mix(roughness, 0.62, snow);
    }

    if (uWetness > 0.0) {
      float puddleNoise = valueNoise(vWorldPos.xz * 0.11);
      float puddleMask = smoothstep(0.46 - uPuddleDepth * 0.14, 0.68, puddleNoise);
      float wet = upFacing * uWetness * (0.52 + 0.48 * puddleMask);
      albedo *= 1.0 - wet * 0.52;
      roughness = mix(roughness, mix(0.22, 0.05, puddleMask), wet);
      if (wet > 0.01) {
        vec2 ripUv = vWorldPos.xz * 2.1;
        float r1 = valueNoise(ripUv + vec2(uTime * 1.4, -uTime * 0.9)) - 0.5;
        float r2 = valueNoise(ripUv * 1.65 + vec2(-uTime * 1.1, uTime * 1.3)) - 0.5;
        surfN = normalize(surfN + vec3(r1, 0.0, r2) * (0.05 + 0.07 * puddleMask));
      }
    }
  }

  // Analytical IBL Ambient + Sky/Horizon Clearcoat Reflection
  float hemi = surfN.y * 0.5 + 0.5;
  vec3 hemiIrradiance = mix(uGroundColor, uSkyColor, hemi);
  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  float NdotV = max(dot(surfN, toEye), 0.04);
  vec3 kS = F_Schlick(NdotV, F0);
  vec3 kD = (1.0 - kS) * (1.0 - metallic);

  vec3 reflDir = reflect(-toEye, surfN);
  vec3 envRefl = evalEnvReflection(reflDir, roughness, uSunColor * sunVis, uSunDir);
  vec3 ambient = kD * albedo * hemiIrradiance * 1.25 + kS * envRefl * mix(0.28, 1.0, 1.0 - roughness);

  if (clearcoat > 0.01) {
    float ccF = 0.04 + 0.96 * pow(1.0 - NdotV, 5.0);
    ambient += evalEnvReflection(reflDir, 0.06, uSunColor * sunVis, uSunDir) * (ccF * clearcoat * 1.25);
  }

  // Sun Directional Light (Cook-Torrance GGX + Shadow Map)
  vec3 Lo = evalCookTorranceLight(surfN, toEye, uSunDir, uSunColor * sunVis * 2.35, albedo, metallic, roughness, clearcoat, F0);

  // Up to 16 Dynamic Scene Lights (Headlights, Streetlamps, Sirens)
  vec3 viewDirHoriz = normalize(vec3(toEye.x, 0.0, toEye.z) + vec3(1e-4));
  float wetWorld = (!isVehicleSurface && uWetness > 0.0) ? smoothstep(0.55, 0.92, n.y) * uWetness : 0.0;

  for (int i = 0; i < MAX_LIGHTS; i++) {
    if (i >= uLightCount) break;
    vec3 d = uLightPos[i].xyz - vWorldPos;
    float dist = length(d);
    float reach = uLightPos[i].w;
    if (dist >= reach) continue;
    vec3 L = d / max(dist, 1e-3);
    float atten = 1.0 - dist / reach;
    atten *= atten;
    if (isVehicleSurface) atten *= clearOfOwnLamps(dist);
    float cone = uLightDir[i].w;
    float spot = cone < -1.0 ? 1.0 : smoothstep(cone, cone + 0.14, dot(-L, uLightDir[i].xyz));
    vec3 radiance = uLightColor[i].rgb * atten * spot * 2.6;
    Lo += evalCookTorranceLight(surfN, toEye, L, radiance, albedo, metallic, roughness, clearcoat, F0);

    // Anisotropic wet-road neon/taillight ribbons toward the camera
    if (wetWorld > 0.01) {
      float alignHoriz = max(dot(normalize(vec3(L.x, 0.0, L.z) + vec3(1e-4)), -viewDirHoriz), 0.0);
      float streak = pow(alignHoriz, 12.0) * smoothstep(0.05, 0.5, L.y) * 0.55;
      Lo += uLightColor[i].rgb * atten * spot * streak * wetWorld;
    }
  }

  vec3 shaded = ambient + Lo + emissiveHdr;

  // Lit building windows after dark
  if (uWindowGlow > 0.0 && !isVehicleSurface) {
    float mask = clamp((1.0 - texel.a) * 5.0, 0.0, 1.0);
    float winCell = hash12(floor(vWorldPos.xz * 0.31) + floor(vWorldPos.y * 0.27) * 19.7);
    float litMask = smoothstep(0.28, 0.36, winCell);
    vec3 warmTone = vec3(1.0, 0.72, 0.32);
    vec3 coolTone = vec3(0.45, 0.84, 1.0);
    vec3 creamTone = vec3(1.0, 0.92, 0.62);
    vec3 winHue = winCell > 0.82 ? coolTone : (winCell > 0.55 ? warmTone : creamTone);
    shaded += mix(winHue, texel.rgb, 0.22) * mask * litMask * uWindowGlow * 1.35;
  }

  // Wet world city neon pool reflection
  if (wetWorld > 0.01 && uWindowGlow > 0.0) {
    float fres = 0.04 + 0.96 * pow(1.0 - NdotV, 4.5);
    vec3 neonPool = mix(vec3(0.08, 0.32, 0.42), vec3(0.42, 0.14, 0.28), valueNoise(vWorldPos.xz * 0.045));
    shaded += neonPool * uWindowGlow * fres * wetWorld * 0.65;
  }

  shaded = mix(shaded, albedo * 1.85, uEmissive);
  fragColor = vec4(applyFog(shaded), alphaOut);
}
`;
