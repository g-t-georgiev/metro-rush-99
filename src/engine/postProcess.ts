/**
 * Post-processing (roadmap 4.3): the scene is drawn into an off-screen target
 * (half floats where the GPU can render them, so lamps and the sun's glint
 * can go past white), then one pass puts it on the canvas with bloom, a
 * per-theme colour grade, a vignette, a blur toward the edges for speed
 * (`SpeedBlur`) and, on high quality, FXAA.
 *
 * Bloom: a bright pass at a quarter of the size, blurred both ways; high
 * quality adds a second, wider level at an eighth.
 */
import type { ProgramSource } from './programs';

/** A theme's colour grade, applied after the scene is drawn. */
export interface ColorGrade {
  /** Multiplies the whole picture (1 = as drawn). */
  exposure: number;
  /** Around mid grey (1 = unchanged). */
  contrast: number;
  /** 0 = grey, 1 = unchanged. */
  saturation: number;
  /** Colour the highlights lean to (multiplier per channel). */
  tint: [number, number, number];
  /** Colour added to the shadows (0 = none). */
  lift: [number, number, number];
  /** How much bloom the theme wants (multiplies the time of day's). */
  bloom: number;
  /** 0..1: darker corners. */
  vignette: number;
}

export const NEUTRAL_GRADE: Readonly<ColorGrade> = {
  exposure: 1,
  contrast: 1.04,
  saturation: 1.05,
  tint: [1, 1, 1],
  lift: [0, 0, 0],
  bloom: 1,
  vignette: 0.22,
};

export type PostQuality = 'off' | 'medium' | 'high';

/** The picture drawn out toward its edges, for speed. Its numbers come from content. */
export interface SpeedBlur {
  /** 0 none .. 1 all of it. */
  amount: number;
  /** How far the edge is drawn out, as a share of the way to the center. */
  strength: number;
  /** Sharp up to here: 0 the center, 1 the edge of the screen. */
  clear: number;
  centerY: number;
  samples: Readonly<Record<Exclude<PostQuality, 'off'>, number>>;
}

export const NO_SPEED_BLUR: Readonly<SpeedBlur> = { amount: 0, strength: 0, clear: 1, centerY: 0.5, samples: { medium: 2, high: 2 } };

const FULLSCREEN_VS = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const BRIGHT_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uThreshold;
in vec2 vUv;
out vec4 fragColor;
void main() {
  // Four bilinear taps: a 4x4 box, so small bright things are not lost when shrinking.
  vec3 c = texture(uSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb
         + texture(uSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb
         + texture(uSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb
         + texture(uSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  c *= 0.25;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float k = smoothstep(uThreshold, uThreshold + 0.35, luma);
  fragColor = vec4(c * k, 1.0);
}
`;

const BLUR_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uStep;
in vec2 vUv;
out vec4 fragColor;
void main() {
  // 9-tap Gaussian in five bilinear fetches.
  vec3 c = texture(uSrc, vUv).rgb * 0.2270270270;
  c += texture(uSrc, vUv + uStep * 1.3846153846).rgb * 0.3162162162;
  c += texture(uSrc, vUv - uStep * 1.3846153846).rgb * 0.3162162162;
  c += texture(uSrc, vUv + uStep * 3.2307692308).rgb * 0.0702702703;
  c += texture(uSrc, vUv - uStep * 3.2307692308).rgb * 0.0702702703;
  fragColor = vec4(c, 1.0);
}
`;

const DOWN_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec3 c = texture(uSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb
         + texture(uSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb
         + texture(uSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb
         + texture(uSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  fragColor = vec4(c * 0.25, 1.0);
}
`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform sampler2D uBloom1;
uniform sampler2D uBloom2;
uniform vec2 uTexel;
uniform float uBloomStrength;
uniform float uBloom2Weight;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform vec3 uTint;
uniform vec3 uLift;
uniform float uVignette;
uniform int uFxaa;
uniform vec4 uBlur;
uniform int uBlurSamples;
uniform vec4 uSharpBox;
in vec2 vUv;
out vec4 fragColor;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

vec3 sceneColor(vec2 uv) {
  if (uFxaa == 0) return texture(uScene, uv).rgb;
  // FXAA, cut down: blend along the edge where the four diagonals disagree.
  vec3 rgbM = texture(uScene, uv).rgb;
  float lNW = luma(texture(uScene, uv + vec2(-1.0, -1.0) * uTexel).rgb);
  float lNE = luma(texture(uScene, uv + vec2( 1.0, -1.0) * uTexel).rgb);
  float lSW = luma(texture(uScene, uv + vec2(-1.0,  1.0) * uTexel).rgb);
  float lSE = luma(texture(uScene, uv + vec2( 1.0,  1.0) * uTexel).rgb);
  float lM = luma(rgbM);
  float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
  float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
  if (lMax - lMin < max(0.0312, lMax * 0.125)) return rgbM;
  vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
  float reduce = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0);
  float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
  dir = clamp(dir * rcp, -8.0, 8.0) * uTexel;
  vec3 a = 0.5 * (texture(uScene, uv + dir * (1.0 / 3.0 - 0.5)).rgb + texture(uScene, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 b = a * 0.5 + 0.25 * (texture(uScene, uv - dir * 0.5).rgb + texture(uScene, uv + dir * 0.5).rgb);
  float lB = luma(b);
  return (lB < lMin || lB > lMax) ? a : b;
}

bool sharp(vec2 uv) {
  return all(greaterThanEqual(uv, uSharpBox.xy)) && all(lessThan(uv, uSharpBox.zw));
}

// uBlur: amount, strength, clear radius, height of the center.
vec3 speedBlur(vec3 here) {
  vec2 out_ = vUv - vec2(0.5, uBlur.w);
  float k = uBlur.x * smoothstep(uBlur.z, 1.15, length(out_) * 2.0);
  if (k < 0.004 || sharp(vUv)) return here;
  vec2 way = out_ * uBlur.y * k;
  // Start each pixel's looks a little apart, or they show as copies of the picture.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 sum = here;
  for (int i = 0; i < uBlurSamples; i++) {
    vec2 uv = vUv - way * (float(i) + jitter) / float(uBlurSamples);
    sum += sharp(uv) ? here : texture(uScene, uv).rgb;
  }
  return sum / float(uBlurSamples + 1);
}

vec3 acesFilmic(vec3 x) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec3 c = sceneColor(vUv);
  if (uBlur.x > 0.0) c = speedBlur(c);
  vec3 bloom = texture(uBloom1, vUv).rgb + texture(uBloom2, vUv).rgb * uBloom2Weight;
  c += bloom * uBloomStrength;
  c *= uExposure;
  c = acesFilmic(c);
  c = c * uTint + uLift * (1.0 - c);
  c = (c - 0.5) * uContrast + 0.5;
  c = mix(vec3(luma(c)), c, uSaturation);
  vec2 v = vUv - 0.5;
  c *= 1.0 - uVignette * smoothstep(0.25, 0.75, dot(v, v) * 2.0);
  fragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

/** Every program this pass links, to start them early (`ProgramSet`). */
export const POST_PROGRAMS: readonly ProgramSource[] = [BRIGHT_FS, BLUR_FS, DOWN_FS, COMPOSITE_FS].map((fs) => ({ vs: FULLSCREEN_VS, fs }));

export class PostProcessor {
  private readonly vao: WebGLVertexArrayObject;
  private readonly bright: WebGLProgram;
  private readonly blur: WebGLProgram;
  private readonly down: WebGLProgram;
  private readonly composite: WebGLProgram;
  private readonly uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private readonly hdr: boolean;

  private scene: Target | null = null;
  private sceneDepth: WebGLRenderbuffer | null = null;
  private bloomA: Target | null = null;
  private bloomB: Target | null = null;
  private bloom2A: Target | null = null;
  private bloom2B: Target | null = null;
  private black: WebGLTexture;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    link: (vs: string, fs: string) => WebGLProgram,
  ) {
    // Half-float targets keep lamps and glints past white for the bloom.
    this.hdr = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Unable to allocate the post-processing pass');
    this.vao = vao;
    this.bright = link(FULLSCREEN_VS, BRIGHT_FS);
    this.blur = link(FULLSCREEN_VS, BLUR_FS);
    this.down = link(FULLSCREEN_VS, DOWN_FS);
    this.composite = link(FULLSCREEN_VS, COMPOSITE_FS);
    const black = gl.createTexture();
    if (!black) throw new Error('Unable to allocate the post-processing pass');
    gl.bindTexture(gl.TEXTURE_2D, black);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.black = black;
  }

  /** Bind the scene target (created or resized to the canvas), ready to draw into. */
  public begin(width: number, height: number): void {
    const gl = this.gl;
    if (!this.scene || this.scene.w !== width || this.scene.h !== height) this.allocate(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene!.fbo);
    gl.viewport(0, 0, width, height);
  }

  /** The framebuffer the scene is being drawn into (for passes that bind their own and come back). */
  public get sceneFramebuffer(): WebGLFramebuffer | null {
    return this.scene?.fbo ?? null;
  }

  /** Bloom, grade and put the picture on the canvas. */
  public present(
    quality: PostQuality,
    grade: Readonly<ColorGrade>,
    bloomStrength: number,
    bloomThreshold: number,
    blur: Readonly<SpeedBlur> = NO_SPEED_BLUR,
    sharpBox: readonly [number, number, number, number] = [0, 0, 0, 0],
  ): void {
    const gl = this.gl;
    const scene = this.scene;
    if (!scene || !this.bloomA || !this.bloomB) return;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    gl.bindVertexArray(this.vao);

    const strength = bloomStrength * grade.bloom;
    let wide = false;
    if (strength > 0.01) {
      this.pass(this.bright, this.bloomA, scene.tex, { uTexel: [1 / scene.w, 1 / scene.h], uThreshold: bloomThreshold });
      this.pass(this.blur, this.bloomB, this.bloomA.tex, { uStep: [1 / this.bloomA.w, 0] });
      this.pass(this.blur, this.bloomA, this.bloomB.tex, { uStep: [0, 1 / this.bloomA.h] });
      if (quality === 'high' && this.bloom2A && this.bloom2B) {
        wide = true;
        this.pass(this.down, this.bloom2A, this.bloomA.tex, { uTexel: [0.5 / this.bloomA.w, 0.5 / this.bloomA.h] });
        this.pass(this.blur, this.bloom2B, this.bloom2A.tex, { uStep: [1 / this.bloom2A.w, 0] });
        this.pass(this.blur, this.bloom2A, this.bloom2B.tex, { uStep: [0, 1 / this.bloom2A.h] });
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, scene.w, scene.h);
    const p = this.composite;
    gl.useProgram(p);
    this.bindTex(p, 'uScene', 0, scene.tex);
    this.bindTex(p, 'uBloom1', 1, strength > 0.01 ? this.bloomA.tex : this.black);
    this.bindTex(p, 'uBloom2', 2, wide && this.bloom2A ? this.bloom2A.tex : this.black);
    const u = (name: string) => this.loc(p, name);
    gl.uniform2f(u('uTexel'), 1 / scene.w, 1 / scene.h);
    gl.uniform1f(u('uBloomStrength'), strength);
    gl.uniform1f(u('uBloom2Weight'), wide ? 0.8 : 0);
    gl.uniform1f(u('uExposure'), grade.exposure);
    gl.uniform1f(u('uContrast'), grade.contrast);
    gl.uniform1f(u('uSaturation'), grade.saturation);
    gl.uniform3fv(u('uTint'), grade.tint);
    gl.uniform3fv(u('uLift'), grade.lift);
    gl.uniform1f(u('uVignette'), grade.vignette);
    gl.uniform1i(u('uFxaa'), quality === 'high' ? 1 : 0);
    gl.uniform4f(u('uBlur'), blur.amount, blur.strength, blur.clear, blur.centerY);
    gl.uniform1i(u('uBlurSamples'), quality === 'high' ? blur.samples.high : blur.samples.medium);
    gl.uniform4f(u('uSharpBox'), ...sharpBox);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
  }

  public dispose(): void {
    const gl = this.gl;
    this.release();
    gl.deleteTexture(this.black);
    gl.deleteVertexArray(this.vao);
    for (const p of [this.bright, this.blur, this.down, this.composite]) gl.deleteProgram(p);
  }

  private pass(program: WebGLProgram, to: Target, src: WebGLTexture, uniforms: Record<string, number | [number, number]>): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, to.w, to.h);
    gl.useProgram(program);
    this.bindTex(program, 'uSrc', 0, src);
    for (const [name, v] of Object.entries(uniforms)) {
      const loc = this.loc(program, name);
      if (typeof v === 'number') gl.uniform1f(loc, v);
      else gl.uniform2f(loc, v[0], v[1]);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private bindTex(program: WebGLProgram, name: string, unit: number, tex: WebGLTexture): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.loc(program, name), unit);
  }

  private loc(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    let m = this.uniforms.get(program);
    if (!m) this.uniforms.set(program, (m = new Map()));
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(program, name));
    return m.get(name)!;
  }

  private allocate(width: number, height: number): void {
    const gl = this.gl;
    this.release();
    this.scene = this.makeTarget(width, height);
    const depth = gl.createRenderbuffer();
    if (!depth) throw new Error('Unable to allocate the post-processing pass');
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.fbo);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.sceneDepth = depth;
    const qw = Math.max(1, Math.ceil(width / 4));
    const qh = Math.max(1, Math.ceil(height / 4));
    this.bloomA = this.makeTarget(qw, qh);
    this.bloomB = this.makeTarget(qw, qh);
    const ew = Math.max(1, Math.ceil(width / 8));
    const eh = Math.max(1, Math.ceil(height / 8));
    this.bloom2A = this.makeTarget(ew, eh);
    this.bloom2B = this.makeTarget(ew, eh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private makeTarget(w: number, h: number): Target {
    const gl = this.gl;
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) throw new Error('Unable to allocate the post-processing pass');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.hdr) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    else gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { fbo, tex, w, h };
  }

  private release(): void {
    const gl = this.gl;
    for (const t of [this.scene, this.bloomA, this.bloomB, this.bloom2A, this.bloom2B]) {
      if (!t) continue;
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    }
    if (this.sceneDepth) gl.deleteRenderbuffer(this.sceneDepth);
    this.scene = this.bloomA = this.bloomB = this.bloom2A = this.bloom2B = null;
    this.sceneDepth = null;
  }
}
